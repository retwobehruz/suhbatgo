const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const env = process.env;
const PORT = env.PORT || 3000;
const BASE = (env.PUBLIC_URL || env.RENDER_EXTERNAL_URL || 'http://localhost:' + PORT).replace(/\/$/, '');
const OWNER = (env.OWNER_EMAIL || '').trim().toLowerCase();
const SECRET = env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const DB_URL = env.UPSTASH_REDIS_REST_URL;
const DB_TOKEN = env.UPSTASH_REDIS_REST_TOKEN;

const iceServers = [{ urls: 'stun:stun.l.google.com:19302' }];
if (env.TURN_URL) iceServers.push({ urls: env.TURN_URL, username: env.TURN_USER, credential: env.TURN_PASS });

// ---------- Ma'lumotlar ombori ----------
let db = { users: {}, admins: [], bans: {}, reports: [] };

async function redis(command) {
  const r = await fetch(DB_URL, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + DB_TOKEN },
    body: JSON.stringify(command)
  });
  if (!r.ok) throw new Error('Baza xatosi ' + r.status);
  return (await r.json()).result;
}
let saving = Promise.resolve();
function save() {
  if (!DB_URL) return;
  saving = saving.then(() => redis(['SET', 'suhbatgo', JSON.stringify(db)])).catch((e) => console.error(e.message));
}

// ---------- Dalillar (7 kundan keyin o'chadi) ----------
const CLIP_TTL = 7 * 24 * 3600;
const memClips = new Map();
async function putClip(key, value) {
  if (DB_URL) return redis(['SET', key, value, 'EX', CLIP_TTL]);
  memClips.set(key, value);
}
const getClip = async (key) => (DB_URL ? redis(['GET', key]) : memClips.get(key));
async function dropClips(id) {
  for (const n of [0, 1]) {
    if (DB_URL) await redis(['DEL', 'clip:' + id + ':' + n]);
    else memClips.delete('clip:' + id + ':' + n);
  }
}
// Behayolik va voyaga yetmaganlar holatida video hech qachon saqlanmaydi
const REASONS = {
  insult: { text: "Haqorat yoki so'kish", clip: true },
  threat: { text: 'Tahdid', clip: true },
  money: { text: "Pul so'rash yoki firibgarlik", clip: true },
  nudity: { text: 'Behayolik', clip: false },
  minor: { text: "18 yoshga to'lmagan", clip: false }
};

// ---------- Sessiya ----------
const hmac = (s) => crypto.createHmac('sha256', SECRET).update(s).digest('base64url');
function makeToken(id) {
  const body = Buffer.from(JSON.stringify({ id, exp: Date.now() + 180 * 864e5 })).toString('base64url');
  return body + '.' + hmac(body);
}
function readToken(token) {
  const [body, sig] = String(token || '').split('.');
  if (!body || !sig) return null;
  const a = Buffer.from(sig), b = Buffer.from(hmac(body));
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  const d = JSON.parse(Buffer.from(body, 'base64url'));
  return d.exp > Date.now() && db.users[d.id] ? d.id : null;
}

const roleOf = (id) => {
  const email = db.users[id] && db.users[id].email;
  if (email && email === OWNER) return 'owner';
  return db.admins.includes(email) ? 'admin' : 'user';
};
// -1 = butunlay
const banOf = (id) => {
  const until = db.bans[id];
  return until === -1 || until > Date.now() ? until : 0;
};

// ---------- Google bilan kirish ----------
const states = new Map(); // state -> {challenge, exp}
const codes = new Map();  // bir martalik kod -> {id, challenge, exp}
const nonces = new Map(); // ilova ichida kirish uchun
setInterval(() => {
  for (const m of [states, codes, nonces]) for (const [k, v] of m) if (v.exp < Date.now()) m.delete(k);
}, 60000).unref();

const sendJson = (res, code, data) => {
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
};
const sendText = (res, code, text) => {
  res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end(text);
};
const redirect = (res, to) => { res.writeHead(302, { Location: to }); res.end(); };

async function readBody(req, max = 8192) {
  let s = '';
  for await (const chunk of req) {
    s += chunk;
    if (s.length > max) throw new Error('Juda katta');
  }
  return JSON.parse(s);
}

