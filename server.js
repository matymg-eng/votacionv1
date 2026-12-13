'use strict';
/*
 * Congreso FEC - Plataforma de votación
 * Servidor Node.js sin dependencias externas.
 *
 * Variables de entorno (opcionales):
 *   PORT      Puerto donde escucha el servidor (por defecto 3000).
 *   DATA_DIR  Carpeta donde se guarda data.json (por defecto ./data).
 *             En Railway debe apuntar al volumen, por ejemplo /data.
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = Number(process.env.PORT) || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const DATA_FILE = path.join(DATA_DIR, 'data.json');
const PUBLIC_DIR = path.join(__dirname, 'public');
const SESSION_DAYS = 30;
const ROLES = ['admin', 'creador', 'votante'];
const MAX_USERS = 2000;
const MAX_BULK = 500;

/* ------------------------------------------------------------------ */
/* Almacenamiento                                                      */
/* ------------------------------------------------------------------ */

let db = { users: [], questions: [], sessions: {} };

function loadDb() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (fs.existsSync(DATA_FILE)) {
    const raw = fs.readFileSync(DATA_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    db = {
      users: parsed.users || [],
      questions: parsed.questions || [],
      sessions: parsed.sessions || {},
    };
  }
  pruneSessions();
}

let saveTimer = null;
function save() {
  if (saveTimer) return;
  saveTimer = setTimeout(flushSave, 150);
}
function flushSave() {
  clearTimeout(saveTimer);
  saveTimer = null;
  const tmp = DATA_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db));
  fs.renameSync(tmp, DATA_FILE);
}

function pruneSessions() {
  const now = Date.now();
  for (const [k, s] of Object.entries(db.sessions)) {
    if (s.exp < now || !db.users.some((u) => u.id === s.userId)) delete db.sessions[k];
  }
}

/* ------------------------------------------------------------------ */
/* Utilidades                                                          */
/* ------------------------------------------------------------------ */

const PASS_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
function generatePassword(len = 8) {
  const bytes = crypto.randomBytes(len);
  let out = '';
  for (let i = 0; i < len; i++) out += PASS_ALPHABET[bytes[i] % PASS_ALPHABET.length];
  return out;
}

