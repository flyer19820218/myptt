#!/usr/bin/env python3
"""
MyPTT Zero-Dependency Local Python Server (Python 3.9+ stdlib only)
Runs identically to worker/index.js & server.mjs:
  - /ws      : RFC 6455 WebSocket proxy -> wss://ws.ptt.cc/bbs (Origin: https://term.ptt.cc)
  - /api/img : Referer-free image proxy
  - /*       : Static files from ./public
"""

import asyncio
import base64
import hashlib
import json
import mimetypes
import os
import secrets
import socket
import ssl
import struct
import urllib.parse
import urllib.request
from pathlib import Path

HOST = os.environ.get("HOST", "0.0.0.0")
PORT = int(os.environ.get("PORT", "3456"))
PUBLIC_DIR = (Path(__file__).resolve().parent / "public").resolve()

PTT_HOST = "ws.ptt.cc"
PTT_PORT = 443
PTT_PATH = "/bbs"
PTT_ORIGIN = "https://term.ptt.cc"
WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"

ALLOWED_IMAGE_HOSTS = (
    "i.imgur.com",
    "imgur.com",
    "m.imgur.com",
    "pbs.twimg.com",
    "i.redd.it",
    "preview.redd.it",
    "i.ibb.co",
    "i.postimg.cc",
    "upload.cc",
    "lurl.cc",
    "myppt.cc",
    "meee.com.tw",
    "i.meee.com.tw",
    "cdn.discordapp.com",
    "media.discordapp.net",
    "i.ytimg.com",
    "img.youtube.com",
    "lh3.googleusercontent.com",
)

MIME_OVERRIDES = {
    ".html": "text/html; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".mjs": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".ico": "image/x-icon",
}


def is_allowed_image_host(hostname: str) -> bool:
    h = (hostname or "").lower()
    return any(h == a or h.endswith("." + a) for a in ALLOWED_IMAGE_HOSTS)


def xor_mask(data: bytes, mask: bytes) -> bytes:
    out = bytearray(data)
    m0, m1, m2, m3 = mask[0], mask[1], mask[2], mask[3]
    for i in range(len(out)):
        r = i & 3
        if r == 0:
            out[i] ^= m0
        elif r == 1:
            out[i] ^= m1
        elif r == 2:
            out[i] ^= m2
        else:
            out[i] ^= m3
    return bytes(out)


async def read_ws_frame(reader: asyncio.StreamReader):
    """Read one RFC 6455 WebSocket frame. Returns (fin, opcode, payload) or None on EOF."""
    try:
        hdr = await reader.readexactly(2)
    except asyncio.IncompleteReadError:
        return None

    b1, b2 = hdr[0], hdr[1]
    fin = (b1 & 0x80) != 0
    opcode = b1 & 0x0F
    masked = (b2 & 0x80) != 0
    length = b2 & 0x7F

    try:
        if length == 126:
            length = struct.unpack("!H", await reader.readexactly(2))[0]
        elif length == 127:
            length = struct.unpack("!Q", await reader.readexactly(8))[0]

        mask_key = await reader.readexactly(4) if masked else None
        payload = await reader.readexactly(length) if length > 0 else b""
    except asyncio.IncompleteReadError:
        return None

    if masked and mask_key:
        payload = xor_mask(payload, mask_key)

    return fin, opcode, payload


def build_ws_frame(fin: bool, opcode: int, payload: bytes, mask: bool = False) -> bytes:
    b1 = (0x80 if fin else 0x00) | (opcode & 0x0F)
    length = len(payload)
    mask_bit = 0x80 if mask else 0x00

    if length < 126:
        header = bytes([b1, mask_bit | length])
    elif length < 65536:
        header = bytes([b1, mask_bit | 126]) + struct.pack("!H", length)
    else:
        header = bytes([b1, mask_bit | 127]) + struct.pack("!Q", length)

    if mask:
        key = secrets.token_bytes(4)
        return header + key + xor_mask(payload, key)
    return header + payload


async def open_ptt_upstream():
    """Open TLS WebSocket connection to wss://ws.ptt.cc/bbs with Origin: https://term.ptt.cc."""
    ssl_ctx = ssl.create_default_context()
    reader, writer = await asyncio.open_connection(PTT_HOST, PTT_PORT, ssl=ssl_ctx, server_hostname=PTT_HOST)

    ws_key = base64.b64encode(secrets.token_bytes(16)).decode("ascii")
    req = (
        f"GET {PTT_PATH} HTTP/1.1\r\n"
        f"Host: {PTT_HOST}\r\n"
        f"Upgrade: websocket\r\n"
        f"Connection: Upgrade\r\n"
        f"Origin: {PTT_ORIGIN}\r\n"
        f"Sec-WebSocket-Key: {ws_key}\r\n"
        f"Sec-WebSocket-Version: 13\r\n"
        f"User-Agent: Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36\r\n"
        f"\r\n"
    )
    writer.write(req.encode("ascii"))
    await writer.drain()

    raw_resp = await reader.readuntil(b"\r\n\r\n")
    status_line = raw_resp.split(b"\r\n", 1)[0].decode("latin1", errors="replace")
    if "101" not in status_line:
        writer.close()
        raise RuntimeError(f"PTT WebSocket handshake failed: {status_line}")

    return reader, writer