async function handle(req, res) {
  const url = new URL(req.url, BASE);

  if (url.pathname === '/config') return sendJson(res, 200, { iceServers, clientId: env.GOOGLE_CLIENT_ID });

  if (url.pathname === '/api/nonce') {
    const nonce = crypto.randomBytes(24).toString('base64url');
    nonces.set(nonce, { exp: Date.now() + 600000 });
    return sendJson(res, 200, { nonce });
  }

  if (url.pathname === '/api/google' && req.method === 'POST') {
    const { idToken } = await readBody(req);
    // Google tokenning imzosi va muddatini o'zi tekshiradi
    const r = await fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(String(idToken)));
    const u = await r.json();
    const ok = r.ok && u.aud === env.GOOGLE_CLIENT_ID && String(u.email_verified) === 'true' &&
      /^(https:\/\/)?accounts\.google\.com$/.test(u.iss) && nonces.delete(u.nonce);
    if (!ok) return sendJson(res, 400, { error: 'Hisob tasdiqlanmadi' });
    db.users[u.sub] = { email: u.email.toLowerCase(), name: u.name || u.email };
    save();
    return sendJson(res, 200, { token: makeToken(u.sub) });
  }

  if (url.pathname === '/auth/google') {
    if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) return sendText(res, 500, 'Google kirish sozlanmagan');
    const challenge = url.searchParams.get('c') || '';
    if (!/^[a-f0-9]{64}$/.test(challenge)) return sendText(res, 400, 'Xato');
    const state = crypto.randomBytes(24).toString('base64url');
    states.set(state, { challenge, exp: Date.now() + 600000 });
    return redirect(res, 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
      client_id: env.GOOGLE_CLIENT_ID,
      redirect_uri: BASE + '/auth/callback',
      response_type: 'code',
      scope: 'openid email profile',
      prompt: 'select_account',
      state
    }));
  }

  if (url.pathname === '/auth/callback') {
    const st = states.get(url.searchParams.get('state'));
    states.delete(url.searchParams.get('state'));
    if (!st || st.exp < Date.now()) return sendText(res, 400, "Vaqt tugadi. Ilovadan qayta urinib ko'ring.");
    const r = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      body: new URLSearchParams({
        code: url.searchParams.get('code') || '',
        client_id: env.GOOGLE_CLIENT_ID,
        client_secret: env.GOOGLE_CLIENT_SECRET,
        redirect_uri: BASE + '/auth/callback',
        grant_type: 'authorization_code'
      })
    });
    const t = await r.json();
    if (!t.id_token) return sendText(res, 400, 'Google kirish amalga oshmadi');
    // Token to'g'ridan-to'g'ri Google serveridan HTTPS orqali olindi
    const u = JSON.parse(Buffer.from(t.id_token.split('.')[1], 'base64url'));
    if (u.aud !== env.GOOGLE_CLIENT_ID || !u.email_verified) return sendText(res, 400, 'Hisob tasdiqlanmagan');
    db.users[u.sub] = { email: u.email.toLowerCase(), name: u.name || u.email };
    save();
    const code = crypto.randomBytes(24).toString('base64url');
    codes.set(code, { id: u.sub, challenge: st.challenge, exp: Date.now() + 120000 });
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end('<meta name="viewport" content="width=device-width"><body style="font-family:sans-serif;text-align:center;padding:40px">' +
      '<h2>Kirdingiz</h2><p><a style="font-size:22px" href="suhbatgo://auth?code=' + code + '">Ilovaga qaytish</a></p>' +
      '<script>location.href="suhbatgo://auth?code=' + code + '"</script>');
  }

  if (url.pathname === '/api/exchange' && req.method === 'POST') {
    const { code, verifier } = await readBody(req);
    const c = codes.get(code);
    const hash = crypto.createHash('sha256').update(String(verifier)).digest('hex');
    if (!c || c.exp < Date.now() || c.challenge !== hash) return sendJson(res, 400, { error: 'Xato kod' });
    codes.delete(code);
    return sendJson(res, 200, { token: makeToken(c.id) });
  }

  if (url.pathname === '/api/clip') {
    const me = readToken((req.headers.authorization || '').replace('Bearer ', ''));
    const r = db.reports.find((x) => x.id === url.searchParams.get('id'));
    const n = Number(url.searchParams.get('n'));
    if (!me || !r || !(n === 0 || n === 1)) return sendJson(res, 403, { error: "Ruxsat yo'q" });
    const key = 'clip:' + r.id + ':' + n;
    if (req.method === 'POST') {
      if (r.from !== me || !r.clip || r.parts.includes(n) || Date.now() - r.at > 120000) return sendJson(res, 403, { error: "Ruxsat yo'q" });
      const { data } = await readBody(req, 1500000);
      if (!/^[A-Za-z0-9+/=]+$/.test(data || '')) return sendJson(res, 400, { error: 'Xato' });
      r.parts.push(n);
      await putClip(key, data);
      save();
      return sendJson(res, 200, { ok: true });
    }
    if (roleOf(me) === 'user' || banOf(me)) return sendJson(res, 403, { error: "Ruxsat yo'q" });
    const data = await getClip(key);
    if (!data) return sendJson(res, 404, { error: "Yozuv o'chgan" });
    console.log('YOZUV KORILDI', db.users[me].email, r.id);
    return sendJson(res, 200, { data });
  }

  if (url.pathname === '/api/admin') {
    const me = readToken((req.headers.authorization || '').replace('Bearer ', ''));
    if (!me || roleOf(me) === 'user' || banOf(me)) return sendJson(res, 403, { error: "Ruxsat yo'q" });
    const owner = roleOf(me) === 'owner';
    if (req.method === 'POST') {
      const b = await readBody(req);
      if (b.action === 'ban') {
        const hours = Number(b.hours);
        const target = roleOf(b.userId);
        if (!db.users[b.userId] || !(hours === -1 || hours > 0)) return sendJson(res, 400, { error: 'Xato' });
        if (target === 'owner' || (target === 'admin' && !owner)) return sendJson(res, 403, { error: "Bu odamni bloklab bo'lmaydi" });
        db.bans[b.userId] = hours === -1 ? -1 : Date.now() + hours * 3600000;
        // dalil shikoyat (apellyatsiya) uchun muddati tugaguncha saqlanadi
        db.reports.forEach((r) => { if (r.to === b.userId) r.done = true; });
        kick(b.userId, { type: 'banned', until: db.bans[b.userId] });
        console.log('BLOK', db.users[me].email, '->', db.users[b.userId].email, hours);
      } else if (b.action === 'unban') {
        delete db.bans[b.userId];
      } else if (b.action === 'dismiss') {
        await dropClips(String(b.reportId));
        db.reports = db.reports.filter((r) => r.id !== b.reportId);
      } else if (b.action === 'addAdmin' && owner) {
        const email = String(b.email || '').trim().toLowerCase();
        if (email.includes('@') && !db.admins.includes(email)) db.admins.push(email);
      } else if (b.action === 'delAdmin' && owner) {
        db.admins = db.admins.filter((e) => e !== b.email);
      } else return sendJson(res, 403, { error: "Ruxsat yo'q" });
      save();
    }
    const who = (id) => ({ id, ...(db.users[id] || { name: '?', email: '?' }) });
    return sendJson(res, 200, {
      owner,
      admins: db.admins,
      reports: db.reports.map((r) => ({ id: r.id, at: r.at, reason: r.reason, chat: r.chat, done: !!r.done, parts: Date.now() - r.at < CLIP_TTL * 1000 ? r.parts || [] : [], from: who(r.from), to: who(r.to) })),
      bans: Object.keys(db.bans).filter(banOf).map((id) => ({ ...who(id), until: db.bans[id] }))
    });
  }

  if (url.pathname === '/api/delete' && req.method === 'POST') {
    const me = readToken((req.headers.authorization || '').replace('Bearer ', ''));
    if (!me) return sendJson(res, 403, { error: "Ruxsat yo'q" });
    kick(me, { type: 'logout' });
    delete db.users[me];
    save();
    return sendJson(res, 200, { ok: true });
  }

  const pages = { '/privacy': 'privacy.html', '/terms': 'terms.html' };
  fs.readFile(path.join(__dirname, 'public', pages[url.pathname] || 'index.html'), 'utf8', (err, data) => {
    if (err) return sendText(res, 500, 'Xato');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
    res.end(data.replaceAll('{{EMAIL}}', OWNER));
  });
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((e) => {
    console.error(e.message);
    if (!res.headersSent) sendText(res, 500, 'Xato');
  });
});

