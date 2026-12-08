"""Untrusted origins never control connection targets or resource limits."""
from contextlib import contextmanager
from io import BytesIO
import socket
from threading import Event

import pytest

from aviatlas.acquisition.pdf import DownloadPolicy, PinnedHTTPTransport, PublicPDFDownloader
from aviatlas.acquisition.url_policy import public_address, resolve_public, validate_url
from aviatlas.services.errors import (
    AcquisitionBusy, AcquisitionFailed, AcquisitionTimeout, InvalidInput, ResourceTooLarge,
)

PUBLIC = '93.184.216.34'
URL = 'https://papers.example/paper.pdf'
PDF = b'%PDF-1.7\npublic evidence'


class Response:
    def __init__(self, status=200, body=PDF, headers=None, on_read=None):
        self.status, self.stream, self.headers = status, BytesIO(body), headers or {}
        self.on_read, self.closed = on_read, False
    def getheader(self, name):
        return self.headers.get(name)
    def read1(self, size):
        if self.on_read:
            self.on_read()
        return self.stream.read(size)


class Transport:
    def __init__(self, responses):
        self.responses, self.calls = list(responses), []
    @contextmanager
    def open(self, target, address, **limits):
        self.calls.append((target, address, limits))
        response = self.responses.pop(0)
        try:
            yield response
        finally:
            response.closed = True


def downloader(responses, **kwargs):
    transport = Transport(responses)
    return PublicPDFDownloader(resolver=lambda *args: [PUBLIC], transport=transport, **kwargs), transport


@pytest.mark.parametrize('url', [
    'file:///etc/passwd', 'gopher://papers.example/', 'https://user:pass@papers.example/a.pdf',
    'http://papers.example:8080/a.pdf', 'https://papers.example:0/a.pdf',
    'https://papers.example:/a.pdf', 'https://papers.example/a\r\nX: bad',
    'https://papers.example/a b.pdf', 'https://papers.example\\@127.0.0.1/a.pdf',
    'https://[fe80::1%25eth0]/a.pdf', 'https://-bad.example/a.pdf', 'https://localhost/a.pdf',
])
def test_invalid_urls_are_rejected_before_connections(url):
    fetcher, transport = downloader([])
    with pytest.raises(InvalidInput):
        with fetcher.download(url):
            pytest.fail('unsafe resource acquired')
    assert transport.calls == []


@pytest.mark.parametrize('address', [
    '127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.2', '169.254.169.254', '0.0.0.0',
    '100.64.0.1', '168.63.129.16', '224.0.0.1', '255.255.255.255', '::1', 'fc00::1', 'fe80::1',
    '::ffff:127.0.0.1', '2002:7f00:1::', '64:ff9b::7f00:1', '2001:4860::1%eth0',
])
def test_nonpublic_addresses_cannot_reach_transport(address):
    transport = Transport([])
    fetcher = PublicPDFDownloader(resolver=lambda *args: [address], transport=transport)
    with pytest.raises(InvalidInput):
        with fetcher.download(URL):
            pytest.fail('unsafe resource acquired')
    assert transport.calls == []


def test_dns_checks_every_answer_and_pins_only_validated_addresses(monkeypatch):
    monkeypatch.setattr(socket, 'getaddrinfo', lambda *args: [
        (socket.AF_INET, socket.SOCK_STREAM, 6, '', (PUBLIC, 443)),
        (socket.AF_INET, socket.SOCK_STREAM, 6, '', ('127.0.0.1', 443))])
    with pytest.raises(InvalidInput):
        resolve_public('papers.example', 443, 1)
    monkeypatch.setattr(socket, 'getaddrinfo', lambda *args: [
        (socket.AF_INET, socket.SOCK_STREAM, 6, '', (PUBLIC, 443))])
    assert resolve_public('papers.example', 443, 1) == [PUBLIC]
    assert str(public_address('2001:4860:4860::8888')) == '2001:4860:4860::8888'


def test_dns_wait_is_bounded(monkeypatch):
    release, started = Event(), Event()
    def blocked(*args):
        started.set()
        release.wait(3)
        return []
    monkeypatch.setattr(socket, 'getaddrinfo', blocked)
    try:
        with pytest.raises(AcquisitionTimeout):
            resolve_public('papers.example', 443, .02)
        assert started.is_set()
    finally:
        release.set()


def test_success_canonicalizes_url_and_releases_tempfile():
    response = Response(headers={'Content-Type': 'application/pdf', 'Content-Length': str(len(PDF))})
    fetcher, transport = downloader([response])
    with fetcher.download('HTTPS://PAPERS.EXAMPLE:443/a.pdf#page=2') as acquired:
        assert acquired.stream.read() == PDF
        assert acquired.source_url == acquired.resolved_url == 'https://papers.example/a.pdf'
        assert acquired.filename == 'a.pdf'
        assert len(acquired.sha256) == 64
        stream = acquired.stream
    assert stream.closed and response.closed
    assert transport.calls[0][1] == PUBLIC
    assert transport.calls[0][0].host == 'papers.example'
    assert transport.calls[0][2]['timeout'] <= 10