async def handle_ws_proxy(client_reader, client_writer, headers):
    ws_key = headers.get("sec-websocket-key")
    if not ws_key:
        client_writer.write(b"HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\nMissing Sec-WebSocket-Key")
        await client_writer.drain()
        return

    try:
        up_reader, up_writer = await open_ptt_upstream()
    except Exception as exc:
        msg = f"Failed to connect PTT: {exc}".encode("utf-8")
        client_writer.write(
            f"HTTP/1.1 502 Bad Gateway\r\nContent-Length: {len(msg)}\r\nConnection: close\r\n\r\n".encode("ascii")
            + msg
        )
        await client_writer.drain()
        return

    accept = base64.b64encode(hashlib.sha1((ws_key + WS_GUID).encode("ascii")).digest()).decode("ascii")
    handshake = (
        "HTTP/1.1 101 Switching Protocols\r\n"
        "Upgrade: websocket\r\n"
        "Connection: Upgrade\r\n"
        f"Sec-WebSocket-Accept: {accept}\r\n"
        "\r\n"
    )
    client_writer.write(handshake.encode("ascii"))
    await client_writer.drain()

    async def pipe_client_to_up():
        while True:
            frame = await read_ws_frame(client_reader)
            if frame is None:
                break
            fin, opcode, payload = frame
            if opcode == 0x8:  # Close
                up_writer.write(build_ws_frame(True, 0x8, payload, mask=True))
                await up_writer.drain()
                break
            if opcode == 0x9:  # Ping -> reply Pong directly
                client_writer.write(build_ws_frame(True, 0xA, payload, mask=False))
                await client_writer.drain()
                continue
            up_writer.write(build_ws_frame(fin, opcode, payload, mask=True))
            await up_writer.drain()

    async def pipe_up_to_client():
        while True:
            frame = await read_ws_frame(up_reader)
            if frame is None:
                break
            fin, opcode, payload = frame
            if opcode == 0x8:  # Close
                client_writer.write(build_ws_frame(True, 0x8, payload, mask=False))
                await client_writer.drain()
                break
            if opcode == 0x9:  # Ping from PTT -> reply Pong
                up_writer.write(build_ws_frame(True, 0xA, payload, mask=True))
                await up_writer.drain()
                continue
            client_writer.write(build_ws_frame(fin, opcode, payload, mask=False))
            await client_writer.drain()

    t1 = asyncio.create_task(pipe_client_to_up())
    t2 = asyncio.create_task(pipe_up_to_client())
    try:
        _, pending = await asyncio.wait({t1, t2}, return_when=asyncio.FIRST_COMPLETED)
        for p in pending:
            p.cancel()
    finally:
        for w in (up_writer, client_writer):
            try:
                w.close()
            except Exception:
                pass


