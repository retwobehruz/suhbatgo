const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const iceServers = [{ urls: 'stun:stun.l.google.com:19302' }];
if (process.env.TURN_URL) {
  iceServers.push({
    urls: process.env.TURN_URL,
    username: process.env.TURN_USER,
    credential: process.env.TURN_PASS
  });
}

const server = http.createServer((req, res) => {
  if (req.url === '/config') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ iceServers }));
  }
  fs.readFile(path.join(__dirname, 'public', 'index.html'), (err, data) => {
    if (err) { res.writeHead(500); return res.end('Xato'); }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(data);
  });
});

const wss = new WebSocketServer({ server, maxPayload: 64 * 1024 });
let queue = [];
const reports = new Map(); // ip -> shikoyatchilar
const banned = new Map();  // ip -> ban tugash vaqti

const send = (ws, msg) => {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg));
};

function leave(ws) {
  queue = queue.filter((c) => c !== ws);
  const p = ws.partner;
  if (p) {
    ws.partner = null;
    p.partner = null;
    send(p, { type: 'left' });
  }
}

function find(ws) {
  leave(ws);
  const i = queue.findIndex((c) => !ws.blocked.has(c.ip) && !c.blocked.has(ws.ip));
  if (i === -1) {
    queue.push(ws);
    return send(ws, { type: 'waiting' });
  }
  const p = queue.splice(i, 1)[0];
  ws.partner = p;
  p.partner = ws;
  send(ws, { type: 'matched', initiator: true });
  send(p, { type: 'matched', initiator: false });
}

function report(ws) {
  const p = ws.partner;
  if (!p) return;
  ws.blocked.add(p.ip);
  const set = reports.get(p.ip) || new Set();
  set.add(ws.ip);
  reports.set(p.ip, set);
  console.log(new Date().toISOString(), 'SHIKOYAT', p.ip, 'jami', set.size);
  if (set.size >= 3) {
    banned.set(p.ip, Date.now() + 24 * 60 * 60 * 1000);
    reports.delete(p.ip);
    send(p, { type: 'banned' });
    p.close();
  }
  find(ws);
}

wss.on('connection', (ws, req) => {
  ws.ip = req.headers['cf-connecting-ip'] ||
    (req.headers['x-forwarded-for'] || '').split(',')[0].trim() ||
    req.socket.remoteAddress;
  if ((banned.get(ws.ip) || 0) > Date.now()) {
    send(ws, { type: 'banned' });
    return ws.close();
  }
  ws.blocked = new Set();
  ws.alive = true;
  ws.on('pong', () => { ws.alive = true; });
  ws.on('error', () => {});
  ws.on('message', (raw) => {
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    if (!m) return;
    if (m.type === 'find') find(ws);
    else if (m.type === 'stop') leave(ws);
    else if (m.type === 'report') report(ws);
    else if (m.type === 'signal') send(ws.partner, { type: 'signal', data: m.data });
    else if (m.type === 'chat') send(ws.partner, { type: 'chat', text: String(m.text).slice(0, 500) });
  });
  ws.on('close', () => leave(ws));
});

setInterval(() => {
  wss.clients.forEach((ws) => {
    if (!ws.alive) return ws.terminate();
    ws.alive = false;
    ws.ping();
  });
}, 30000);

server.listen(PORT, () => console.log('Server ishga tushdi: ' + PORT));