def test_relative_redirect_preserves_source_and_checks_each_hop():
    fetcher, transport = downloader([Response(302, headers={'Location': '/downloads/new.pdf'}), Response()])
    with fetcher.download(URL) as acquired:
        assert acquired.source_url == URL
        assert acquired.resolved_url == 'https://papers.example/downloads/new.pdf'
    assert [call[0].path for call in transport.calls] == ['/paper.pdf', '/downloads/new.pdf']


def test_redirect_to_private_host_is_blocked_before_second_connection():
    transport = Transport([Response(302, headers={'Location': 'https://internal.example/secret.pdf'})])
    fetcher = PublicPDFDownloader(transport=transport, resolver=lambda host, *args:
                                 [PUBLIC] if host == 'papers.example' else ['10.0.0.1'])
    with pytest.raises(InvalidInput):
        with fetcher.download(URL):
            pass
    assert len(transport.calls) == 1


@pytest.mark.parametrize('location', ['http://papers.example/a.pdf', 'file:///secret',
                                      'https://user:pass@papers.example/a.pdf', URL])
def test_redirect_policy_cannot_be_bypassed(location):
    fetcher, transport = downloader([Response(302, headers={'Location': location})])
    with pytest.raises(InvalidInput):
        with fetcher.download(URL):
            pass
    assert len(transport.calls) == 1


def test_redirect_limit_and_missing_location():
    for responses in [[Response(302)], [Response(302, headers={'Location': '/one'}),
                                        Response(302, headers={'Location': '/two'})]]:
        fetcher, _ = downloader(responses, policy=DownloadPolicy(max_redirects=1))
        with pytest.raises(InvalidInput):
            with fetcher.download(URL):
                pass


@pytest.mark.parametrize('response,error', [
    (Response(body=b'<html>login</html>'), InvalidInput),
    (Response(headers={'Content-Type': 'text/html'}), InvalidInput),
    (Response(headers={'Content-Encoding': 'gzip'}), InvalidInput),
    (Response(403), AcquisitionFailed), (Response(404), AcquisitionFailed),
    (Response(206), AcquisitionFailed),
    (Response(headers={'Content-Length': '10000'}), ResourceTooLarge),
    (Response(body=PDF * 20), ResourceTooLarge),
    (Response(headers={'Content-Length': '40'}), AcquisitionFailed),
    (Response(headers={'Content-Length': '-1'}), AcquisitionFailed),
    (Response(headers={'Content-Length': '1, 2'}), AcquisitionFailed),
    (Response(headers={'Transfer-Encoding': 'gzip'}), AcquisitionFailed),
    (Response(headers={'Transfer-Encoding': 'chunked', 'Content-Length': '2'}), AcquisitionFailed),
])
def test_bad_response_never_becomes_a_document(response, error):
    fetcher, _ = downloader([response], policy=DownloadPolicy(max_bytes=64))
    with pytest.raises(error):
        with fetcher.download(URL):
            pytest.fail('invalid body acquired')
    assert response.closed


def test_size_limit_is_enforced_without_content_length():
    fetcher, _ = downloader([Response(body=PDF * 20, headers={'Transfer-Encoding': 'chunked'})],
                            policy=DownloadPolicy(max_bytes=50))
    with pytest.raises(ResourceTooLarge):
        with fetcher.download(URL):
            pass


def test_global_deadline_is_shared_across_redirects_and_reads():
    now = [0.]
    def tick():
        now[0] += 2
    fetcher, _ = downloader([Response(on_read=tick)], policy=DownloadPolicy(total_timeout=1), clock=lambda: now[0])
    with pytest.raises(AcquisitionTimeout):
        with fetcher.download(URL):
            pass


def test_download_concurrency_and_failure_release_slots():
    fetcher, _ = downloader([Response(), Response(body=b'bad'), Response()], policy=DownloadPolicy(max_concurrent=1))
    with fetcher.download(URL):
        with pytest.raises(AcquisitionBusy):
            with fetcher.download(URL):
                pass
    with pytest.raises(InvalidInput):
        with fetcher.download(URL):
            pass
    with fetcher.download(URL) as acquired:
        assert acquired.stream.read() == PDF