// scrypt asíncrono: no bloquea el servidor mientras calcula
function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, 64, (err, key) => {
      if (err) reject(err);
      else resolve({ salt, hash: key.toString('hex') });
    });
  });
}
async function checkPassword(user, password) {
  const { hash } = await hashPassword(password, user.salt);
  const a = Buffer.from(hash, 'hex');
  const b = Buffer.from(user.hash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function sha256(s) {
  return crypto.createHash('sha256').update(s).digest('hex');
}

function cleanUsername(u) {
  return String(u || '').trim().toLowerCase();
}
function validUsername(u) {
  return /^[a-z0-9._-]{3,40}$/.test(u);
}
function cleanText(s, max) {
  return String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, max);
}

function publicUser(u) {
  return { id: u.id, username: u.username, name: u.name, role: u.role, createdAt: u.createdAt };
}

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function parseCookies(req) {
  const out = {};
  const header = req.headers.cookie;
  if (!header) return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function isSecure(req) {
  return req.headers['x-forwarded-proto'] === 'https' || req.socket.encrypted;
}

function setSessionCookie(req, res, token, maxAgeSec) {
  const parts = [
    `sid=${token}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSec}`,
  ];
  if (isSecure(req)) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 200 * 1024) {
        reject(new HttpError(413, 'Solicitud demasiado grande'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new HttpError(400, 'Formato inválido'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

/* ------------------------------------------------------------------ */
/* Sesiones y protección de inicio de sesión                          */
/* ------------------------------------------------------------------ */

function createSession(userId) {
  // Una sesión activa por usuario: al entrar desde otro dispositivo se cierra la anterior.
  for (const [k, s] of Object.entries(db.sessions)) {
    if (s.userId === userId) {
      delete db.sessions[k];
      kickSession(k);
    }
  }
  const token = crypto.randomBytes(32).toString('hex');
  db.sessions[sha256(token)] = { userId, exp: Date.now() + SESSION_DAYS * 86400000 };
  save();
  return token;
}

function getSession(req) {
  const token = parseCookies(req).sid;
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return null;
  const key = sha256(token);
  const s = db.sessions[key];
  if (!s || s.exp < Date.now()) return null;
  const user = db.users.find((u) => u.id === s.userId);
  if (!user) return null;
  return { key, user };
}

const loginFailures = new Map(); // username -> { count, first, lockedUntil }
function checkLoginAllowed(username) {
  const f = loginFailures.get(username);
  if (f && f.lockedUntil > Date.now()) {
    const min = Math.ceil((f.lockedUntil - Date.now()) / 60000);
    throw new HttpError(429, `Demasiados intentos fallidos. Intenta de nuevo en ${min} min.`);
  }
}
function registerLoginFailure(username) {
  const now = Date.now();
  let f = loginFailures.get(username);
  if (!f || now - f.first > 10 * 60000) f = { count: 0, first: now, lockedUntil: 0 };
  f.count++;
  if (f.count >= 8) f.lockedUntil = now + 5 * 60000;
  loginFailures.set(username, f);
}

/* ------------------------------------------------------------------ */
/* Tiempo real (Server-Sent Events)                                    */
/* ------------------------------------------------------------------ */

const clients = new Set(); // { res, userId, role, sessionKey }
const pending = new Set(); // clientes que deben refrescar
let flushTimer = null;

function onlineUserIds() {
  const ids = new Set();
  for (const c of clients) ids.add(c.userId);
  return ids;
}

// scope: 'all' | 'staff' (admin + creadores)
function notify(scope = 'all') {
  for (const c of clients) {
    if (scope === 'all' || c.role !== 'votante') pending.add(c);
  }
  if (!flushTimer) flushTimer = setTimeout(flushNotify, 400);
}
function flushNotify() {
  flushTimer = null;
  for (const c of pending) {
    try {
      c.res.write('event: update\ndata: {}\n\n');
    } catch {
      /* ignorar */
    }
  }
  pending.clear();
}

function kickSession(sessionKey) {
  for (const c of clients) {
    if (c.sessionKey === sessionKey) {
      try {
        c.res.write('event: logout\ndata: {}\n\n');
        c.res.end();
      } catch {
        /* ignorar */
      }
      clients.delete(c);
    }
  }
}

setInterval(() => {
  for (const c of clients) {
    try {
      c.res.write(': ping\n\n');
    } catch {
      /* ignorar */
    }
  }
}, 25000);

/* ------------------------------------------------------------------ */
/* Lógica de preguntas                                                 */
/* ------------------------------------------------------------------ */

function canManageQuestion(user, q) {
  return user.role === 'admin' || q.creatorId === user.id;
}

function countVotes(q) {
  const counts = q.options.map(() => 0);
  for (const opt of Object.values(q.votes)) {
    if (counts[opt] !== undefined) counts[opt]++;
  }
  return counts;
}

function userName(id) {
  const u = db.users.find((x) => x.id === id);
  return u ? u.name || u.username : '(usuario eliminado)';
}

function questionForStaff(q, voterList, online) {
  const counts = countVotes(q);
  const votersByOption = q.options.map(() => []);
  for (const [uid, opt] of Object.entries(q.votes)) {
    if (votersByOption[opt]) votersByOption[opt].push({ id: uid, name: userName(uid), at: q.voteTimes?.[uid] || 0 });
  }
  votersByOption.forEach((arr) => arr.sort((a, b) => a.name.localeCompare(b.name, 'es')));
  const notVoted = voterList
    .filter((u) => q.votes[u.id] === undefined)
    .map((u) => ({ id: u.id, name: u.name || u.username, online: online.has(u.id) }));
  return {
    id: q.id,
    text: q.text,
    options: q.options,
    status: q.status,
    showResults: q.showResults,
    createdAt: q.createdAt,
    creatorId: q.creatorId,
    creatorName: userName(q.creatorId),
    counts,
    total: Object.keys(q.votes).length,
    votersByOption,
    notVoted,
  };
}

function questionForVoter(q, user) {
  const out = {
    id: q.id,
    text: q.text,
    options: q.options,
    status: q.status,
    showResults: q.showResults,
    creatorName: userName(q.creatorId),
    myVote: q.votes[user.id] === undefined ? null : q.votes[user.id],
  };
  if (q.showResults) {
    out.counts = countVotes(q);
    out.total = Object.keys(q.votes).length;
  }
  return out;
}

function buildState(user) {
  const online = onlineUserIds();
  const voters = db.users.filter((u) => u.role === 'votante');
  const state = {
    me: publicUser(user),
    serverTime: Date.now(),
    voterCount: voters.length,
    onlineVoters: voters.filter((u) => online.has(u.id)).length,
  };
  if (user.role === 'votante') {
    state.questions = db.questions
      .filter((q) => q.status === 'abierta' || q.showResults)
      .map((q) => questionForVoter(q, user));
  } else {
    state.questions = db.questions
      .filter((q) => user.role === 'admin' || q.creatorId === user.id)
      .map((q) => questionForStaff(q, voters, online));
  }
  if (user.role === 'admin') {
    state.onlineTotal = online.size;
  }
  return state;
}

/* ------------------------------------------------------------------ */
/* Rutas de la API                                                     */
/* ------------------------------------------------------------------ */

function requireUser(req) {
  const s = getSession(req);
  if (!s) throw new HttpError(401, 'Sesión no válida. Vuelve a iniciar sesión.');
  return s;
}
function requireRole(user, ...roles) {
  if (!roles.includes(user.role)) throw new HttpError(403, 'No tienes permiso para esta acción.');
}

function findQuestion(id) {
  const q = db.questions.find((x) => x.id === id);
  if (!q) throw new HttpError(404, 'La pregunta no existe.');
  return q;
}
function findUser(id) {
  const u = db.users.find((x) => x.id === id);
  if (!u) throw new HttpError(404, 'El usuario no existe.');
  return u;
}

async function createUserRecord({ username, name, role, password }) {
  username = cleanUsername(username);
  if (!validUsername(username))
    throw new HttpError(400, `Usuario "${username}" no válido: usa 3 a 40 letras, números, punto, guion o guion bajo.`);
  if (db.users.some((u) => u.username === username))
    throw new HttpError(409, `El usuario "${username}" ya existe.`);
  if (!ROLES.includes(role)) throw new HttpError(400, 'Rol no válido.');
  if (db.users.length >= MAX_USERS) throw new HttpError(400, 'Se alcanzó el máximo de usuarios.');
  const pass = password ? String(password) : generatePassword();
  if (pass.length < 6) throw new HttpError(400, 'La contraseña debe tener al menos 6 caracteres.');
  const user = {
    id: crypto.randomUUID(),
    username,
    name: cleanText(name, 80) || username,
    role,
    ...(await hashPassword(pass)),
    createdAt: Date.now(),
  };
  db.users.push(user);
  return { user, password: pass };
}

const routes = [];
function route(method, pattern, handler) {
  const keys = [];
  const re = new RegExp(
    '^' + pattern.replace(/:(\w+)/g, (_, k) => (keys.push(k), '([^/]+)')) + '$'
  );
  routes.push({ method, re, keys, handler });
}

route('GET', '/api/setup-status', async () => ({ needsSetup: db.users.length === 0 }));

route('POST', '/api/setup', async (req, res, body) => {
  if (db.users.length > 0) throw new HttpError(400, 'La plataforma ya está configurada.');
  const password = String(body.password || '');
  if (password.length < 8) throw new HttpError(400, 'La contraseña del administrador debe tener al menos 8 caracteres.');
  const { user } = await createUserRecord({ username: body.username, name: body.name, role: 'admin', password });
  const token = createSession(user.id);
  setSessionCookie(req, res, token, SESSION_DAYS * 86400);
  save();
  return { me: publicUser(user) };
});

route('POST', '/api/login', async (req, res, body) => {
  const username = cleanUsername(body.username);
  const password = String(body.password || '');
  checkLoginAllowed(username);
  const user = db.users.find((u) => u.username === username);
  if (!user || !(await checkPassword(user, password))) {
    registerLoginFailure(username);
    throw new HttpError(401, 'Usuario o contraseña incorrectos.');
  }
  loginFailures.delete(username);
  const token = createSession(user.id);
  setSessionCookie(req, res, token, SESSION_DAYS * 86400);
  notify('staff');
  return { me: publicUser(user) };
});

route('POST', '/api/logout', async (req, res) => {
  const s = getSession(req);
  if (s) {
    delete db.sessions[s.key];
    kickSession(s.key);
    save();
    notify('staff');
  }
  setSessionCookie(req, res, '', 0);
  return { ok: true };
});

route('GET', '/api/state', async (req) => {
  const { user } = requireUser(req);
  return buildState(user);
});

route('POST', '/api/me/password', async (req, res, body) => {
  const { user } = requireUser(req);
  if (!(await checkPassword(user, String(body.current || ''))))
    throw new HttpError(400, 'La contraseña actual no es correcta.');
  const next = String(body.next || '');
  if (next.length < 6) throw new HttpError(400, 'La nueva contraseña debe tener al menos 6 caracteres.');
  Object.assign(user, await hashPassword(next));
  save();
  return { ok: true };
});

/* --- Preguntas --- */

route('POST', '/api/questions', async (req, res, body) => {
  const { user } = requireUser(req);
  requireRole(user, 'admin', 'creador');
  const text = cleanText(body.text, 300);
  if (!text) throw new HttpError(400, 'Escribe la pregunta.');
  const options = (Array.isArray(body.options) ? body.options : [])
    .map((o) => cleanText(o, 120))
    .filter(Boolean);
  if (options.length < 2 || options.length > 4)
    throw new HttpError(400, 'La pregunta debe tener entre 2 y 4 alternativas.');
  if (new Set(options.map((o) => o.toLowerCase())).size !== options.length)
    throw new HttpError(400, 'Las alternativas no pueden repetirse.');
  const q = {
    id: crypto.randomUUID(),
    creatorId: user.id,
    text,
    options,
    status: body.openNow ? 'abierta' : 'borrador',
    showResults: false,
    createdAt: Date.now(),
    votes: {},
    voteTimes: {},
  };
  db.questions.unshift(q);
  save();
  notify(q.status === 'abierta' ? 'all' : 'staff');
  return { id: q.id };
});

route('POST', '/api/questions/:id/action', async (req, res, body, params) => {
  const { user } = requireUser(req);
  const q = findQuestion(params.id);
  if (!canManageQuestion(user, q)) throw new HttpError(403, 'Solo quien creó la pregunta puede administrarla.');
  switch (body.action) {
    case 'open':
      q.status = 'abierta';
      break;
    case 'close':
      q.status = 'cerrada';
      break;
    case 'show':
      q.showResults = true;
      break;
    case 'hide':
      q.showResults = false;
      break;
    case 'reset':
      q.votes = {};
      q.voteTimes = {};
      q.showResults = false;
      q.status = 'borrador';
      break;
    default:
      throw new HttpError(400, 'Acción no válida.');
  }
  save();
  notify('all');
  return { ok: true };
});

route('DELETE', '/api/questions/:id', async (req, res, body, params) => {
  const { user } = requireUser(req);
  const q = findQuestion(params.id);
  if (!canManageQuestion(user, q)) throw new HttpError(403, 'Solo quien creó la pregunta puede eliminarla.');
  db.questions = db.questions.filter((x) => x !== q);
  save();
  notify('all');
  return { ok: true };
});

route('POST', '/api/questions/:id/vote', async (req, res, body, params) => {
  const { user } = requireUser(req);
  requireRole(user, 'votante');
  const q = findQuestion(params.id);
  if (q.status !== 'abierta') throw new HttpError(400, 'La votación de esta pregunta no está abierta.');
  if (q.votes[user.id] !== undefined) throw new HttpError(409, 'Ya votaste en esta pregunta.');
  const opt = Number(body.option);
  if (!Number.isInteger(opt) || opt < 0 || opt >= q.options.length)
    throw new HttpError(400, 'Alternativa no válida.');
  q.votes[user.id] = opt;
  q.voteTimes = q.voteTimes || {};
  q.voteTimes[user.id] = Date.now();
  save();
  notify(q.showResults ? 'all' : 'staff');
  return { ok: true };
});

/* --- Usuarios (solo administrador) --- */

route('GET', '/api/users', async (req) => {
  const { user } = requireUser(req);
  requireRole(user, 'admin');
  const online = onlineUserIds();
  return {
    users: db.users
      .map((u) => ({ ...publicUser(u), online: online.has(u.id) }))
      .sort((a, b) => a.username.localeCompare(b.username, 'es', { numeric: true })),
  };
});

route('POST', '/api/users', async (req, res, body) => {
  const { user } = requireUser(req);
  requireRole(user, 'admin');
  const created = await createUserRecord({
    username: body.username,
    name: body.name,
    role: body.role,
    password: body.password || null,
  });
  save();
  notify('staff');
  return { user: publicUser(created.user), password: created.password };
});

route('POST', '/api/users/bulk', async (req, res, body) => {
  const { user } = requireUser(req);
  requireRole(user, 'admin');
  const prefix = cleanUsername(body.prefix);
  const count = Number(body.count);
  const start = Number(body.start) || 1;
  const role = body.role;
  if (!/^[a-z0-9._-]{1,30}$/.test(prefix)) throw new HttpError(400, 'Prefijo no válido: usa letras, números, punto o guion.');
  if (!Number.isInteger(count) || count < 1 || count > MAX_BULK)
    throw new HttpError(400, `La cantidad debe estar entre 1 y ${MAX_BULK}.`);
  if (!Number.isInteger(start) || start < 0) throw new HttpError(400, 'Número inicial no válido.');
  if (!ROLES.includes(role) || role === 'admin') throw new HttpError(400, 'Rol no válido para creación masiva.');
  const width = Math.max(3, String(start + count - 1).length);
  const names = [];
  for (let i = 0; i < count; i++) names.push(prefix + String(start + i).padStart(width, '0'));
  const clash = names.filter((n) => db.users.some((u) => u.username === n));
  if (clash.length)
    throw new HttpError(409, `Ya existen ${clash.length} de esos usuarios (por ejemplo "${clash[0]}"). Cambia el prefijo o el número inicial.`);
  const created = [];
  for (const n of names) {
    const r = await createUserRecord({ username: n, name: n, role });
    created.push({ ...publicUser(r.user), password: r.password });
  }
  save();
  notify('staff');
  return { created };
});

route('PATCH', '/api/users/:id', async (req, res, body, params) => {
  const { user } = requireUser(req);
  requireRole(user, 'admin');
  const target = findUser(params.id);
  if (body.name !== undefined) target.name = cleanText(body.name, 80) || target.username;
  if (body.role !== undefined) {
    if (!ROLES.includes(body.role)) throw new HttpError(400, 'Rol no válido.');
    if (target.role === 'admin' && body.role !== 'admin' && db.users.filter((u) => u.role === 'admin').length <= 1)
      throw new HttpError(400, 'Debe quedar al menos un administrador.');
    if (target.role !== body.role) {
      target.role = body.role;
      for (const c of clients) if (c.userId === target.id) c.role = body.role;
    }
  }
  save();
  notify('all');
  return { user: publicUser(target) };
});

route('POST', '/api/users/:id/reset-password', async (req, res, body, params) => {
  const { user } = requireUser(req);
  requireRole(user, 'admin');
  const target = findUser(params.id);
  const password = body.password ? String(body.password) : generatePassword();
  if (password.length < 6) throw new HttpError(400, 'La contraseña debe tener al menos 6 caracteres.');
  Object.assign(target, await hashPassword(password));
  // Cierra sus sesiones abiertas
  for (const [k, s] of Object.entries(db.sessions)) {
    if (s.userId === target.id && target.id !== user.id) {
      delete db.sessions[k];
      kickSession(k);
    }
  }
  save();
  notify('staff');
  return { password };
});

route('DELETE', '/api/users/:id', async (req, res, body, params) => {
  const { user } = requireUser(req);
  requireRole(user, 'admin');
  const target = findUser(params.id);
  if (target.id === user.id) throw new HttpError(400, 'No puedes eliminar tu propio usuario.');
  if (target.role === 'admin' && db.users.filter((u) => u.role === 'admin').length <= 1)
    throw new HttpError(400, 'Debe quedar al menos un administrador.');
  db.users = db.users.filter((u) => u !== target);
  for (const [k, s] of Object.entries(db.sessions)) {
    if (s.userId === target.id) {
      delete db.sessions[k];
      kickSession(k);
    }
  }
  save();
  notify('all');
  return { ok: true };
});

route('GET', '/api/health', async () => ({ ok: true }));

/* ------------------------------------------------------------------ */
/* Servidor HTTP                                                       */
/* ------------------------------------------------------------------ */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
};

function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/' || !path.extname(rel)) rel = '/index.html';
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403);
    return res.end();
  }
  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('No encontrado');
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
      'Cache-Control': rel === '/index.html' ? 'no-cache' : 'public, max-age=300',
    });
    res.end(data);
  });
}