// ---------- Suhbat ----------
const wss = new WebSocketServer({ server, maxPayload: 64 * 1024 });
let queue = [];
const online = new Map();  // id -> ws
const blocked = new Map(); // id -> Set (shikoyatdan keyin qayta uchrashtirmaslik)

const send = (ws, msg) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg)); };

function leave(ws) {
  queue = queue.filter((c) => c !== ws);
  const p = ws.partner;
  if (p) {
    ws.partner = null;
    p.partner = null;
    send(p, { type: 'left' });
  }
}
function kick(id, msg) {
  const ws = online.get(id);
  if (!ws) return;
  send(ws, msg);
  leave(ws);
  online.delete(id);
  ws.userId = null;
  ws.close();
}
const isBlocked = (a, b) => blocked.has(a) && blocked.get(a).has(b);

function find(ws) {
  leave(ws);
  const i = queue.findIndex((c) => !isBlocked(ws.userId, c.userId) && !isBlocked(c.userId, ws.userId));
  if (i === -1) {
    queue.push(ws);
    return send(ws, { type: 'waiting' });
  }
  const p = queue.splice(i, 1)[0];
  ws.partner = p;
  p.partner = ws;
  ws.chat = [];
  p.chat = ws.chat;
  const matchId = crypto.randomUUID();
  for (const [a, b] of [[ws, p], [p, ws]]) a.matches = [...(a.matches || []), { matchId, to: b.userId, chat: ws.chat }].slice(-3);
  send(ws, { type: 'matched', initiator: true, matchId });
  send(p, { type: 'matched', initiator: false, matchId });
}