def fetch_webptt_sync(bbs_path: str):
    target_url = f"https://www.ptt.cc{bbs_path}"
    req = urllib.request.Request(
        target_url,
        headers={
            "Cookie": "over18=1",
            "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/125.0.0.0 Safari/537.36",
            "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        },
    )
    with urllib.request.urlopen(req, timeout=15) as resp:
        return resp.status, resp.read(5 * 1024 * 1024)


def fetch_image_sync(target_url: str):
    req = urllib.request.Request(
        target_url,
        headers={
            "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/125.0.0.0 Safari/537.36",
            "Accept": "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
        },
    )
    with urllib.request.urlopen(req, timeout=15) as resp:
        ctype = resp.headers.get("Content-Type", "application/octet-stream")
        body = resp.read(15 * 1024 * 1024)  # 15MB safety cap
        return resp.status, ctype, body


async def send_http(writer, status: str, content_type: str, body: bytes, extra_headers: str = ""):
    head = (
        f"HTTP/1.1 {status}\r\n"
        f"Content-Type: {content_type}\r\n"
        f"Content-Length: {len(body)}\r\n"
        f"Connection: close\r\n"
        f"{extra_headers}"
        f"\r\n"
    ).encode("ascii")
    writer.write(head + body)
    await writer.drain()


async def handle_client(reader: asyncio.StreamReader, writer: asyncio.StreamWriter):
    try:
        raw_head = await asyncio.wait_for(reader.readuntil(b"\r\n\r\n"), timeout=15)
    except Exception:
        writer.close()
        return

    try:
        lines = raw_head.decode("latin1").split("\r\n")
        parts = lines[0].split(" ")
        if len(parts) < 2:
            writer.close()
            return
        method, raw_target = parts[0].upper(), parts[1]
        headers = {}
        for line in lines[1:]:
            if ":" in line:
                k, v = line.split(":", 1)
                headers[k.strip().lower()] = v.strip()

        parsed = urllib.parse.urlsplit(raw_target)
        pathname = urllib.parse.unquote(parsed.path)

        # 1. WebSocket /ws proxy
        if pathname == "/ws" and headers.get("upgrade", "").lower() == "websocket":
            await handle_ws_proxy(reader, writer, headers)
            return

        # 2. Health check
        if pathname == "/api/health":
            payload = json.dumps({"ok": True, "mode": "local-python"}).encode("utf-8")
            await send_http(writer, "200 OK", "application/json; charset=utf-8", payload)
            return

        # 2.5 Web PTT read-only proxy (strictly limited to https://www.ptt.cc/bbs/...)
        if pathname == "/api/webptt":
            qs = urllib.parse.parse_qs(parsed.query)
            bbs_path = (qs.get("path") or [""])[0]
            if not bbs_path.startswith("/bbs/") or ".." in bbs_path or "\r" in bbs_path or "\n" in bbs_path:
                await send_http(writer, "400 Bad Request", "text/plain", b"Invalid bbs path")
                return
            try:
                status, html_bytes = await asyncio.to_thread(fetch_webptt_sync, bbs_path)
                await send_http(
                    writer,
                    f"{status} OK",
                    "text/html; charset=utf-8",
                    html_bytes,
                    "Cache-Control: no-cache\r\n",
                )
            except urllib.error.HTTPError as exc:
                await send_http(writer, f"{exc.code} Error", "text/plain; charset=utf-8", f"PTT HTTP {exc.code}".encode("utf-8"))
            except Exception as exc:
                await send_http(writer, "502 Bad Gateway", "text/plain; charset=utf-8", f"WebPTT proxy error: {exc}".encode("utf-8"))
            return

        # 3. Referer-free Image Proxy
        if pathname == "/api/img":
            qs = urllib.parse.parse_qs(parsed.query)
            target = (qs.get("url") or [""])[0]
            u = urllib.parse.urlsplit(target)
            if u.scheme not in ("http", "https") or not is_allowed_image_host(u.hostname or ""):
                await send_http(writer, "403 Forbidden", "text/plain", b"Host not allowed")
                return
            try:
                status, ctype, data = await asyncio.to_thread(fetch_image_sync, target)
                if not (ctype.startswith("image/") or ctype.startswith("video/")):
                    await send_http(writer, "415 Unsupported Media Type", "text/plain", b"Not an image")
                    return
                await send_http(
                    writer,
                    f"{status} OK",
                    ctype,
                    data,
                    "Cache-Control: public, max-age=86400\r\nX-Content-Type-Options: nosniff\r\n",
                )
            except Exception as exc:
                await send_http(writer, "502 Bad Gateway", "text/plain", f"Proxy error: {exc}".encode("utf-8"))
            return

        # 4. Static files from ./public
        if method not in ("GET", "HEAD"):
            await send_http(writer, "405 Method Not Allowed", "text/plain", b"Method Not Allowed")
            return

        rel = pathname.lstrip("/") or "index.html"
        file_path = (PUBLIC_DIR / rel).resolve()
        if not str(file_path).startswith(str(PUBLIC_DIR)) or not file_path.is_file():
            await send_http(writer, "404 Not Found", "text/plain; charset=utf-8", b"Not Found")
            return

        ext = file_path.suffix.lower()
        ctype = MIME_OVERRIDES.get(ext) or mimetypes.guess_type(str(file_path))[0] or "application/octet-stream"
        data = file_path.read_bytes()
        cache = "no-cache" if ext in (".html", ".js", ".css") else "public, max-age=300"
        body = b"" if method == "HEAD" else data
        await send_http(writer, "200 OK", ctype, body, f"Cache-Control: {cache}\r\n")
    except Exception as exc:
        print(f"[Server Error] {exc}")
    finally:
        try:
            writer.close()
        except Exception:
            pass


def get_lan_ips():
    ips = []
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))
        ip = s.getsockname()[0]
        s.close()
        if ip and not ip.startswith("127."):
            ips.append(ip)
    except Exception:
        pass
    return ips


async def main():
    server = await asyncio.start_server(handle_client, HOST, PORT)
    print("\n🚀 MyPTT 網頁版已啟動（Python 零相依模式）！")
    print(f"   本機開啟：http://localhost:{PORT}")
    for ip in get_lan_ips():
        print(f"   手機同 Wi-Fi 開啟：http://{ip}:{PORT}")
    print(f"   WebSocket 代理：/ws -> wss://{PTT_HOST}{PTT_PATH}\n")
    async with server:
        await server.serve_forever()


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        print("\n已停止 MyPTT 伺服器。")
