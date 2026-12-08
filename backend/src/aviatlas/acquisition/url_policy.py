"""Canonical URL validation and public-address resolution for pinned connections."""
from concurrent.futures import ThreadPoolExecutor, TimeoutError as FutureTimeout
from dataclasses import dataclass
import ipaddress
import re
import socket
from threading import BoundedSemaphore
from urllib.parse import quote, urlsplit, urlunsplit

from aviatlas.services.errors import AcquisitionFailed, AcquisitionTimeout, InvalidInput

_DNS_POOL = ThreadPoolExecutor(max_workers=4, thread_name_prefix='aviatlas-dns')
_DNS_SLOTS = BoundedSemaphore(4)
_CLOUD_INFRASTRUCTURE = ipaddress.ip_address('168.63.129.16')
_NAT64 = (ipaddress.ip_network('64:ff9b::/96'), ipaddress.ip_network('64:ff9b:1::/48'))


@dataclass(frozen=True)
class URLTarget:
    url: str
    scheme: str
    host: str
    port: int
    path: str


def validate_url(url: str) -> URLTarget:
    if not url or len(url) > 4096 or '\\' in url or any(c.isspace() or ord(c) < 32 or ord(c) == 127 for c in url):
        raise InvalidInput('Provide an HTTP(S) URL without whitespace or control characters (maximum 4096 characters).')
    try:
        parsed = urlsplit(url)
        if parsed.scheme not in {'http', 'https'} or not parsed.hostname:
            raise ValueError()
        if parsed.username is not None or parsed.password is not None:
            raise ValueError()
        host = parsed.hostname.rstrip('.').encode('idna').decode('ascii').lower()
        if not host or '%' in host:
            raise ValueError()
        port = parsed.port if parsed.port is not None else (443 if parsed.scheme == 'https' else 80)
        if port != (443 if parsed.scheme == 'https' else 80) or parsed.netloc.endswith(':'):
            raise ValueError()
        try:
            literal = ipaddress.ip_address(host)
        except ValueError:
            if len(host) > 253 or '.' not in host or any(
                not re.fullmatch(r'[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?', label) for label in host.split('.')
            ):
                raise ValueError()
        else:
            public_address(str(literal))
        netloc = f'[{host}]' if ':' in host else host
        path = quote(parsed.path or '/', safe="/%:@!$&'()*+,;=-._~")
        query = quote(parsed.query, safe="/%?:@!$&'()*+,;=-._~")
        canonical = urlunsplit((parsed.scheme, netloc, path, query, ''))
        return URLTarget(canonical, parsed.scheme, host, port, path + ('?' + query if query else ''))
    except (ValueError, UnicodeError) as exc:
        raise InvalidInput('Only public HTTP(S) URLs on their default ports, without credentials, are supported.') from exc


def public_address(value: str):
    if '%' in value:
        raise InvalidInput('Scoped IP addresses are not supported.')
    try:
        address = ipaddress.ip_address(value)
    except ValueError as exc:
        raise InvalidInput('The resource address is not a public IP address.') from exc
    if not address.is_global or address.is_multicast or address.is_reserved or address == _CLOUD_INFRASTRUCTURE:
        raise InvalidInput('Local, private and reserved network addresses are not allowed.')
    if isinstance(address, ipaddress.IPv6Address) and (
        address.ipv4_mapped or address.sixtofour or address.teredo or address.is_site_local
        or any(address in network for network in _NAT64)
    ):
        raise InvalidInput('IPv6 address translation and tunnel addresses are not supported.')
    return address


def resolve_public(host: str, port: int, timeout: float) -> list[str]:
    try:
        literal = ipaddress.ip_address(host)
    except ValueError:
        literal = None
    if literal is not None:
        return [str(public_address(str(literal)))]
    if not _DNS_SLOTS.acquire(blocking=False):
        raise AcquisitionFailed('Resource DNS resolution is busy. Please retry.')
    try:
        future = _DNS_POOL.submit(socket.getaddrinfo, host, port, 0, socket.SOCK_STREAM)
    except BaseException:
        _DNS_SLOTS.release()
        raise
    future.add_done_callback(lambda _: _DNS_SLOTS.release())
    try:
        results = future.result(timeout=timeout)
    except FutureTimeout as exc:
        future.cancel()
        raise AcquisitionTimeout('Resource DNS resolution timed out.') from exc
    except OSError as exc:
        raise AcquisitionFailed('The resource hostname could not be resolved.') from exc
    addresses = list(dict.fromkeys(str(public_address(result[4][0])) for result in results))
    if not addresses:
        raise AcquisitionFailed('The resource hostname has no usable address.')
    # Validate every returned address, including those not used for fallback.
    return addresses[:8]
