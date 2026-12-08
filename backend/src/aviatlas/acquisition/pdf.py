"""Shared PDF/HTML/Markdown/text acquisition with pinned IPs, verified TLS and bounded downloads."""
from contextlib import ExitStack, contextmanager
from dataclasses import dataclass
from datetime import datetime, timezone
import hashlib
import http.client
from pathlib import PurePosixPath
import re
import socket
import ssl
from tempfile import TemporaryFile
from threading import BoundedSemaphore, Event, Timer
import time
from typing import BinaryIO
from urllib.parse import unquote, urljoin, urlsplit

import certifi

from aviatlas.acquisition.url_policy import URLTarget, public_address, resolve_public, validate_url
from aviatlas.parsing.formats import UnsupportedFormat, decode_text
from aviatlas.parsing.html_parser import HTML_MAX_BYTES, extract_html
from aviatlas.parsing.text_parser import parse_markdown, parse_text
from aviatlas.services.errors import (
    AcquisitionBusy, AcquisitionFailed, AcquisitionTimeout, InvalidInput, ResourceTooLarge,
)


TEXT_MAX_BYTES = 2 * 1024 * 1024
HTML_TYPES = frozenset({'text/html', 'application/xhtml+xml'})
MARKDOWN_TYPES = frozenset({'text/markdown', 'text/x-markdown'})
TEXT_TYPES = MARKDOWN_TYPES | {'text/plain'}
GENERIC_TYPES = frozenset({'', 'application/octet-stream', 'binary/octet-stream'})
SUFFIXES = {'pdf': 'pdf', 'html': 'html', 'markdown': 'md', 'text': 'txt'}
_HTML_SIGNATURE = re.compile(br'<(?:!doctype\s+html|html)\b', re.I)


@dataclass(frozen=True)
class DownloadPolicy:
    max_bytes: int = 20 * 1024 * 1024
    total_timeout: float = 30.0
    socket_timeout: float = 10.0
    max_redirects: int = 3
    max_concurrent: int = 2

    def __post_init__(self):
        if min(self.max_bytes, self.total_timeout, self.socket_timeout, self.max_concurrent) <= 0 or self.max_redirects < 0:
            raise ValueError('Download limits must be positive.')


@dataclass
class AcquiredPDF:
    stream: BinaryIO
    filename: str
    source_url: str
    resolved_url: str
    sha256: str
    acquired_at: datetime
    source_format: str = "pdf"
    content_type: str = "application/pdf"


class PinnedHTTPTransport:
    """Never resolve a hostname a second time or consult proxy/cookie settings."""
    @contextmanager
    def open(self, target: URLTarget, address: str, *, timeout: float, total_timeout: float):
        ip = public_address(address)
        sock = socket.socket(socket.AF_INET6 if ip.version == 6 else socket.AF_INET, socket.SOCK_STREAM)
        connection = http.client.HTTPConnection(target.host, target.port, timeout=timeout)
        timed_out = Event()
        active = [sock]
        def expire():
            timed_out.set()
            try:
                active[0].shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
        timer = Timer(total_timeout, expire)
        timer.daemon = True
        timer.start()
        try:
            sock.settimeout(min(timeout, total_timeout))
            sock.connect((str(ip), target.port))
            if target.scheme == 'https':
                context = ssl.create_default_context()
                context.load_verify_locations(cafile=certifi.where())
                context.set_alpn_protocols(['http/1.1'])
                # Keep the connected descriptor visible to the deadline timer
                # while TLS wraps it; no handshake is allowed before that swap.
                sock = context.wrap_socket(sock, server_hostname=target.host, do_handshake_on_connect=False)
                active[0] = sock
                if timed_out.is_set():
                    raise AcquisitionTimeout('Resource download exceeded the total time limit.')
                sock.do_handshake()
            connection.sock = sock
            connection.request('GET', target.path, headers={
                'Accept': ('application/pdf, text/html;q=0.9, application/xhtml+xml;q=0.9, text/markdown;q=0.8, '
                           'text/plain;q=0.8, application/octet-stream;q=0.7'),
                'Accept-Encoding': 'identity', 'User-Agent': 'AviAtlas/0.1', 'Connection': 'close',
            })
            response = connection.getresponse()
            try:
                yield response
            finally:
                response.close()
            if timed_out.is_set():
                raise AcquisitionTimeout('Resource download exceeded the total time limit.')
        except (OSError, http.client.HTTPException) as exc:
            if timed_out.is_set() or isinstance(exc, TimeoutError):
                raise AcquisitionTimeout('Resource download timed out.') from exc
            raise AcquisitionFailed('Could not download the public resource.') from exc
        finally:
            timer.cancel()
            connection.close()
            sock.close()


