/**
 * MyPTT Local Node.js Server
 * Runs the full app locally (Mac + LAN iPhone/iPad) with identical endpoints to Cloudflare Workers:
 * - /ws      : WebSocket proxy to wss://ws.ptt.cc/bbs (Origin: https://term.ptt.cc)
 * - /api/img : Referer-free image proxy
 * - /*       : Static files from ./public
 */

import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import WebSocket, { WebSocketServer } from 'ws';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const PORT = Number(process.env.PORT || 3456);
const HOST = process.env.HOST || '0.0.0.0';

const PTT_WS_URL = 'wss://ws.ptt.cc/bbs';
const PTT_ORIGIN = 'https://term.ptt.cc';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
};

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

async function handleWebPttProxy(req, res, url) {
  const bbsPath = url.searchParams.get('path') || '';
  if (!bbsPath.startsWith('/bbs/') || bbsPath.includes('..') || /[\r\n]/.test(bbsPath)) {
    res.writeHead(400);
    res.end('Invalid bbs path');
    return;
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
    const html = await resp.text();
    res.writeHead(resp.status, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-cache',
    });
    res.end(html);
  } catch (err) {
    res.writeHead(502);
    res.end(`WebPTT proxy error: ${err.message}`);
  }
}

async function handleImageProxy(req, res, url) {
  const target = url.searchParams.get('url');
  if (!target) {
    res.writeHead(400);
    res.end('Missing url');
    return;
  }

  let parsed;
  try {
    parsed = new URL(target);
  } catch {
    res.writeHead(400);
    res.end('Invalid url');
    return;
  }

  if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || !isAllowedImageHost(parsed.hostname)) {
    res.writeHead(403);
    res.end('Host not allowed');
    return;
  }

  try {
    const resp = await fetch(parsed.toString(), {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/125.0.0.0 Safari/537.36',
        Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
      },
      redirect: 'follow',
    });

    if (!resp.ok) {
      res.writeHead(resp.status);
      res.end('Upstream image error');
      return;
    }

    const contentType = resp.headers.get('content-type') || 'application/octet-stream';
    if (!contentType.startsWith('image/') && !contentType.startsWith('video/')) {
      res.writeHead(415);
      res.end('Not an image');
      return;
    }

    const buf = Buffer.from(await resp.arrayBuffer());
    res.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': 'public, max-age=86400',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(buf);
  } catch (err) {
    res.writeHead(502);
    res.end(`Image proxy failed: ${err.message}`);
  }
}

async function serveStatic(req, res, url) {
  let reqPath = decodeURIComponent(url.pathname);
  if (reqPath === '/') reqPath = '/index.html';

  const safePath = path.normalize(reqPath).replace(/^(\.\.[/\\])+/, '');
  let filePath = path.join(PUBLIC_DIR, safePath);

  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  try {
    const stat = await fs.stat(filePath);
    if (stat.isDirectory()) {
      filePath = path.join(filePath, 'index.html');
    }
    const content = await fs.readFile(filePath);
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control':
        ext === '.html' || ext === '.js' || ext === '.css' ? 'no-cache' : 'public, max-age=300',
    });
    res.end(content);
  } catch {
    res.writeHead(404);
    res.end('Not Found');
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

  if (url.pathname === '/api/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, mode: 'local-node' }));
    return;
  }

  if (url.pathname === '/api/webptt') {
    return handleWebPttProxy(req, res, url);
  }

  if (url.pathname === '/api/img') {
    return handleImageProxy(req, res, url);
  }

  return serveStatic(req, res, url);
});

const wss = new WebSocketServer({ noServer: true });

server.on('upgrade', (request, socket, head) => {
  const url = new URL(request.url || '/', `http://${request.headers.host || 'localhost'}`);
  if (url.pathname !== '/ws') {
    socket.destroy();
    return;
  }

  wss.handleUpgrade(request, socket, head, (clientWs) => {
    const upstreamWs = new WebSocket(PTT_WS_URL, {
      headers: {
        Origin: PTT_ORIGIN,
        'User-Agent':
          request.headers['user-agent'] ||
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
      },
    });

    const pendingToUpstream = [];

    upstreamWs.on('open', () => {
      while (pendingToUpstream.length > 0) {
        const msg = pendingToUpstream.shift();
        if (upstreamWs.readyState === WebSocket.OPEN) {
          upstreamWs.send(msg);
        }
      }
    });

    clientWs.on('message', (data, isBinary) => {
      const payload = isBinary ? data : Buffer.from(data);
      if (upstreamWs.readyState === WebSocket.OPEN) {
        upstreamWs.send(payload);
      } else if (upstreamWs.readyState === WebSocket.CONNECTING) {
        pendingToUpstream.push(payload);
      }
    });

    upstreamWs.on('message', (data, isBinary) => {
      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.send(data, { binary: isBinary });
      }
    });

    const closeBoth = () => {
      if (clientWs.readyState === WebSocket.OPEN || clientWs.readyState === WebSocket.CONNECTING) {
        clientWs.close();
      }
      if (upstreamWs.readyState === WebSocket.OPEN || upstreamWs.readyState === WebSocket.CONNECTING) {
        upstreamWs.close();
      }
    };

    clientWs.on('close', closeBoth);
    upstreamWs.on('close', closeBoth);
    clientWs.on('error', closeBoth);
    upstreamWs.on('error', (err) => {
      console.error('[PTT Upstream Error]', err.message);
      closeBoth();
    });
  });
});

function getLanIps() {
  const ips = [];
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) {
        ips.push(net.address);
      }
    }
  }
  return ips;
}

server.listen(PORT, HOST, () => {
  console.log(`\n🚀 MyPTT 網頁版已啟動！`);
  console.log(`   本機開啟：http://localhost:${PORT}`);
  for (const ip of getLanIps()) {
    console.log(`   手機同 Wi-Fi 開啟：http://${ip}:${PORT}`);
  }
  console.log(`   WebSocket 代理：/ws -> ${PTT_WS_URL}\n`);
});
