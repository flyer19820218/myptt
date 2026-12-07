/**
 * MyPTT Cloudflare Worker
 * - /ws      : WebSocket proxy to wss://ws.ptt.cc/bbs with Origin: https://term.ptt.cc
 * - /api/img : Referer-free image proxy for common PTT image hosts (imgur, etc.)
 * - /*       : Static frontend assets from ./public
 */

const PTT_WS_URL = 'https://ws.ptt.cc/bbs';
const PTT_ORIGIN = 'https://term.ptt.cc';

const ALLOWED_IMAGE_HOSTS = [
  'i.imgur.com',
  'imgur.com',
  'm.imgur.com',
  'pbs.twimg.com',
  'i.redd.it',
  'preview.redd.it',
  'i.ibb.co',
  'i.postimg.cc',
  'upload.cc',
  'lurl.cc',
  'myppt.cc',
  'meee.com.tw',
  'i.meee.com.tw',
  'cdn.discordapp.com',
  'media.discordapp.net',
  'i.ytimg.com',
  'img.youtube.com',
  'lh3.googleusercontent.com',
];

function isAllowedImageHost(hostname) {
  const h = hostname.toLowerCase();
  return ALLOWED_IMAGE_HOSTS.some((allowed) => h === allowed || h.endsWith('.' + allowed));
}

async function handleWebSocket(request) {
  const upgrade = request.headers.get('Upgrade');
  if (!upgrade || upgrade.toLowerCase() !== 'websocket') {
    return new Response('Expected WebSocket Upgrade', { status: 426 });
  }

  let upstreamResp;
  try {
    upstreamResp = await fetch(PTT_WS_URL, {
      headers: {
        Upgrade: 'websocket',
        Origin: PTT_ORIGIN,
        'User-Agent':
          request.headers.get('User-Agent') ||
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
      },
    });
  } catch (err) {
    return new Response(`Failed to reach PTT: ${err.message}`, { status: 502 });
  }

  const upstream = upstreamResp.webSocket;
  if (!upstream) {
    return new Response(`PTT rejected WebSocket upgrade (HTTP ${upstreamResp.status})`, {
      status: 502,
    });
  }

  const pair = new WebSocketPair();
  const [client, server] = Object.values(pair);

  server.accept();
  upstream.accept();

  server.addEventListener('message', (event) => {
    try {
      upstream.send(event.data);
    } catch {
      // ignore send after close
    }
  });

  upstream.addEventListener('message', (event) => {
    try {
      server.send(event.data);
    } catch {
      // ignore send after close
    }
  });

  const closeBoth = (code = 1000, reason = '') => {
    const safeCode = code >= 1000 && code <= 4999 && code !== 1005 && code !== 1006 ? code : 1000;
    try {
      server.close(safeCode, reason);
    } catch {}
    try {
      upstream.close(safeCode, reason);
    } catch {}
  };

  server.addEventListener('close', (e) => closeBoth(e.code, e.reason));
  upstream.addEventListener('close', (e) => closeBoth(e.code, e.reason));
  server.addEventListener('error', () => closeBoth(1011, 'client error'));
  upstream.addEventListener('error', () => closeBoth(1011, 'upstream error'));

  return new Response(null, {
    status: 101,
    webSocket: client,
  });
}

async function handleWebPttProxy(request) {
  const url = new URL(request.url);
  const bbsPath = url.searchParams.get('path') || '';
  if (!bbsPath.startsWith('/bbs/') || bbsPath.includes('..') || /[\r\n]/.test(bbsPath)) {
    return new Response('Invalid bbs path', { status: 400 });
  }
  try {
    const resp = await fetch(`https://www.ptt.cc${bbsPath}`, {
      headers: {
        Cookie: 'over18=1',
        'User-Agent':
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/125.0.0.0 Safari/537.36',
      },
      redirect: 'follow',
    });
    return new Response(resp.body, {
      status: resp.status,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-cache',
      },
    });
  } catch (err) {
    return new Response(`WebPTT proxy error: ${err.message}`, { status: 502 });
  }
}

async function handleImageProxy(request) {
  const url = new URL(request.url);
  const target = url.searchParams.get('url');
  if (!target) {
    return new Response('Missing url parameter', { status: 400 });
  }

  let parsed;
  try {
    parsed = new URL(target);
  } catch {
    return new Response('Invalid URL', { status: 400 });
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return new Response('Unsupported protocol', { status: 400 });
  }

  if (!isAllowedImageHost(parsed.hostname)) {
    return new Response('Image host not in allowlist', { status: 403 });
  }

  try {
    const imgResp = await fetch(parsed.toString(), {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/125.0.0.0 Safari/537.36',
        Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
      },
      redirect: 'follow',
    });

    if (!imgResp.ok) {
      return new Response('Image fetch failed', { status: imgResp.status });
    }

    const contentType = imgResp.headers.get('content-type') || 'application/octet-stream';
    if (!contentType.startsWith('image/') && !contentType.startsWith('video/')) {
      return new Response('Not an image resource', { status: 415 });
    }

    const headers = new Headers();
    headers.set('Content-Type', contentType);
    headers.set('Cache-Control', 'public, max-age=86400');
    headers.set('X-Content-Type-Options', 'nosniff');

    return new Response(imgResp.body, {
      status: 200,
      headers,
    });
  } catch (err) {
    return new Response(`Proxy error: ${err.message}`, { status: 502 });
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === '/ws') {
      return handleWebSocket(request);
    }

    if (url.pathname === '/api/webptt') {
      return handleWebPttProxy(request);
    }

    if (url.pathname === '/api/img') {
      return handleImageProxy(request);
    }

    if (url.pathname === '/api/health') {
      return Response.json({ ok: true, mode: 'cloudflare-worker' });
    }

    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }

    return new Response('Not Found', { status: 404 });
  },
};