class PublicPDFDownloader:
    allowed_formats = frozenset({"pdf"})
    def __init__(self, policy: DownloadPolicy | None = None, *, resolver=resolve_public,
                 transport=None, clock=time.monotonic):
        self.policy = policy or DownloadPolicy()
        self.resolver, self.transport, self.clock = resolver, transport or PinnedHTTPTransport(), clock
        self._slots = BoundedSemaphore(self.policy.max_concurrent)

    def _remaining(self, deadline):
        remaining = deadline - self.clock()
        if remaining <= 0:
            raise AcquisitionTimeout('Resource download exceeded the total time limit.')
        return remaining

    @contextmanager
    def download(self, url: str, *, formats=None, validate_article=True):
        """Download into a temporary file. `formats` narrows the accepted formats; with
        `validate_article=False` an HTML page is returned even without article text (landing pages)."""
        formats = self.allowed_formats if formats is None else self.allowed_formats & frozenset(formats)
        original = validate_url(url)
        if not self._slots.acquire(blocking=False):
            raise AcquisitionBusy('Too many resource downloads. Please retry shortly.')
        try:
            with TemporaryFile(mode='w+b') as stream:
                acquired = self._download(original, stream, formats, validate_article)
                stream.seek(0)
                yield acquired
        finally:
            self._slots.release()

    @contextmanager
    def _open_response(self, target, addresses, deadline):
        # Fall back between validated addresses only when opening the response
        # fails. Never retry a body or reinterpret an HTTP denial as a redirect.
        with ExitStack() as stack:
            for index, address in enumerate(addresses):
                remaining = self._remaining(deadline)
                try:
                    response = stack.enter_context(self.transport.open(
                        target, address, timeout=min(self.policy.socket_timeout, remaining), total_timeout=remaining))
                except (AcquisitionFailed, AcquisitionTimeout):
                    if index + 1 == len(addresses):
                        raise
                else:
                    break
            yield response

    @staticmethod
    def _identify(stream, mime, target, formats) -> str:
        """Pick the format from the declared type, then the content signature, then the path suffix."""
        prefix = stream.read(1024)
        suffix = PurePosixPath(unquote(urlsplit(target.url).path)).suffix.lower()
        html = _HTML_SIGNATURE.search(prefix) is not None
        if 'pdf' in formats and mime not in HTML_TYPES | TEXT_TYPES and b'%PDF-' in prefix:
            return 'pdf'
        if 'html' in formats and (mime in HTML_TYPES or (mime in GENERIC_TYPES and html)):
            return 'html'
        if mime in TEXT_TYPES or (mime in GENERIC_TYPES and not html and suffix in {'.md', '.markdown', '.txt'}):
            markdown = mime in MARKDOWN_TYPES or suffix in {'.md', '.markdown'}
            kind = 'markdown' if markdown else 'text'
            if kind in formats:
                return kind
        raise InvalidInput('The remote resource is not a supported PDF, HTML article, Markdown or text file.')

    def _download(self, original, stream, formats, validate_article):
        deadline = self.clock() + self.policy.total_timeout
        target, seen = original, set()
        for hop in range(self.policy.max_redirects + 1):
            if target.url in seen:
                raise InvalidInput('Resource redirect loop detected.')
            seen.add(target.url)
            addresses = self.resolver(target.host, target.port, self._remaining(deadline))
            if not addresses:
                raise AcquisitionFailed('The resource hostname has no usable address.')
            # Defend at the connection boundary even with a custom resolver.
            addresses = [str(public_address(address)) for address in addresses]
            with self._open_response(target, addresses[:8], deadline) as response:
                if response.status in {301, 302, 303, 307, 308}:
                    location = response.getheader('Location')
                    if not location or hop >= self.policy.max_redirects:
                        raise InvalidInput('Resource redirect is missing or exceeds the redirect limit.')
                    redirected = validate_url(urljoin(target.url, location))
                    if target.scheme == 'https' and redirected.scheme != 'https':
                        raise InvalidInput('HTTPS resources cannot redirect to HTTP.')
                    target = redirected
                    continue
                if response.status != 200:
                    raise AcquisitionFailed(f'Remote resource returned HTTP {response.status}. Only publicly accessible resources are supported.')
                content_type = response.getheader('Content-Type') or ''
                mime = content_type.split(';', 1)[0].strip().lower()
                allowed_mime = set(GENERIC_TYPES)
                if 'pdf' in formats:
                    allowed_mime.add('application/pdf')
                if 'html' in formats:
                    allowed_mime |= HTML_TYPES
                if formats & {'markdown', 'text'}:
                    allowed_mime |= TEXT_TYPES
                if mime not in allowed_mime:
                    raise InvalidInput('The URL does not return a supported resource type.')
                limit = self.policy.max_bytes
                if mime in HTML_TYPES:
                    limit = min(limit, HTML_MAX_BYTES)
                elif mime in TEXT_TYPES:
                    limit = min(limit, TEXT_MAX_BYTES)
                if (response.getheader('Content-Encoding') or 'identity').strip().lower() != 'identity':
                    raise InvalidInput('Compressed HTTP responses are not supported for resource imports.')
                transfer = (response.getheader('Transfer-Encoding') or '').strip().lower()
                length_header = response.getheader('Content-Length')
                if transfer not in {'', 'chunked'} or (transfer and length_header is not None):
                    raise AcquisitionFailed('The remote response has unsupported or ambiguous framing.')
                length = None
                if length_header is not None:
                    if not re.fullmatch(r'[0-9]{1,20}', length_header.strip()):
                        raise AcquisitionFailed('The remote response has an invalid content length.')
                    length = int(length_header)
                    if length > limit:
                        raise ResourceTooLarge('The remote resource exceeds the download size limit.')
                digest, size = hashlib.sha256(), 0
                while True:
                    self._remaining(deadline)
                    block = response.read1(min(64 * 1024, limit - size + 1))
                    if not block:
                        break
                    first_block = size == 0
                    size += len(block)
                    if first_block and 'html' in formats and mime in GENERIC_TYPES:
                        prefix = block[:1024]
                        if b'%PDF-' not in prefix and _HTML_SIGNATURE.search(prefix):
                            limit = min(limit, HTML_MAX_BYTES)
                            if length is not None and length > limit:
                                raise ResourceTooLarge('HTML exceeds the 2 MiB extraction limit.')
                    if size > limit:
                        raise ResourceTooLarge('The remote resource exceeds the download size limit.')
                    stream.write(block)
                    digest.update(block)
                self._remaining(deadline)
                if length is not None and size != length:
                    raise AcquisitionFailed('The remote resource download was incomplete.')
                stream.seek(0)
                source_format = self._identify(stream, mime, target, formats)
                stream.seek(0)
                if source_format == 'html':
                    if size > HTML_MAX_BYTES:
                        raise ResourceTooLarge('HTML exceeds the 2 MiB extraction limit.')
                    if validate_article:
                        try:
                            extract_html(stream.read(HTML_MAX_BYTES + 1), base_url=target.url, content_type=content_type)
                        except UnsupportedFormat as exc:
                            raise InvalidInput(str(exc)) from exc
                elif source_format in {'markdown', 'text'}:
                    if size > TEXT_MAX_BYTES:
                        raise ResourceTooLarge('Text resources are limited to 2 MiB.')
                    try:
                        text = decode_text(stream.read())
                    except UnsupportedFormat as exc:
                        raise InvalidInput(str(exc)) from exc
                    if not (parse_markdown if source_format == 'markdown' else parse_text)(text).blocks:
                        raise InvalidInput('The text resource is empty.')
                stem = PurePosixPath(unquote(urlsplit(target.url).path)).stem
                stem = re.sub(r'[^\w. -]', '_', stem).strip(' .')[:160] or 'resource'
                return AcquiredPDF(stream, f'{stem}.{SUFFIXES[source_format]}', original.url, target.url,
                                   digest.hexdigest(), datetime.now(timezone.utc), source_format, content_type)
        raise InvalidInput('Resource redirect limit exceeded.')


class PublicResourceDownloader(PublicPDFDownloader):
    """Share the same network policy and concurrency bound for PDF, HTML, Markdown and text."""
    allowed_formats = frozenset({'pdf', 'html', 'markdown', 'text'})