def test_pinned_transport_uses_validated_ip_with_original_tls_and_host(monkeypatch):
    import aviatlas.acquisition.pdf as pdf
    calls = {}
    class Sock:
        def settimeout(self, timeout):
            calls['timeout'] = timeout
        def connect(self, address):
            calls['connect'] = address
        def do_handshake(self):
            calls['handshake'] = True
        def shutdown(self, how):
            pass
        def close(self):
            calls['closed'] = True
    sock = Sock()
    class TLS:
        def load_verify_locations(self, **kwargs):
            calls['ca_bundle'] = kwargs['cafile']
        def set_alpn_protocols(self, protocols):
            assert protocols == ['http/1.1']
        def wrap_socket(self, raw, **kwargs):
            assert raw is sock
            calls['tls'] = kwargs
            return raw
    response = Response()
    response.close = lambda: None
    class Connection:
        def __init__(self, host, port, **kwargs):
            calls['http_host'] = (host, port)
        def request(self, method, path, headers):
            assert self.sock is sock
            calls['request'] = (method, path, headers)
        def getresponse(self):
            return response
        def close(self):
            pass
    monkeypatch.setattr(pdf.socket, 'socket', lambda *args: sock)
    monkeypatch.setattr(pdf.ssl, 'create_default_context', lambda: TLS())
    monkeypatch.setattr(pdf.http.client, 'HTTPConnection', Connection)
    with PinnedHTTPTransport().open(validate_url(URL), PUBLIC, timeout=1, total_timeout=2):
        pass
    assert calls['connect'] == (PUBLIC, 443)
    assert calls['http_host'] == ('papers.example', 443)
    assert calls['tls']['server_hostname'] == 'papers.example'
    assert calls['tls']['do_handshake_on_connect'] is False
    assert calls['ca_bundle']
    assert calls['handshake'] and calls['closed']
    assert calls['request'][2]['Accept-Encoding'] == 'identity'
    assert not {'Cookie', 'Authorization', 'Proxy-Authorization'} & calls['request'][2].keys()


def test_real_http_protocol_uses_pinned_socket_and_origin_host(monkeypatch):
    import aviatlas.acquisition.pdf as pdf
    from threading import Thread
    client, server = socket.socketpair()
    request = []
    def serve():
        try:
            with server.makefile('rb') as handle:
                while True:
                    line = handle.readline()
                    request.append(line)
                    if line == b'\r\n':
                        break
                server.sendall(b'HTTP/1.1 200 OK\r\nContent-Type: application/pdf\r\nContent-Length: ' +
                               str(len(PDF)).encode() + b'\r\nConnection: close\r\n\r\n' + PDF)
        finally:
            server.close()
    class PinnedSocket:
        def connect(self, address):
            assert address == (PUBLIC, 80)
        def __getattr__(self, name):
            return getattr(client, name)
    monkeypatch.setenv('HTTP_PROXY', 'http://user:secret@127.0.0.1:9999')
    monkeypatch.setattr(pdf.socket, 'socket', lambda *args: PinnedSocket())
    monkeypatch.setattr(pdf.socket, 'getaddrinfo', lambda *args: pytest.fail('Pinned transport must not resolve again'))
    thread = Thread(target=serve)
    thread.start()
    try:
        with PinnedHTTPTransport().open(validate_url('http://papers.example/a.pdf'), PUBLIC,
                                        timeout=1, total_timeout=2) as response:
            assert response.read() == PDF
    finally:
        client.close()
        thread.join(3)
        server.close()
    assert not thread.is_alive()
    headers = b''.join(request)
    assert headers.startswith(b'GET /a.pdf HTTP/1.1\r\n')
    assert b'Host: papers.example\r\n' in headers
    assert b'Authorization' not in headers and b'secret' not in headers


@pytest.mark.parametrize('part', ['headers', 'body'])
def test_total_deadline_interrupts_slow_response(monkeypatch, part):
    import aviatlas.acquisition.pdf as pdf
    from threading import Thread
    import time
    client, server = socket.socketpair()
    release = Event()
    def serve():
        try:
            with server.makefile('rb') as handle:
                while handle.readline() != b'\r\n':
                    pass
                if part == 'headers':
                    server.sendall(b'HTTP/1.1 200 OK\r\nX-Slow: ')
                else:
                    server.sendall(b'HTTP/1.1 200 OK\r\nContent-Length: 100\r\nConnection: close\r\n\r\n%PDF-')
                release.wait(2)
        finally:
            server.close()
    class PinnedSocket:
        def connect(self, address):
            pass
        def __getattr__(self, name):
            return getattr(client, name)
    monkeypatch.setattr(pdf.socket, 'socket', lambda *args: PinnedSocket())
    thread = Thread(target=serve)
    thread.start()
    start = time.monotonic()
    try:
        with pytest.raises(AcquisitionTimeout):
            with PinnedHTTPTransport().open(validate_url('http://papers.example/a.pdf'), PUBLIC,
                                            timeout=1, total_timeout=.05) as response:
                response.read()
        assert time.monotonic() - start < .8
    finally:
        release.set()
        client.close()
        thread.join(3)
        server.close()


def test_fallback_uses_only_prevalidated_addresses_with_shared_budget():
    calls = []
    class Fallback:
        @contextmanager
        def open(self, target, address, **kwargs):
            calls.append(address)
            if address == PUBLIC:
                raise AcquisitionFailed('connection failed')
            yield Response()
    fetcher = PublicPDFDownloader(resolver=lambda *args: [PUBLIC, '8.8.8.8'], transport=Fallback())
    with fetcher.download(URL) as acquired:
        assert acquired.stream.read() == PDF
    assert calls == [PUBLIC, '8.8.8.8']
