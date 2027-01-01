// 패드용 페이지를 내주고, 패드와 웹소켓으로 신호와 판서를 주고받는 서버
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const { WebSocketServer } = require('ws');
const { sanitize } = require('./protocol');

const JS = 'text/javascript; charset=utf-8';
const CSS = 'text/css; charset=utf-8';
const FILES = {
  '/': ['pad/index.html', 'text/html; charset=utf-8'],
  '/pad.js': ['pad/pad.js', JS],
  '/pad.css': ['pad/pad.css', CSS],
  '/ink.js': ['shared/ink.js', JS],
  '/lens.js': ['shared/lens.js', JS],
  '/lens.css': ['shared/lens.css', CSS],
  '/ui.css': ['shared/ui.css', CSS],
};

const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self' ws:; " +
  "media-src 'self' blob: mediastream:; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

const newToken = () => crypto.randomBytes(12).toString('base64url');

function sameToken(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

class PadServer extends EventEmitter {
  constructor({ token = newToken(), heartbeatMs = 5000, helloMs = 5000 } = {}) {
    super();
    this.token = token;
    this.heartbeatMs = heartbeatMs;
    this.helloMs = helloMs;
    this.clients = new Map();
    this.nextId = 1;
  }

  async listen(port, tries = 10) {
    for (let i = 0; ; i++) {
      try {
        await this.#tryListen(port === 0 ? 0 : port + i);
        break;
      } catch (err) {
        if (!['EADDRINUSE', 'EACCES'].includes(err.code) || i + 1 >= tries) throw err;
      }
    }
    this.port = this.http.address().port;
    this.timer = setInterval(() => this.#beat(), this.heartbeatMs);
    return this.port;
  }

  #tryListen(port) {
    return new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => this.#serve(req, res));
      server.once('error', reject);
      server.listen(port, '0.0.0.0', () => {
        server.off('error', reject);
        server.on('error', (err) => console.error('서버 오류', err));
        this.http = server;
        this.wss = new WebSocketServer({ server, path: '/ws', maxPayload: 256 * 1024 });
        this.wss.on('connection', (ws) => this.#connect(ws));
        resolve();
      });
    });
  }

  #serve(req, res) {
    const entry = FILES[(req.url || '/').split('?')[0]];
    if (!entry || req.method !== 'GET') {
      res.writeHead(entry ? 405 : 404).end();
      return;
    }
    fs.readFile(path.join(__dirname, entry[0]), (err, body) => {
      if (err) {
        console.error('파일을 읽지 못함', err);
        res.writeHead(500).end();
        return;
      }
      res.writeHead(200, {
        'Content-Type': entry[1],
        'Cache-Control': 'no-store',
        'Content-Security-Policy': CSP,
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
      }).end(body);
    });
  }

  #connect(ws) {
    let id = null;
    ws.alive = true;
    const late = setTimeout(() => ws.close(4001, 'hello'), this.helloMs);
    ws.on('pong', () => { ws.alive = true; });
    ws.on('error', () => ws.terminate());
    ws.on('message', (data, isBinary) => {
      if (isBinary) return;
      let raw;
      try { raw = JSON.parse(data); } catch { return; }
      if (id === null) {
        clearTimeout(late);
        if (raw?.t !== 'hello' || !sameToken(raw.token, this.token)) {
          ws.close(4003, 'token');
          return;
        }
        id = this.nextId++;
        this.clients.set(id, ws);
        this.emit('join', id);
        return;
      }
      const msg = sanitize(raw);
      if (msg) this.emit('message', id, msg);
    });
    ws.on('close', () => {
      clearTimeout(late);
      if (id !== null && this.clients.delete(id)) this.emit('leave', id);
    });
  }

  #beat() {
    for (const ws of this.wss.clients) {
      if (!ws.alive) { ws.terminate(); continue; }
      ws.alive = false;
      ws.ping();
    }
  }

  send(id, msg) {
    const ws = this.clients.get(id);
    if (ws?.readyState === 1) ws.send(JSON.stringify(msg));
  }

  broadcast(msg) {
    for (const id of this.clients.keys()) this.send(id, msg);
  }

  // 접속 키를 바꾸고 연결된 패드를 모두 끊는다
  renewToken() {
    this.token = newToken();
    for (const ws of this.clients.values()) ws.close(4003, 'token');
  }

  close() {
    clearInterval(this.timer);
    for (const ws of this.wss?.clients ?? []) ws.terminate();
    this.http?.close();
  }
}

module.exports = { PadServer };