function report(ws, matchId, code) {
  const match = (ws.matches || []).find((x) => x.matchId === matchId);
  const reason = Object.hasOwn(REASONS, code) && REASONS[code];
  if (!match || !reason) return;
  ws.matches = ws.matches.filter((x) => x !== match);
  if (!blocked.has(ws.userId)) blocked.set(ws.userId, new Set());
  blocked.get(ws.userId).add(match.to);
  const recent = db.reports.filter((r) => r.from === ws.userId && Date.now() - r.at < 3600000).length;
  if (recent < 10) {
    const id = crypto.randomUUID();
    db.reports.push({
      id, at: Date.now(), from: ws.userId, to: match.to, reason: reason.text, clip: reason.clip, parts: [],
      chat: match.chat.slice(-10).map((m) => (m.by === match.to ? 'U: ' : 'Shikoyatchi: ') + m.text)
    });
    db.reports = db.reports.slice(-200);
    save();
    send(ws, { type: 'reported', matchId, id, clip: reason.clip });
  }
  if (ws.partner && ws.partner.userId === match.to) find(ws);
}

wss.on('connection', (ws) => {
  ws.alive = true;
  ws.on('pong', () => { ws.alive = true; });
  ws.on('error', () => {});
  ws.on('message', (raw) => {
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    if (!m) return;
    if (m.type === 'auth') {
      let id = null;
      try { id = readToken(m.token); } catch {}
      if (!id) { send(ws, { type: 'logout' }); return ws.close(); }
      if (banOf(id)) { send(ws, { type: 'banned', until: banOf(id) }); return ws.close(); }
      if (online.get(id) !== ws) kick(id, { type: 'replaced' });
      ws.userId = id;
      online.set(id, ws);
      return send(ws, { type: 'ready', role: roleOf(id), name: db.users[id].name, token: makeToken(id), online: online.size });
    }
    if (!ws.userId) return;
    if (m.type === 'find') find(ws);
    else if (m.type === 'stop') leave(ws);
    else if (m.type === 'report') report(ws, m.matchId, m.reason);
    else if (m.type === 'signal') send(ws.partner, { type: 'signal', data: m.data });
    else if (m.type === 'chat' && ws.partner) {
      const text = String(m.text).slice(0, 500);
      ws.chat.push({ by: ws.userId, text });
      if (ws.chat.length > 10) ws.chat.shift();
      send(ws.partner, { type: 'chat', text });
    }
  });
  ws.on('close', () => {
    leave(ws);
    if (online.get(ws.userId) === ws) online.delete(ws.userId);
  });
});

// onlayn odamlar soni o'zgarsa, hammaga yuboriladi
let lastOnline = 0;
setInterval(() => {
  if (online.size === lastOnline) return;
  lastOnline = online.size;
  online.forEach((ws) => send(ws, { type: 'online', n: lastOnline }));
}, 3000).unref();

setInterval(() => {
  wss.clients.forEach((ws) => {
    if (!ws.alive) return ws.terminate();
    ws.alive = false;
    ws.ping();
  });
}, 30000).unref();

(async () => {
  if (DB_URL) {
    const saved = await redis(['GET', 'suhbatgo']);
    if (saved) db = JSON.parse(saved);
  } else console.warn('DIQQAT: baza ulanmagan, server qayta ishga tushsa hammasi o\'chadi');
  server.listen(PORT, () => console.log('Server ishga tushdi: ' + PORT));
})();