function handleEvents(req, res) {
  const s = getSession(req);
  if (!s) {
    res.writeHead(401);
    return res.end();
  }
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write('retry: 3000\n\n');
  const client = { res, userId: s.user.id, role: s.user.role, sessionKey: s.key };
  clients.add(client);
  notify('staff');
  req.on('close', () => {
    clients.delete(client);
    pending.delete(client);
    notify('staff');
  });
}

const server = http.createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'"
  );

  const url = new URL(req.url, 'http://localhost');
  const pathname = url.pathname;

  if (!pathname.startsWith('/api/')) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405);
      return res.end();
    }
    return serveStatic(req, res, pathname);
  }

  if (pathname === '/api/events' && req.method === 'GET') return handleEvents(req, res);

  try {
    const r = routes.find((x) => x.method === req.method && x.re.test(pathname));
    if (!r) throw new HttpError(404, 'Ruta no encontrada.');
    let body = {};
    if (req.method !== 'GET') {
      // Protección CSRF: las acciones solo aceptan JSON
      const ct = req.headers['content-type'] || '';
      if (!ct.startsWith('application/json')) throw new HttpError(415, 'Tipo de contenido no permitido.');
      body = await readBody(req);
      if (typeof body !== 'object' || body === null) body = {};
    }
    const m = pathname.match(r.re);
    const params = {};
    r.keys.forEach((k, i) => (params[k] = decodeURIComponent(m[i + 1])));
    const result = await r.handler(req, res, body, params);
    sendJson(res, 200, result);
  } catch (err) {
    const status = err.status || 500;
    if (status === 500) console.error(err);
    sendJson(res, status, { error: status === 500 ? 'Error interno del servidor.' : err.message });
  }
});

loadDb();
setInterval(() => {
  pruneSessions();
  save();
}, 3600000);

function shutdown() {
  try {
    flushSave();
  } catch (e) {
    console.error(e);
  }
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

server.keepAliveTimeout = 65000;
server.listen(PORT, () => {
  console.log(`Congreso FEC (plataforma de votación) lista en el puerto ${PORT}`);
  console.log(`Datos guardados en ${DATA_FILE}`);
  if (db.users.length === 0) console.log('Abre la página para crear la cuenta de administrador.');
});
