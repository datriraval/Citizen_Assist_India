// ==============================================================================
// Citizen Assist India – backend
// Express + SQLite + JWT auth + real OTP (email/SMS) + document verification
// ==============================================================================
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

try {
  const envFile = path.join(__dirname, '.env');
  if (fs.existsSync(envFile)) {
    fs.readFileSync(envFile, 'utf8').split(/\r?\n/).forEach(line => {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
      if (m && !m[1].startsWith('#') && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '').trim();
    });
  }
} catch (e) {}

const express = require('express');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const Database = require('better-sqlite3');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const multer = require('multer');

const otpLib = require('./lib/otp');
const docs = require('./lib/docverify');

const PROD = process.env.NODE_ENV === 'production';
const PORT = process.env.PORT || 3000;
const DATA_DIR = path.join(__dirname, 'data');
const UP_DIR = path.join(__dirname, 'uploads');
fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(UP_DIR, { recursive: true });

/* ---------- secrets (env → persisted file → random) ---------- */
function secret(name, envVal, legacy) {
  if (envVal) return envVal;
  const f = path.join(DATA_DIR, '.' + name);
  if (fs.existsSync(f)) return fs.readFileSync(f, 'utf8').trim();
  const hasOld = legacy && (fs.existsSync(path.join(DATA_DIR, 'app.db')));
  const v = hasOld ? legacy : crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(f, v, { mode: 0o600 });
  return v;
}
const JWT_SECRET = secret('jwt_secret', process.env.JWT_SECRET, 'cai-production-jwt-secret-key-2026');
const FILE_KEY = crypto.createHash('sha256').update(secret('file_key', process.env.FILE_KEY, 'cai-production-encryption-file-key')).digest();
let ADMIN_KEY = process.env.ADMIN_KEY || '';
if (!ADMIN_KEY && !PROD) { ADMIN_KEY = crypto.randomBytes(6).toString('hex'); console.log(`[DEV] Admin key for this run: ${ADMIN_KEY}`); }

const otp = otpLib.create(process.env, { prod: PROD });
const dns = require('dns').promises;
// Reject emails whose domain cannot receive mail. Only a definite "no such domain / no MX" blocks;
// DNS timeouts or network trouble never block a real user.
async function domainCanReceiveMail(email) {
  const domain = String(email).split('@')[1];
  try {
    const mx = await Promise.race([dns.resolveMx(domain), new Promise((_, r) => setTimeout(() => r(Object.assign(new Error('t'), { code: 'ETIMEOUT' })), 4000))]);
    return mx.length > 0;
  } catch (e) { return !['ENOTFOUND', 'ENODATA'].includes(e.code); }
}

/* ---------- content ---------- */
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(path.join(__dirname, f), 'utf8')); } catch (e) { console.error('Could not load', f, e.message); return d; } };
let SCHEMES = readJson('schemes.json', { updated: '', schemes: [] });
const I18N = readJson('content/schemes.i18n.json', {});
const LEGAL = readJson('content/legal.json', { topics: [] });
const saveSchemes = () => {
  const tmp = path.join(__dirname, 'schemes.json.tmp');
  fs.writeFileSync(tmp, JSON.stringify(SCHEMES, null, 1));
  fs.renameSync(tmp, path.join(__dirname, 'schemes.json'));
};

/* ---------- database ---------- */
const db = new Database(path.join(DATA_DIR, 'app.db'));
db.pragma('journal_mode = WAL');
db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, email TEXT UNIQUE, mobile TEXT UNIQUE, pass_hash TEXT,
  verified INTEGER DEFAULT 0, role TEXT DEFAULT 'citizen', age INTEGER, gender TEXT, state TEXT, district TEXT,
  occupation TEXT, annual_income INTEGER, caste_category TEXT, land_holding REAL DEFAULT 0, education TEXT,
  student_status INTEGER DEFAULT 0, bpl_status INTEGER DEFAULT 0, disability_status INTEGER DEFAULT 0,
  settings TEXT DEFAULT '{}', created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS documents (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, scheme_id TEXT, doc_type TEXT, ref_masked TEXT, status TEXT,
  reason TEXT, file_name TEXT, file_size INTEGER, file_path TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(user_id, scheme_id, doc_type)
);
CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, title TEXT, message TEXT, type TEXT DEFAULT 'info',
  link TEXT, is_read INTEGER DEFAULT 0, created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS chat_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, role TEXT, message TEXT, source TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS login_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, ip TEXT, ua TEXT, method TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS saved_schemes (
  user_id INTEGER, scheme_id TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(user_id, scheme_id)
);
`);
const cols = t => db.prepare(`PRAGMA table_info(${t})`).all().map(c => c.name);
const addCol = (t, c, def) => { if (!cols(t).includes(c)) db.exec(`ALTER TABLE ${t} ADD COLUMN ${c} ${def}`); };
// OTP table: older versions stored the plain code. Recreate it hashed-only (codes are short-lived anyway).
if (cols('otps').length && (cols('otps').includes('code_raw') || !cols('otps').includes('window_start'))) db.exec('DROP TABLE otps');
db.exec(`CREATE TABLE IF NOT EXISTS otps (
  identifier TEXT PRIMARY KEY, code_hash TEXT, expires_at INTEGER, attempts INTEGER DEFAULT 0,
  last_sent INTEGER, sent_count INTEGER DEFAULT 0, window_start INTEGER
)`);
addCol('users', 'token_ver', 'INTEGER DEFAULT 0');
addCol('users', 'twofa', 'INTEGER DEFAULT 0');
addCol('users', 'onboarded', 'INTEGER DEFAULT 0');
addCol('users', 'farmer_status', 'INTEGER DEFAULT 0');
addCol('documents', 'issue_date', 'TEXT');
addCol('documents', 'file_hash', 'TEXT');
addCol('documents', 'name_match', 'TEXT');
addCol('documents', 'detail', 'TEXT');
addCol('notifications', 'code', 'TEXT');
addCol('notifications', 'params', 'TEXT');

/* ---------- helpers ---------- */
const LANGS = ['en', 'hi', 'gu'];
const getLang = req => { const l = String(req.query.lang || req.headers['x-lang'] || (req.body && req.body.lang) || 'en').slice(0, 2); return LANGS.includes(l) ? l : 'en'; };
const fail = (res, status, code, extra = {}) => res.status(status).json({ error: code, code, ...extra });
const isEmail = otpLib.isEmail;
const parse = (s, d) => { try { return JSON.parse(s); } catch (e) { return d; } };

function normalizeIdentifier(raw) {
  const s = String(raw || '').trim();
  if (isEmail(s)) return s.toLowerCase();
  let d = s.replace(/\D/g, '');
  if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
  if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  return /^[6-9]\d{9}$/.test(d) ? d : null;
}
const findUserById = id => isEmail(id) ? db.prepare('SELECT * FROM users WHERE email=?').get(id) : db.prepare('SELECT * FROM users WHERE mobile=?').get(id);

const FIELDS_PROFILE = ['age', 'gender', 'state', 'district', 'occupation', 'annual_income', 'education', 'caste_category'];
function completeness(u) {
  const have = FIELDS_PROFILE.filter(f => u[f] !== null && u[f] !== undefined && u[f] !== '').length;
  return Math.round((have / FIELDS_PROFILE.length) * 100);
}
function publicUser(u) {
  return {
    id: u.id, name: u.name || '', email: u.email || '', mobile: u.mobile || '', role: u.role || 'citizen',
    verified: !!u.verified, age: u.age, gender: u.gender, state: u.state, district: u.district, occupation: u.occupation,
    annualIncome: u.annual_income, casteCategory: u.caste_category, landHolding: u.land_holding || 0, education: u.education,
    studentStatus: !!u.student_status, bplStatus: !!u.bpl_status, disabilityStatus: !!u.disability_status, farmerStatus: !!u.farmer_status,
    onboarded: !!u.onboarded, twofa: !!u.twofa, completeness: completeness(u), settings: parse(u.settings, {})
  };
}
const sign = u => jwt.sign({ uid: u.id, tv: u.token_ver || 0 }, JWT_SECRET, { expiresIn: '30d' });
function userFromReq(req) {
  const t = (req.headers.authorization || '').replace('Bearer ', '').trim();
  if (!t) return null;
  try {
    const p = jwt.verify(t, JWT_SECRET);
    const u = db.prepare('SELECT * FROM users WHERE id=?').get(p.uid);
    return u && (u.token_ver || 0) === (p.tv || 0) ? u : null;
  } catch (e) { return null; }
}
const auth = (req, res, next) => { const u = userFromReq(req); if (!u) return fail(res, 401, 'ERR_AUTH'); req.user = u; next(); };
const authOptional = (req, res, next) => { req.user = userFromReq(req); next(); };
const adminOnly = (req, res, next) => {
  if (!ADMIN_KEY) return fail(res, 403, 'ERR_ADMIN_DISABLED');
  const k = String(req.headers['x-admin-key'] || '');
  const a = Buffer.from(k), b = Buffer.from(ADMIN_KEY);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return fail(res, 401, 'ERR_ADMIN_KEY');
  next();
};
function notify(uid, code, params = {}, type = 'info', link = '') {
  db.prepare('INSERT INTO notifications(user_id,title,message,type,link,code,params) VALUES(?,?,?,?,?,?,?)').run(uid, code, '', type, link, code, JSON.stringify(params));
}
function recordLogin(req, uid, method) {
  db.prepare('INSERT INTO login_events(user_id,ip,ua,method) VALUES(?,?,?,?)').run(uid, req.ip || '', String(req.headers['user-agent'] || '').slice(0, 160), method);
  db.prepare('DELETE FROM login_events WHERE user_id=? AND id NOT IN (SELECT id FROM login_events WHERE user_id=? ORDER BY id DESC LIMIT 30)').run(uid, uid);
}

/* ---------- OTP ---------- */
const hashOtp = (id, code) => crypto.createHmac('sha256', JWT_SECRET).update(id + ':' + code).digest('hex');
const OTP_GAP_MS = 30 * 1000, OTP_TTL_MS = otpLib.OTP_MINUTES * 60 * 1000, OTP_HOURLY = 5;

async function issueOtp(id, lang) {
  const now = Date.now();
  const row = db.prepare('SELECT * FROM otps WHERE identifier=?').get(id);
  if (row && now - row.last_sent < OTP_GAP_MS) {
    throw Object.assign(new Error('ERR_OTP_WAIT'), { status: 429, extra: { wait: Math.ceil((OTP_GAP_MS - (now - row.last_sent)) / 1000) } });
  }
  let windowStart = row && now - row.window_start < 3600e3 ? row.window_start : now;
  let count = row && now - row.window_start < 3600e3 ? row.sent_count : 0;
  if (count >= OTP_HOURLY) throw Object.assign(new Error('ERR_OTP_LIMIT'), { status: 429 });
  if (PROD && !otp.ready(id)) throw Object.assign(new Error('ERR_OTP_NOT_CONFIGURED'), { status: 503 });
  if (isEmail(id) && !(await domainCanReceiveMail(id))) throw Object.assign(new Error('ERR_EMAIL_DOMAIN'), { status: 400 });

  const code = String(crypto.randomInt(100000, 1000000));
  let sent;
  try { sent = await otp.send(id, code, lang); }
  catch (e) {
    console.error('OTP send failed:', e.message);
    throw Object.assign(new Error(e.code === 'OTP_NOT_CONFIGURED' ? 'ERR_OTP_NOT_CONFIGURED' : 'ERR_OTP_SEND'), { status: e.code === 'OTP_NOT_CONFIGURED' ? 503 : 502 });
  }
  db.prepare(`INSERT INTO otps(identifier,code_hash,expires_at,attempts,last_sent,sent_count,window_start) VALUES(?,?,?,0,?,?,?)
    ON CONFLICT(identifier) DO UPDATE SET code_hash=excluded.code_hash, expires_at=excluded.expires_at, attempts=0,
      last_sent=excluded.last_sent, sent_count=excluded.sent_count, window_start=excluded.window_start`)
    .run(id, hashOtp(id, code), now + OTP_TTL_MS, now, count + 1, windowStart);
  return { identifier: id, masked: otp.mask(id), channel: sent.mode, resendIn: OTP_GAP_MS / 1000, expiresIn: OTP_TTL_MS / 1000, ...(sent.devOtp ? { devOtp: sent.devOtp } : {}) };
}

function checkOtp(id, code) {
  const row = db.prepare('SELECT * FROM otps WHERE identifier=?').get(id);
  if (!row || row.expires_at < Date.now()) return { err: 'ERR_OTP_EXPIRED', status: 400 };
  if (row.attempts >= 5) return { err: 'ERR_OTP_LOCKED', status: 429 };
  const a = Buffer.from(hashOtp(id, code)), b = Buffer.from(row.code_hash);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    db.prepare('UPDATE otps SET attempts=attempts+1 WHERE identifier=?').run(id);
    return { err: 'ERR_OTP_INVALID', status: 400, extra: { left: Math.max(0, 4 - row.attempts) } };
  }
  // burn the code but keep the row, so the 30 s resend gap and hourly cap still apply after a successful login
  db.prepare("UPDATE otps SET code_hash='', expires_at=0 WHERE identifier=?").run(id);
  return { ok: true };
}
const handleErr = (res, e) => fail(res, e.status || 500, e.message && e.message.startsWith('ERR_') ? e.message : 'ERR_SERVER', e.extra || {});

/* ---------- app ---------- */
const app = express();
app.set('trust proxy', 1);
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"], scriptSrc: ["'self'"], styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
      fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'], imgSrc: ["'self'", 'data:', 'blob:'], connectSrc: ["'self'"],
      objectSrc: ["'none'"], frameAncestors: ["'none'"], baseUri: ["'self'"], formAction: ["'self'"], workerSrc: ["'self'"], manifestSrc: ["'self'"]
    }
  },
  crossOriginEmbedderPolicy: false
}));
app.use(express.json({ limit: '1mb' }));
const apiLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 600, standardHeaders: true, legacyHeaders: false });
const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 60, standardHeaders: true, legacyHeaders: false });
const otpReqLimiter = rateLimit({ windowMs: 60 * 60 * 1000, max: 20, standardHeaders: true, legacyHeaders: false });
const chatLimiter = rateLimit({ windowMs: 60 * 1000, max: 40, standardHeaders: true, legacyHeaders: false });
app.use('/api', apiLimiter);
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

/* ============================ AUTH ============================ */
app.post('/api/auth/register', authLimiter, otpReqLimiter, async (req, res) => {
  try {
    const { name = '', email = '', mobile = '', password = '' } = req.body || {};
    const lang = getLang(req);
    if (String(name).trim().length < 2) return fail(res, 400, 'ERR_NAME');
    const em = String(email).trim().toLowerCase();
    const mob = String(mobile).trim() ? normalizeIdentifier(mobile) : null;
    if (em && !isEmail(em)) return fail(res, 400, 'ERR_EMAIL');
    if (String(mobile).trim() && !mob) return fail(res, 400, 'ERR_MOBILE');
    if (!em && !mob) return fail(res, 400, 'ERR_CONTACT');
    if (String(password).length < 8 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) return fail(res, 400, 'ERR_PASSWORD');

    const byEmail = em ? db.prepare('SELECT * FROM users WHERE email=?').get(em) : null;
    const byMob = mob ? db.prepare('SELECT * FROM users WHERE mobile=?').get(mob) : null;
    if ((byEmail && byEmail.verified) || (byMob && byMob.verified)) return fail(res, 409, 'ERR_EXISTS');
    const existing = byEmail || byMob;
    if (byEmail && byMob && byEmail.id !== byMob.id) return fail(res, 409, 'ERR_EXISTS');
    const hash = bcrypt.hashSync(password, 10);
    const primary = em || mob;

    // send the code first: if delivery fails we do not leave a half-created account behind
    const info = await issueOtp(primary, lang);
    if (existing) db.prepare('UPDATE users SET name=?, email=?, mobile=?, pass_hash=? WHERE id=?').run(String(name).trim(), em || null, mob || null, hash, existing.id);
    else db.prepare('INSERT INTO users(name,email,mobile,pass_hash) VALUES(?,?,?,?)').run(String(name).trim(), em || null, mob || null, hash);
    res.json({ ok: true, needsVerification: true, ...info });
  } catch (e) { handleErr(res, e); }
});

app.post('/api/auth/otp/request', authLimiter, otpReqLimiter, (req, res) => sendOtpRoute(req, res));

function completeOtpLogin(req, res) {
  try {
    const id = normalizeIdentifier(req.body.identifier !== undefined ? req.body.identifier : req.body.email);
    const code = String(req.body.code || '').replace(/\D/g, '');
    if (!id) return fail(res, 400, 'ERR_IDENTIFIER');
    if (code.length !== 6) return fail(res, 400, 'ERR_OTP_FORMAT');
    const r = checkOtp(id, code);
    if (!r.ok) return fail(res, r.status, r.err, r.extra || {});
    let u = findUserById(id);
    if (!u) {
      const info = db.prepare('INSERT INTO users(name,email,mobile,verified) VALUES(?,?,?,1)').run(isEmail(id) ? id.split('@')[0] : '', isEmail(id) ? id : null, isEmail(id) ? null : id);
      u = db.prepare('SELECT * FROM users WHERE id=?').get(info.lastInsertRowid);
      notify(u.id, 'WELCOME', {}, 'success', 'onboarding');
    } else {
      if (!u.verified) notify(u.id, 'WELCOME', {}, 'success', 'onboarding');
      db.prepare('UPDATE users SET verified=1 WHERE id=?').run(u.id);
      u.verified = 1;
    }
    recordLogin(req, u.id, 'otp');
    res.json({ success: true, token: sign(u), user: publicUser(u) });
  } catch (e) { handleErr(res, e); }
}
app.post('/api/auth/otp/verify', authLimiter, completeOtpLogin);
// Same logic under the simple route names: POST {email}  /  POST {email, code}
app.post('/api/verify-otp', authLimiter, completeOtpLogin);
async function sendOtpRoute(req, res) {
  try {
    const id = normalizeIdentifier(req.body.identifier !== undefined ? req.body.identifier : req.body.email);
    const purpose = req.body.purpose === 'reset' ? 'reset' : 'login';
    if (!id) return fail(res, 400, 'ERR_IDENTIFIER');
    if (purpose === 'reset' && !findUserById(id)) return fail(res, 404, 'ERR_NO_ACCOUNT');
    res.json({ ok: true, success: true, ...(await issueOtp(id, getLang(req))) });
  } catch (e) { handleErr(res, e); }
}
app.post('/api/send-otp', authLimiter, otpReqLimiter, sendOtpRoute);

app.post('/api/auth/login', authLimiter, async (req, res) => {
  try {
    const id = normalizeIdentifier(req.body.identifier);
    const pass = String(req.body.password || '');
    if (!id) return fail(res, 400, 'ERR_IDENTIFIER');
    if (!pass) return fail(res, 400, 'ERR_PASSWORD_REQUIRED');
    const u = findUserById(id);
    if (!u || !u.pass_hash || !bcrypt.compareSync(pass, u.pass_hash)) return fail(res, 401, 'ERR_CREDENTIALS');
    if (!u.verified || u.twofa) {
      const info = await issueOtp(id, getLang(req));
      return res.status(u.verified ? 200 : 403).json({ needsOtp: true, needsVerification: !u.verified, ...info });
    }
    recordLogin(req, u.id, 'password');
    res.json({ token: sign(u), user: publicUser(u) });
  } catch (e) { handleErr(res, e); }
});

app.post('/api/auth/password/reset', authLimiter, (req, res) => {
  try {
    const id = normalizeIdentifier(req.body.identifier);
    const code = String(req.body.code || '').replace(/\D/g, '');
    const np = String(req.body.newPassword || '');
    if (!id) return fail(res, 400, 'ERR_IDENTIFIER');
    if (np.length < 8 || !/[A-Za-z]/.test(np) || !/\d/.test(np)) return fail(res, 400, 'ERR_PASSWORD');
    const u = findUserById(id);
    if (!u) return fail(res, 404, 'ERR_NO_ACCOUNT');
    const r = checkOtp(id, code);
    if (!r.ok) return fail(res, r.status, r.err, r.extra || {});
    db.prepare('UPDATE users SET pass_hash=?, verified=1, token_ver=token_ver+1 WHERE id=?').run(bcrypt.hashSync(np, 10), u.id);
    notify(u.id, 'PASSWORD_CHANGED', {}, 'warning', 'profile');
    res.json({ ok: true });
  } catch (e) { handleErr(res, e); }
});

/* ============================ ACCOUNT ============================ */
app.get('/api/me', auth, (req, res) => res.json({ user: publicUser(req.user) }));
app.get('/api/profile', auth, (req, res) => res.json({ profile: publicUser(req.user) }));

const ENUMS = { gender: ['Female', 'Male', 'Other', 'Prefer not to say'], casteCategory: ['General', 'OBC', 'SC', 'ST', 'Prefer not to say'], occupation: ['Student', 'Farmer', 'Salaried', 'Self-employed', 'Unemployed', 'Other'], education: ['Secondary', 'Diploma', 'Undergraduate', 'Postgraduate', 'Other'] };
app.put('/api/profile', auth, (req, res) => {
  try {
    const b = req.body || {}; const set = {};
    if ('name' in b) { const n = String(b.name).trim(); if (n.length < 2) return fail(res, 400, 'ERR_NAME'); set.name = n.slice(0, 80); }
    if ('age' in b) { if (b.age === '' || b.age === null) set.age = null; else { const a = parseInt(b.age); if (!(a >= 0 && a <= 120)) return fail(res, 400, 'ERR_AGE'); set.age = a; } }
    if ('annualIncome' in b) { if (b.annualIncome === '' || b.annualIncome === null) set.annual_income = null; else { const a = parseInt(b.annualIncome); if (!(a >= 0 && a < 1e10)) return fail(res, 400, 'ERR_INCOME'); set.annual_income = a; } }
    for (const [k, col] of [['gender', 'gender'], ['casteCategory', 'caste_category'], ['occupation', 'occupation'], ['education', 'education']]) {
      if (k in b) { if (b[k] && !ENUMS[k].includes(b[k])) return fail(res, 400, 'ERR_FIELD'); set[col] = b[k] || null; }
    }
    for (const k of ['state', 'district']) if (k in b) set[k] = String(b[k] || '').trim().slice(0, 60) || null;
    if ('landHolding' in b) set.land_holding = Math.max(0, parseFloat(b.landHolding) || 0);
    if ('studentStatus' in b) set.student_status = b.studentStatus ? 1 : 0;
    if ('bplStatus' in b) set.bpl_status = b.bplStatus ? 1 : 0;
    if ('disabilityStatus' in b) set.disability_status = b.disabilityStatus ? 1 : 0;
    if ('farmerStatus' in b) set.farmer_status = b.farmerStatus ? 1 : 0;
    if (b.onboarded) set.onboarded = 1;
    const keys = Object.keys(set);
    if (keys.length) db.prepare(`UPDATE users SET ${keys.map(k => k + '=?').join(',')} WHERE id=?`).run(...keys.map(k => set[k]), req.user.id);
    res.json({ ok: true, user: publicUser(db.prepare('SELECT * FROM users WHERE id=?').get(req.user.id)) });
  } catch (e) { handleErr(res, e); }
});

app.put('/api/settings', auth, (req, res) => {
  const allowed = ['lang', 'theme', 'fontScale', 'voiceAssist', 'talkative', 'speechRate', 'highContrast', 'notifPrefs'];
  const cur = parse(req.user.settings, {});
  for (const k of allowed) if (k in (req.body || {})) cur[k] = req.body[k];
  db.prepare('UPDATE users SET settings=? WHERE id=?').run(JSON.stringify(cur).slice(0, 4000), req.user.id);
  res.json({ ok: true, settings: cur });
});

app.put('/api/me/security', auth, (req, res) => {
  db.prepare('UPDATE users SET twofa=? WHERE id=?').run(req.body.twofa ? 1 : 0, req.user.id);
  res.json({ ok: true, twofa: !!req.body.twofa });
});
app.post('/api/me/revoke-sessions', auth, (req, res) => {
  db.prepare('UPDATE users SET token_ver=token_ver+1 WHERE id=?').run(req.user.id);
  const u = db.prepare('SELECT * FROM users WHERE id=?').get(req.user.id);
  res.json({ ok: true, token: sign(u) });
});
app.get('/api/me/logins', auth, (req, res) => {
  res.json({ events: db.prepare('SELECT ip, ua, method, created_at FROM login_events WHERE user_id=? ORDER BY id DESC LIMIT 10').all(req.user.id) });
});
app.get('/api/me/export', auth, (req, res) => {
  const id = req.user.id;
  const out = {
    exportedAt: new Date().toISOString(), profile: publicUser(req.user),
    documents: db.prepare('SELECT scheme_id, doc_type, status, ref_masked, file_name, file_size, issue_date, created_at FROM documents WHERE user_id=?').all(id),
    savedSchemes: db.prepare('SELECT scheme_id, created_at FROM saved_schemes WHERE user_id=?').all(id),
    notifications: db.prepare('SELECT code, params, created_at FROM notifications WHERE user_id=?').all(id),
    loginHistory: db.prepare('SELECT ip, method, created_at FROM login_events WHERE user_id=?').all(id)
  };
  res.setHeader('Content-Disposition', 'attachment; filename="citizen-assist-my-data.json"');
  res.json(out);
});
app.delete('/api/me', auth, (req, res) => {
  const id = req.user.id;
  db.prepare('SELECT file_path FROM documents WHERE user_id=?').all(id).forEach(d => { try { if (d.file_path) fs.unlinkSync(d.file_path); } catch (e) {} });
  for (const t of ['documents', 'notifications', 'chat_history', 'login_events', 'saved_schemes']) db.prepare(`DELETE FROM ${t} WHERE user_id=?`).run(id);
  db.prepare('DELETE FROM users WHERE id=?').run(id);
  res.json({ ok: true });
});

/* ============================ SCHEMES & ELIGIBILITY ============================ */
function localizeScheme(s, lang) {
  const pack = I18N[lang];
  if (!pack) return s;
  const o = { ...s };
  const t = pack.schemes && pack.schemes[s.id];
  if (t && !s.edited) {
    o.name = t.name; o.description = t.description;
    if (t.benefits && t.benefits.length === (s.benefits || []).length) o.benefits = t.benefits;
    if (t.eligibility && t.eligibility.length === (s.eligibility || []).length) o.eligibility = t.eligibility;
    if (t.apply && t.apply.length === (s.apply || []).length) o.apply = t.apply;
    if (t.note && s.note) o.note = t.note;
  }
  if (pack.phrases) { o.ministry = pack.phrases[s.ministry] || s.ministry; if (s.helpline && pack.phrases[s.helpline]) o.helpline = pack.phrases[s.helpline]; }
  return o;
}

// verdicts: y = meets, m = maybe / needs info, n = does not meet
const isFarmer = u => u.occupation === 'Farmer' || u.farmerStatus || u.landHolding > 0;
const known = v => v !== null && v !== undefined;
const RULES = {
  'pm-kisan': u => isFarmer(u) ? ['y', 'R_FARMER'] : ['n', 'R_NEED_LAND'],
  pmfby: u => isFarmer(u) ? ['y', 'R_FARMER'] : ['n', 'R_NEED_LAND'],
  ikhedut: u => isFarmer(u) ? ['y', 'R_FARMER'] : ['n', 'R_NEED_LAND'],
  'pm-dhan-dhaanya': u => isFarmer(u) ? ['m', 'R_FARMER_DISTRICT'] : ['n', 'R_NEED_LAND'],
  apy: u => !known(u.age) ? ['m', 'R_AGE_UNKNOWN'] : (u.age >= 18 && u.age <= 40 ? ['y', 'R_AGE_OK', { range: '18–40' }] : ['n', 'R_AGE_RANGE', { range: '18–40' }]),
  'pmjjby-pmsby': u => !known(u.age) ? ['m', 'R_AGE_UNKNOWN'] : (u.age >= 18 && u.age <= 70 ? ['y', 'R_AGE_OK', { range: '18–70' }] : ['n', 'R_AGE_RANGE', { range: '18–70' }]),
  nsap: u => !known(u.age) ? ['m', 'R_AGE_UNKNOWN'] : (u.age >= 60 ? (u.bplStatus ? ['y', 'R_SENIOR_BPL'] : ['m', 'R_NEED_BPL']) : ['n', 'R_AGE_RANGE', { range: '60+' }]),
  pmjay: u => (known(u.age) && u.age >= 70) ? ['y', 'R_AGE70'] : (u.bplStatus || (known(u.annualIncome) && u.annualIncome <= 400000)) ? ['y', 'R_INCOME_LOW'] : known(u.annualIncome) ? ['m', 'R_CHECK_SECC'] : ['m', 'R_INCOME_UNKNOWN'],
  'ma-yojana': u => known(u.annualIncome) ? (u.annualIncome <= 400000 ? ['y', 'R_INCOME_LOW'] : ['m', 'R_CHECK_PORTAL']) : ['m', 'R_INCOME_UNKNOWN'],
  pmuy: u => u.gender === 'Female' ? (u.bplStatus || (known(u.annualIncome) && u.annualIncome <= 300000) ? ['y', 'R_WOMAN_POOR'] : ['m', 'R_NEED_POOR']) : known(u.gender) ? ['n', 'R_WOMEN_ONLY'] : ['m', 'R_GENDER_UNKNOWN'],
  ssy: u => ['m', 'R_GIRL_CHILD'],
  'vahli-dikri': u => ['m', 'R_GIRL_CHILD'],
  'namo-lakshmi': u => u.gender === 'Female' && known(u.age) && u.age >= 13 && u.age <= 19 && (u.studentStatus || u.occupation === 'Student') ? ['y', 'R_GIRL_STUDENT'] : (u.gender === 'Female' ? ['m', 'R_GIRL_CHILD'] : ['n', 'R_WOMEN_ONLY']),
  standup: u => u.gender === 'Female' || ['SC', 'ST'].includes(u.casteCategory) ? ['y', 'R_SCST_WOMAN'] : known(u.gender) ? ['n', 'R_SCST_WOMAN_ONLY'] : ['m', 'R_GENDER_UNKNOWN'],
  udid: u => u.disabilityStatus ? ['y', 'R_DISABILITY'] : ['n', 'R_NEED_DISABILITY'],
  svanidhi: u => ['m', 'R_VENDOR'],
  vishwakarma: u => known(u.age) && u.age < 18 ? ['n', 'R_AGE_RANGE', { range: '18+' }] : ['m', 'R_ARTISAN'],
  'surya-ghar': u => ['m', 'R_OWN_HOUSE'],
  mgnrega: u => known(u.age) && u.age < 18 ? ['n', 'R_AGE_RANGE', { range: '18+' }] : ['y', 'R_ADULT_RURAL'],
  pmjdy: u => ['y', 'R_ANY_CITIZEN'],
  pmkvy: u => known(u.age) && u.age >= 15 && u.age <= 45 ? ['y', 'R_AGE_OK', { range: '15–45' }] : known(u.age) ? ['m', 'R_CHECK_COURSE_AGE'] : ['m', 'R_AGE_UNKNOWN'],
  'pmay-g': u => known(u.annualIncome) ? (u.annualIncome <= 300000 ? ['y', 'R_HOUSING_INCOME'] : ['m', 'R_CHECK_SURVEY']) : ['m', 'R_INCOME_UNKNOWN'],
  'pmay-u': u => known(u.annualIncome) ? (u.annualIncome <= 1800000 ? ['y', 'R_HOUSING_INCOME'] : ['n', 'R_INCOME_HIGH']) : ['m', 'R_INCOME_UNKNOWN'],
  nsp: u => (u.studentStatus || u.occupation === 'Student') ? (known(u.annualIncome) && u.annualIncome <= 800000 ? ['y', 'R_STUDENT_INCOME'] : ['m', 'R_STUDENT']) : ['n', 'R_NEED_STUDENT'],
  mysy: u => (u.studentStatus || u.occupation === 'Student') ? (known(u.annualIncome) && u.annualIncome <= 600000 ? ['y', 'R_STUDENT_INCOME'] : ['m', 'R_STUDENT']) : ['n', 'R_NEED_STUDENT'],
  'digital-gujarat': u => (u.studentStatus || u.occupation === 'Student') ? (['SC', 'ST', 'OBC'].includes(u.casteCategory) ? ['y', 'R_STUDENT_CATEGORY'] : ['m', 'R_STUDENT']) : ['n', 'R_NEED_STUDENT'],
  mudra: u => ['y', 'R_BUSINESS'],
};
function evaluateEligibility(user, s) {
  if (s.status === 'upcoming') return { status: 'upcoming', score: 0, reasons: [{ c: 'R_UPCOMING' }] };
  if (!user) return { status: 'unknown', score: 0, reasons: [] };
  const u = user;
  const reasons = [];
  if (s.level === 'gujarat') {
    if (u.state && u.state !== 'Gujarat') return { status: 'not_yet', score: 5, reasons: [{ c: 'R_NEED_GUJARAT' }] };
    reasons.push(u.state === 'Gujarat' ? { c: 'R_GUJARAT' } : { c: 'R_STATE_UNKNOWN' });
  } else reasons.push({ c: 'R_CENTRAL' });
  const rule = RULES[s.id];
  let v = 'm', rc = null;
  if (rule) { const r = rule(u); v = r[0]; rc = { c: r[1], ...(r[2] ? { p: r[2] } : {}) }; }
  else if (s.documents && s.documents.length) { v = 'm'; rc = { c: 'R_CHECK_CRITERIA' }; }
  if (rc) reasons.push(rc);
  const stateKnown = s.level !== 'gujarat' || u.state === 'Gujarat';
  let status = v === 'y' ? (stateKnown ? 'eligible' : 'potential') : v === 'm' ? 'potential' : 'not_yet';
  const score = status === 'eligible' ? 90 : status === 'potential' ? 55 : 15;
  return { status, score, reasons };
}
const withEval = (s, u, lang) => { const e = evaluateEligibility(u ? publicUser(u) : null, s); return { ...localizeScheme(s, lang), eligibility_status: e.status, matchScore: e.score, matchReasons: e.reasons }; };
const ORDER = { eligible: 0, potential: 1, unknown: 2, upcoming: 3, not_yet: 4 };

app.get('/api/schemes', authOptional, (req, res) => {
  const lang = getLang(req);
  const { q, category, level, status } = req.query;
  let list = SCHEMES.schemes;
  if (category && category !== 'All') list = list.filter(s => s.category === category);
  if (level) list = list.filter(s => s.level === level);
  if (status) list = list.filter(s => s.status === status);
  let out = list.map(s => withEval(s, req.user, lang));
  if (q) { const t = String(q).toLowerCase(); out = out.filter(s => (s.name + ' ' + s.description + ' ' + s.category + ' ' + s.ministry).toLowerCase().includes(t) || (list.find(x => x.id === s.id).name).toLowerCase().includes(t)); }
  out.sort((a, b) => (ORDER[a.eligibility_status] - ORDER[b.eligibility_status]) || (b.matchScore - a.matchScore));
  res.json({ updated: SCHEMES.updated, personalised: !!req.user, count: out.length, schemes: out });
});

app.get('/api/schemes/:id', authOptional, (req, res) => {
  const s = SCHEMES.schemes.find(x => x.id === req.params.id);
  if (!s) return fail(res, 404, 'ERR_NOT_FOUND');
  const saved = req.user ? !!db.prepare('SELECT 1 FROM saved_schemes WHERE user_id=? AND scheme_id=?').get(req.user.id, s.id) : false;
  res.json({ scheme: withEval(s, req.user, getLang(req)), saved, requiredDocuments: (s.documents || []).map(k => ({ key: k, ...pubDoc(k) })) });
});
const pubDoc = k => { const d = docs.DOC_TYPES[k] || { label: k, hint: '', kind: 'cert', file: 'req' }; return { label: d.label, hint: d.hint, kind: d.kind, file: d.file, maxAgeMonths: d.maxAgeMonths || null, imageOnly: !!d.imageOnly }; };
app.get('/api/doc-types', (req, res) => res.json({ types: Object.keys(docs.DOC_TYPES).map(k => ({ key: k, ...pubDoc(k) })) }));

app.get('/api/saved', auth, (req, res) => {
  const ids = db.prepare('SELECT scheme_id FROM saved_schemes WHERE user_id=? ORDER BY created_at DESC').all(req.user.id).map(r => r.scheme_id);
  res.json({ ids, schemes: ids.map(id => SCHEMES.schemes.find(s => s.id === id)).filter(Boolean).map(s => withEval(s, req.user, getLang(req))) });
});
app.post('/api/saved/:id', auth, (req, res) => {
  if (!SCHEMES.schemes.find(s => s.id === req.params.id)) return fail(res, 404, 'ERR_NOT_FOUND');
  const has = db.prepare('SELECT 1 FROM saved_schemes WHERE user_id=? AND scheme_id=?').get(req.user.id, req.params.id);
  if (has) db.prepare('DELETE FROM saved_schemes WHERE user_id=? AND scheme_id=?').run(req.user.id, req.params.id);
  else db.prepare('INSERT INTO saved_schemes(user_id,scheme_id) VALUES(?,?)').run(req.user.id, req.params.id);
  res.json({ ok: true, saved: !has });
});

/* ============================ DASHBOARD / LIVE / PUBLIC ============================ */
function dynamicNotifications(u, lang) {
  const out = [];
  const prefs = Object.assign({ newScheme: true, deadlines: true, expiry: true }, parse(u.settings, {}).notifPrefs || {});
  const day = 864e5;
  if (prefs.expiry) {
    db.prepare("SELECT doc_type, issue_date FROM documents WHERE user_id=? AND issue_date IS NOT NULL AND status!='invalid'").all(u.id).forEach(d => {
      const def = docs.DOC_TYPES[d.doc_type];
      if (!def || !def.maxAgeMonths) return;
      const exp = new Date(d.issue_date); exp.setMonth(exp.getMonth() + def.maxAgeMonths);
      const left = Math.ceil((exp - Date.now()) / day);
      if (left < 0) out.push({ key: 'exp:' + d.doc_type, code: 'DOC_EXPIRED', params: { doc: d.doc_type }, type: 'warning', link: 'documents' });
      else if (left <= 30) out.push({ key: 'exp:' + d.doc_type, code: 'DOC_EXPIRING', params: { doc: d.doc_type, days: left }, type: 'warning', link: 'documents' });
    });
  }
  if (!u.onboarded) out.push({ key: 'profile', code: 'PROFILE_INCOMPLETE', params: {}, type: 'info', link: 'onboarding' });
  if (prefs.newScheme && u.onboarded) {
    SCHEMES.schemes.filter(s => s.status === 'new' && Date.now() - new Date(s.launched) < 120 * day).forEach(s => {
      const e = evaluateEligibility(publicUser(u), s);
      if (e.status === 'eligible' || e.status === 'potential') out.push({ key: 'new:' + s.id, code: 'NEW_SCHEME', params: { id: s.id, name: localizeScheme(s, lang).name }, type: 'success', link: 'scheme:' + s.id });
    });
  }
  return out;
}

app.get('/api/notifications', auth, (req, res) => {
  const lang = getLang(req);
  const stored = db.prepare('SELECT id, title, message, type, link, is_read, created_at, code, params FROM notifications WHERE user_id=? ORDER BY id DESC LIMIT 30').all(req.user.id)
    .map(n => ({ ...n, params: parse(n.params, {}) }));
  const readDyn = parse(req.user.settings, {}).readDyn || [];
  const dyn = dynamicNotifications(req.user, lang).map(n => ({ ...n, id: n.key, dynamic: true, is_read: readDyn.includes(n.key) ? 1 : 0, created_at: new Date().toISOString() }));
  const all = [...dyn, ...stored];
  res.json({ notifications: all, unreadCount: all.filter(n => !n.is_read).length });
});
app.post('/api/notifications/read-all', auth, (req, res) => {
  db.prepare('UPDATE notifications SET is_read=1 WHERE user_id=?').run(req.user.id);
  const cur = parse(req.user.settings, {});
  cur.readDyn = dynamicNotifications(req.user, 'en').map(n => n.key);
  db.prepare('UPDATE users SET settings=? WHERE id=?').run(JSON.stringify(cur), req.user.id);
  res.json({ ok: true });
});

app.get('/api/dashboard', auth, (req, res) => {
  const lang = getLang(req); const u = req.user;
  const list = SCHEMES.schemes.map(s => withEval(s, u, lang));
  const eligible = list.filter(s => s.eligibility_status === 'eligible').sort((a, b) => b.matchScore - a.matchScore);
  const docsRows = db.prepare('SELECT status FROM documents WHERE user_id=?').all(u.id);
  const notes = db.prepare('SELECT id, code, params, type, created_at, link FROM notifications WHERE user_id=? ORDER BY id DESC LIMIT 5').all(u.id).map(n => ({ ...n, params: parse(n.params, {}) }));
  const dyn = dynamicNotifications(u, lang); const readDyn = parse(u.settings, {}).readDyn || [];
  res.json({
    user: publicUser(u),
    counts: {
      total: SCHEMES.schemes.length, eligible: eligible.length, potential: list.filter(s => s.eligibility_status === 'potential').length,
      saved: db.prepare('SELECT COUNT(*) c FROM saved_schemes WHERE user_id=?').get(u.id).c,
      docsValid: docsRows.filter(d => d.status === 'valid').length, docsTotal: docsRows.length,
      unread: db.prepare('SELECT COUNT(*) c FROM notifications WHERE user_id=? AND is_read=0').get(u.id).c + dyn.filter(n => !readDyn.includes(n.key)).length
    },
    recommended: eligible.slice(0, 4), activity: notes, updated: SCHEMES.updated
  });
});

app.get('/api/live', (req, res) => {
  const lang = getLang(req);
  const pick = lv => SCHEMES.schemes.filter(s => s.level === lv).map(s => localizeScheme(s, lang))
    .sort((a, b) => (b.launched || '').localeCompare(a.launched || '')).slice(0, 6)
    .map(s => ({ id: s.id, name: s.name, ministry: s.ministry, status: s.status, launched: s.launched, note: s.note || '', description: s.description, link: s.link }));
  res.json({ serverTime: new Date().toISOString(), updated: SCHEMES.updated, central: pick('central'), gujarat: pick('gujarat') });
});
app.get('/api/public/stats', (req, res) => res.json({ schemes: SCHEMES.schemes.length, languages: 3, legal: LEGAL.topics.length, updated: SCHEMES.updated }));

/* ============================ LEGAL ============================ */
const localLegal = lang => LEGAL.topics.map(t => ({ id: t.id, ...(t[lang] || t.en) }));
app.get('/api/legal', (req, res) => res.json({ updated: LEGAL.updated, topics: localLegal(getLang(req)) }));

const RTI = {
  en: { title: 'APPLICATION FOR INFORMATION UNDER SECTION 6(1) OF THE RIGHT TO INFORMATION ACT, 2005', to: 'To,\nThe Public Information Officer,', l: ['Name of applicant', 'Address', 'Contact', 'Information required', 'Subject', 'Questions', 'Fee', '₹10 application fee paid by (IPO / online / cash receipt)'], decl: 'I state that I am a citizen of India and the information sought does not fall within the exemptions of Section 8 of the Act.', date: 'Date', place: 'Place', sign: 'Signature of applicant' },
  hi: { title: 'सूचना का अधिकार अधिनियम, 2005 की धारा 6(1) के अंतर्गत सूचना हेतु आवेदन', to: 'सेवा में,\nजन सूचना अधिकारी,', l: ['आवेदक का नाम', 'पता', 'संपर्क', 'चाही गई जानकारी', 'विषय', 'प्रश्न', 'शुल्क', '₹10 आवेदन शुल्क भुगतान का तरीका (आईपीओ / ऑनलाइन / नकद रसीद)'], decl: 'मैं घोषणा करता/करती हूँ कि मैं भारत का नागरिक हूँ और चाही गई जानकारी अधिनियम की धारा 8 की छूटों में नहीं आती।', date: 'दिनांक', place: 'स्थान', sign: 'आवेदक के हस्ताक्षर' },
  gu: { title: 'માહિતી અધિકાર અધિનિયમ, 2005ની કલમ 6(1) હેઠળ માહિતી માટે અરજી', to: 'પ્રતિ,\nજાહેર માહિતી અધિકારી,', l: ['અરજદારનું નામ', 'સરનામું', 'સંપર્ક', 'માંગેલી માહિતી', 'વિષય', 'પ્રશ્નો', 'ફી', '₹10 અરજી ફી ભર્યાની રીત (આઇપીઓ / ઓનલાઇન / રોકડ રસીદ)'], decl: 'હું જાહેર કરું છું કે હું ભારતનો નાગરિક છું અને માંગેલી માહિતી અધિનિયમની કલમ 8ની મુક્તિઓમાં આવતી નથી.', date: 'તારીખ', place: 'સ્થળ', sign: 'અરજદારની સહી' }
};
app.post('/api/legal/rti', auth, (req, res) => {
  const { department = '', subject = '', questions = '' } = req.body || {};
  if (!String(subject).trim() || !String(questions).trim()) return fail(res, 400, 'ERR_RTI_FIELDS');
  const lang = getLang(req); const c = RTI[lang]; const u = req.user;
  const date = new Date().toLocaleDateString(lang === 'en' ? 'en-IN' : lang + '-IN', { day: '2-digit', month: 'long', year: 'numeric' });
  const qs = String(questions).split('\n').map(x => x.trim()).filter(Boolean).map((x, i) => `   (${i + 1}) ${x}`).join('\n');
  const place = [u.district, u.state].filter(Boolean).join(', ');
  const draft = `${c.title}\n\n${c.to}\n${department || '________________'}\n\n1. ${c.l[0]}: ${u.name}\n2. ${c.l[1]}: ${place || '________________'}\n3. ${c.l[2]}: ${[u.mobile, u.email].filter(Boolean).join(' · ')}\n\n4. ${c.l[3]}:\n   ${c.l[4]}: ${String(subject).trim()}\n   ${c.l[5]}:\n${qs}\n\n5. ${c.l[6]}: ${c.l[7]}\n\n${c.decl}\n\n${c.date}: ${date}\n${c.place}: ${place || '________'}\n\n${c.sign}: ${u.name}`;
  res.json({ ok: true, draft });
});

/* ============================ DOCUMENTS ============================ */
function encryptToDisk(buf, name) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', FILE_KEY, iv);
  const enc = Buffer.concat([iv, c.update(buf), c.final(), c.getAuthTag()]);
  const p = path.join(UP_DIR, name + '.enc');
  fs.writeFileSync(p, enc);
  return p;
}
function decryptFile(p) {
  const raw = fs.readFileSync(p);
  const iv = raw.slice(0, 12), tag = raw.slice(raw.length - 16), data = raw.slice(12, raw.length - 16);
  const d = crypto.createDecipheriv('aes-256-gcm', FILE_KEY, iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(data), d.final()]);
}
const mask = v => v.length > 4 ? '•'.repeat(v.length - 4) + v.slice(-4) : v;

app.post('/api/verify-document', auth, (req, res, next) => upload.single('file')(req, res, err => {
  if (err) return fail(res, 400, err.code === 'LIMIT_FILE_SIZE' ? 'ERR_FILE_BIG' : 'ERR_UPLOAD');
  next();
}), async (req, res) => {
  try {
    const { schemeId = 'general', docType, number = '', issueDate = '', ifsc = '' } = req.body || {};
    const def = docs.DOC_TYPES[docType];
    if (!def) return fail(res, 400, 'ERR_UNKNOWN_DOC');
    const uid = req.user.id;
    let hash = null, dupOf = null;
    if (req.file) {
      hash = crypto.createHash('sha256').update(req.file.buffer).digest('hex');
      const other = db.prepare("SELECT doc_type FROM documents WHERE user_id=? AND file_hash=? AND doc_type!=? AND status!='invalid' LIMIT 1").get(uid, hash, docType);
      if (other) dupOf = other.doc_type;
    }
    const r = await docs.verify({ docType, number, ifsc, issueDate, file: req.file, profileName: req.user.name, dupOf }, { dataDir: DATA_DIR });
    const val = String(number || '').trim().replace(/\s/g, '');
    const ref = val ? mask(val) : (req.file ? req.file.originalname : '');
    let filePath = null;
    if (req.file && r.status !== 'invalid') filePath = encryptToDisk(req.file.buffer, `${uid}-${schemeId}-${docType}-${Date.now()}`);
    const prev = db.prepare('SELECT file_path FROM documents WHERE user_id=? AND scheme_id=? AND doc_type=?').get(uid, schemeId, docType);
    if (filePath && prev && prev.file_path) { try { fs.unlinkSync(prev.file_path); } catch (e) {} }
    const detail = JSON.stringify({ problems: r.problems, warnings: r.warnings, notes: r.notes, info: r.info });
    db.prepare(`INSERT INTO documents(user_id,scheme_id,doc_type,ref_masked,status,reason,file_name,file_size,file_path,issue_date,file_hash,name_match,detail)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(user_id,scheme_id,doc_type) DO UPDATE SET ref_masked=excluded.ref_masked, status=excluded.status, reason=excluded.reason,
        file_name=excluded.file_name, file_size=excluded.file_size, file_path=COALESCE(excluded.file_path, file_path), issue_date=excluded.issue_date,
        file_hash=excluded.file_hash, name_match=excluded.name_match, detail=excluded.detail, created_at=CURRENT_TIMESTAMP`)
      .run(uid, schemeId, docType, ref, r.status, r.problems.map(p => p.c).join(','), req.file ? req.file.originalname : null, req.file ? req.file.size : null,
        filePath, issueDate || null, hash, r.info.nameMatch || null, detail);
    notify(uid, r.status === 'valid' ? 'DOC_VERIFIED' : r.status === 'review' ? 'DOC_REVIEW' : 'DOC_INVALID', { doc: docType }, r.status === 'valid' ? 'success' : 'warning', 'documents');
    res.json({ ok: r.status !== 'invalid', status: r.status, docType, problems: r.problems, warnings: r.warnings, notes: r.notes, info: { engine: r.info.engine, nameMatch: r.info.nameMatch, numberInDoc: r.info.numberInDoc }, ref });
  } catch (e) { console.error(e); fail(res, 500, 'ERR_SERVER'); }
});

const docRow = r => ({ id: r.id, scheme_id: r.scheme_id, doc_type: r.doc_type, status: r.status, ref: r.ref_masked, file_name: r.file_name, file_size: r.file_size, issue_date: r.issue_date, name_match: r.name_match, created_at: r.created_at, hasFile: !!r.file_path, detail: parse(r.detail, {}) });
app.get('/api/my-documents', auth, (req, res) => {
  res.json({ documents: db.prepare('SELECT * FROM documents WHERE user_id=? ORDER BY created_at DESC').all(req.user.id).map(docRow) });
});
app.get('/api/my-documents/:id/file', auth, (req, res) => {
  const d = db.prepare('SELECT * FROM documents WHERE id=? AND user_id=?').get(req.params.id, req.user.id);
  if (!d || !d.file_path || !fs.existsSync(d.file_path)) return fail(res, 404, 'ERR_NOT_FOUND');
  try {
    const buf = decryptFile(d.file_path);
    const ext = docs.sniff(buf);
    res.setHeader('Content-Type', ext === 'pdf' ? 'application/pdf' : ext === 'png' ? 'image/png' : 'image/jpeg');
    res.setHeader('Content-Disposition', `${req.query.download ? 'attachment' : 'inline'}; filename="${(d.file_name || 'document').replace(/[^\w.\- ]/g, '_')}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(buf);
  } catch (e) { fail(res, 500, 'ERR_SERVER'); }
});
app.delete('/api/my-documents/:id', auth, (req, res) => {
  const d = db.prepare('SELECT file_path FROM documents WHERE id=? AND user_id=?').get(req.params.id, req.user.id);
  if (d && d.file_path) { try { fs.unlinkSync(d.file_path); } catch (e) {} }
  db.prepare('DELETE FROM documents WHERE id=? AND user_id=?').run(req.params.id, req.user.id);
  res.json({ ok: true });
});

// best row per doc type across all schemes (a verified Aadhaar counts for every scheme)
const RANK = { valid: 3, review: 2, invalid: 1 };
function bestDocs(uid) {
  const best = {};
  db.prepare('SELECT * FROM documents WHERE user_id=? ORDER BY created_at ASC').all(uid).forEach(r => {
    if (!best[r.doc_type] || RANK[r.status] >= RANK[best[r.doc_type].status]) best[r.doc_type] = r;
  });
  return best;
}
app.get('/api/readiness/:schemeId', auth, (req, res) => {
  const s = SCHEMES.schemes.find(x => x.id === req.params.schemeId);
  if (!s) return fail(res, 404, 'ERR_NOT_FOUND');
  const best = bestDocs(req.user.id);
  const items = (s.documents || []).map(k => {
    const r = best[k];
    return { key: k, status: r ? r.status : 'missing', detail: r ? parse(r.detail, {}) : {}, ref: r ? r.ref_masked : '' };
  });
  const valid = items.filter(i => i.status === 'valid').length, review = items.filter(i => i.status === 'review').length;
  res.json({ schemeId: s.id, items, valid, review, total: items.length, score: items.length ? Math.round(valid / items.length * 100) : 100, ready: items.length > 0 && valid === items.length, link: s.link });
});
app.get('/api/readiness', auth, (req, res) => {
  const rows = db.prepare('SELECT * FROM documents WHERE user_id=?').all(req.user.id);
  const best = Object.values(bestDocs(req.user.id));
  const count = st => best.filter(r => r.status === st).length;
  const names = best.filter(r => r.name_match);
  const expiring = [];
  best.forEach(r => {
    const def = docs.DOC_TYPES[r.doc_type];
    if (def && def.maxAgeMonths && r.issue_date && r.status !== 'invalid') {
      const e = new Date(r.issue_date); e.setMonth(e.getMonth() + def.maxAgeMonths);
      const left = Math.ceil((e - Date.now()) / 864e5);
      if (left <= 30) expiring.push({ doc: r.doc_type, days: left });
    }
  });
  const total = Object.keys(docs.DOC_TYPES).length;
  res.json({
    types: total, uploaded: best.length, valid: count('valid'), review: count('review'), invalid: count('invalid'), duplicates: best.filter(r => /ERR_FILE_DUP/.test(r.reason || '')).length,
    nameChecks: { match: names.filter(r => r.name_match === 'match').length, mismatch: names.filter(r => r.name_match === 'mismatch').length },
    expiring, score: best.length ? Math.round((count('valid') / best.length) * 100) : 0, profileName: req.user.name, filesStored: rows.filter(r => r.file_path).length
  });
});

/* ============================ ASSISTANT ============================ */
const LTXT = {
  en: {
    greet: 'Hello! I can help with government schemes, the documents you need, how to apply, and your legal rights. Try: "schemes for farmers" or "documents for MYSY".',
    none: 'I could not find a matching scheme. Try words like farmer, student, scholarship, health, housing, pension, loan, women, or ask about a legal topic such as salary, consumer refund or cyber fraud.',
    best: (n, cat, lv, ben) => `The best match is "${n}" (${cat}, ${lv}). ${ben}`,
    also: 'Also relevant:', docsFor: (n, d) => `Documents needed for "${n}": ${d}. You can check them in Verify Documents on the scheme page.`,
    apply: (n, st) => `How to apply for "${n}": ${st}`, helpline: (n, h) => `Helpline for "${n}": ${h}`,
    elig: (n, s) => `For "${n}", your status is: ${s}.`, st: { eligible: 'You appear eligible', potential: 'You may be eligible – check the criteria', not_yet: 'Not eligible with your current profile', unknown: 'Log in and complete your profile to check', upcoming: 'Not open yet' },
    profileHint: 'Complete your profile so I can check eligibility for you.', central: 'Central', gujarat: 'Gujarat', legal: (a, s, st, w) => `${a}. ${s} Next step: ${st} (${w})`
  },
  hi: {
    greet: 'नमस्ते! मैं सरकारी योजनाओं, ज़रूरी दस्तावेज़ों, आवेदन की प्रक्रिया और आपके कानूनी अधिकारों में मदद कर सकता हूँ। पूछिए: “किसानों के लिए योजनाएँ” या “एमवाईएसवाई के दस्तावेज़”।',
    none: 'कोई मिलती-जुलती योजना नहीं मिली। किसान, विद्यार्थी, छात्रवृत्ति, स्वास्थ्य, आवास, पेंशन, ऋण, महिला जैसे शब्द आज़माएँ, या वेतन, उपभोक्ता रिफंड, साइबर ठगी जैसा कानूनी विषय पूछें।',
    best: (n, cat, lv, ben) => `सबसे उपयुक्त योजना “${n}” है (${cat}, ${lv})। ${ben}`,
    also: 'अन्य संबंधित:', docsFor: (n, d) => `“${n}” के लिए ज़रूरी दस्तावेज़: ${d}। योजना पेज पर ‘दस्तावेज़ जाँचें’ से इन्हें जाँच सकते हैं।`,
    apply: (n, st) => `“${n}” के लिए आवेदन कैसे करें: ${st}`, helpline: (n, h) => `“${n}” की हेल्पलाइन: ${h}`,
    elig: (n, s) => `“${n}” के लिए आपकी स्थिति: ${s}।`, st: { eligible: 'आप पात्र प्रतीत होते हैं', potential: 'आप पात्र हो सकते हैं – मानदंड देखें', not_yet: 'आपकी वर्तमान प्रोफ़ाइल के अनुसार पात्र नहीं', unknown: 'जाँच के लिए लॉग इन करें और प्रोफ़ाइल पूरी करें', upcoming: 'अभी शुरू नहीं हुई' },
    profileHint: 'पात्रता जाँचने के लिए अपनी प्रोफ़ाइल पूरी करें।', central: 'केंद्र', gujarat: 'गुजरात', legal: (a, s, st, w) => `${a}। ${s} अगला कदम: ${st} (${w})`
  },
  gu: {
    greet: 'નમસ્તે! હું સરકારી યોજનાઓ, જરૂરી દસ્તાવેજો, અરજી પ્રક્રિયા અને તમારા કાનૂની અધિકારોમાં મદદ કરી શકું છું. પૂછો: “ખેડૂતો માટે યોજનાઓ” અથવા “એમવાયએસવાયના દસ્તાવેજો”.',
    none: 'કોઈ મળતી યોજના મળી નહીં. ખેડૂત, વિદ્યાર્થી, શિષ્યવૃત્તિ, આરોગ્ય, આવાસ, પેન્શન, લોન, મહિલા જેવા શબ્દો અજમાવો, અથવા પગાર, ગ્રાહક રિફંડ, સાયબર છેતરપિંડી જેવો કાનૂની વિષય પૂછો.',
    best: (n, cat, lv, ben) => `સૌથી યોગ્ય યોજના “${n}” છે (${cat}, ${lv}). ${ben}`,
    also: 'અન્ય સંબંધિત:', docsFor: (n, d) => `“${n}” માટે જરૂરી દસ્તાવેજો: ${d}. યોજના પેજ પર ‘દસ્તાવેજ ચકાસો’ થી તપાસી શકો છો.`,
    apply: (n, st) => `“${n}” માટે અરજી કેવી રીતે કરવી: ${st}`, helpline: (n, h) => `“${n}”ની હેલ્પલાઇન: ${h}`,
    elig: (n, s) => `“${n}” માટે તમારી સ્થિતિ: ${s}.`, st: { eligible: 'તમે પાત્ર જણાઓ છો', potential: 'તમે પાત્ર હોઈ શકો – માપદંડ જુઓ', not_yet: 'તમારી હાલની પ્રોફાઇલ મુજબ પાત્ર નથી', unknown: 'તપાસ માટે લૉગ ઇન કરી પ્રોફાઇલ પૂર્ણ કરો', upcoming: 'હજુ શરૂ થઈ નથી' },
    profileHint: 'પાત્રતા તપાસવા તમારી પ્રોફાઇલ પૂર્ણ કરો.', central: 'કેન્દ્ર', gujarat: 'ગુજરાત', legal: (a, s, st, w) => `${a}. ${s} આગળનું પગલું: ${st} (${w})`
  }
};
const CAT = { hi: { Agriculture: 'कृषि', Education: 'शिक्षा', Health: 'स्वास्थ्य', Housing: 'आवास', 'Women & Child': 'महिला एवं बाल', Employment: 'रोज़गार', Disability: 'दिव्यांगता', Welfare: 'कल्याण', Energy: 'ऊर्जा' }, gu: { Agriculture: 'કૃષિ', Education: 'શિક્ષણ', Health: 'આરોગ્ય', Housing: 'આવાસ', 'Women & Child': 'મહિલા અને બાળ', Employment: 'રોજગાર', Disability: 'દિવ્યાંગતા', Welfare: 'કલ્યાણ', Energy: 'ઊર્જા' } };
const catName = (c, lang) => (CAT[lang] && CAT[lang][c]) || c;

const INTENT = {
  docs: /(document|paper|proof|certificate|दस्तावेज|कागज|प्रमाण|દસ્તાવેજ|કાગળ|પુરાવ)/i,
  apply: /(apply|application|register|how to|process|आवेदन|अप्लाई|कैसे|પ્રક્રિયા|અરજી|કેવી રીતે)/i,
  elig: /(eligib|qualify|am i|for me|पात्र|योग्य|मेरे लिए|પાત્ર|મારા માટે|લાયક)/i,
  help: /(helpline|phone|contact|number|हेल्पलाइन|नंबर|संपर्क|હેલ્પલાઇન|નંબર|સંપર્ક)/i,
  greet: /^(hi|hello|hey|namaste|namaskar|नमस्ते|नमस्कार|નમસ્તે|નમસ્કાર)(?=$|[\s!,.।])/i
};
const KW = [
  [/(farmer|kisan|agricultur|crop|land|khedut|kheti|किसान|खेती|फसल|ખેડૂત|ખેતી|પાક)/i, 'Agriculture'],
  [/(student|scholarship|study|college|school|education|marksheet|विद्यार्थी|छात्र|शिक्षा|पढ़ाई|વિદ્યાર્થી|શિષ્યવૃત્તિ|શિક્ષણ|ભણતર)/i, 'Education'],
  [/(health|hospital|medical|ayushman|treatment|insurance|स्वास्थ्य|इलाज|अस्पताल|आयुष्मान|આરોગ્ય|સારવાર|હોસ્પિટલ|આયુષ્માન)/i, 'Health'],
  [/(house|housing|awas|home|ghar|makaan|आवास|घर|मकान|આવાસ|ઘર|મકાન)/i, 'Housing'],
  [/(women|woman|girl|mahila|daughter|beti|gas|lpg|महिला|बेटी|कन्या|गैस|મહિલા|દીકરી|ગેસ)/i, 'Women & Child'],
  [/(loan|business|mudra|startup|job|employment|skill|vendor|rojgar|लोन|व्यापार|रोज़गार|रोजगार|कौशल|લોન|વેપાર|રોજગાર|કૌશલ્ય)/i, 'Employment'],
  [/(disab|divyang|udid|handicap|दिव्यांग|અપંગ|દિવ્યાંગ)/i, 'Disability'],
  [/(pension|old age|senior|elderly|vridh|पेंशन|बुजुर्ग|वृद्ध|પેન્શન|વૃદ્ધ|વડીલ)/i, 'Welfare'],
  [/(solar|electricity|bijli|surya|सोलर|बिजली|सूर्य|સોલર|વીજળી|સૂર્ય)/i, 'Energy']
];
function retrieveSchemes(q) {
  const toks = q.toLowerCase().split(/[\s,?.!/"“”]+/).filter(w => w.length > 2);
  const cats = KW.filter(([re]) => re.test(q)).map(k => k[1]);
  const gj = /(gujarat|guj|ગુજરાત|गुजरात)/i.test(q);
  return SCHEMES.schemes.map(s => {
    let score = 0;
    const names = [s.name, ...LANGS.slice(1).map(l => I18N[l] && I18N[l].schemes[s.id] && I18N[l].schemes[s.id].name)].filter(Boolean).join(' ').toLowerCase();
    const hay = (names + ' ' + s.id + ' ' + s.description + ' ' + s.category).toLowerCase();
    toks.forEach(t => { if (names.includes(t) || s.id.includes(t)) score += 5; else if (hay.includes(t)) score += 1; });
    if (cats.includes(s.category)) score += 6;
    if (gj && s.level === 'gujarat') score += 3;
    if (s.status === 'upcoming') score -= 2;
    return { s, score };
  }).filter(x => x.score > 2).sort((a, b) => b.score - a.score).slice(0, 3).map(x => x.s);
}
function retrieveLegal(q) {
  const lower = q.toLowerCase();
  return LEGAL.topics.map(t => ({ t, score: t.keywords.toLowerCase().split(/\s+/).filter(k => k.length > 2 && lower.includes(k)).length })).filter(x => x.score > 0).sort((a, b) => b.score - a.score)[0]?.t || null;
}
function localAnswer(q, lang, mode, user) {
  const T = LTXT[lang];
  if (INTENT.greet.test(q.trim()) && q.trim().split(/\s+/).length <= 3) return { reply: T.greet, schemes: [] };
  const legal = retrieveLegal(q);
  let hits = retrieveSchemes(q);
  if (mode === 'legal' || (legal && (!hits.length || /(law|legal|right|court|police|complain|कानून|अधिकार|शिकायत|કાયદો|અધિકાર|ફરિયાદ)/i.test(q)))) {
    if (legal) { const L = legal[lang] || legal.en; return { reply: T.legal(L.act, L.summary, L.step, L.where), schemes: [], legal: legal.id }; }
    if (mode === 'legal') return { reply: T.none, schemes: [] };
  }
  if (!hits.length) return { reply: T.none, schemes: [] };
  const s = localizeScheme(hits[0], lang);
  const lv = hits[0].level === 'gujarat' ? T.gujarat : T.central;
  const docNames = (hits[0].documents || []).map(k => (docs.DOC_TYPES[k] || { label: k }).label).join(', ');
  let reply;
  if (INTENT.docs.test(q) && docNames) reply = T.docsFor(s.name, docNames);
  else if (INTENT.help.test(q) && s.helpline) reply = T.helpline(s.name, s.helpline);
  else if (INTENT.apply.test(q) && (s.apply || []).length) reply = T.apply(s.name, s.apply.join(' → '));
  else if (INTENT.elig.test(q)) {
    if (!user) reply = T.elig(s.name, T.st.unknown);
    else { const e = evaluateEligibility(publicUser(user), hits[0]); reply = T.elig(s.name, T.st[e.status] || T.st.potential) + (user.onboarded ? '' : ' ' + T.profileHint); }
  } else {
    const ben = String((s.benefits || [s.description])[0]).replace(/[.।\s]+$/, '') + (lang === 'en' ? '.' : lang === 'hi' ? '।' : '.');
    reply = T.best(s.name, catName(s.category, lang), lv, ben);
    if (hits.length > 1) reply += ' ' + T.also + ' ' + hits.slice(1).map(h => localizeScheme(h, lang).name).join(', ') + '.';
  }
  return { reply, schemes: hits.map(h => h.id) };
}

async function llmAnswer(q, lang, mode, history, user, facts) {
  const langName = { en: 'English', hi: 'Hindi', gu: 'Gujarati' }[lang];
  const profile = user ? `User profile: age ${user.age ?? 'unknown'}, gender ${user.gender ?? 'unknown'}, state ${user.state ?? 'unknown'}, occupation ${user.occupation ?? 'unknown'}, income ${user.annual_income ?? 'unknown'}.` : 'User is not logged in.';
  const system = `You are the assistant of Citizen Assist India, helping citizens with Indian government schemes, required documents and legal rights. Reply in ${langName} only, in at most 90 words, in plain spoken sentences with no markdown. Use ONLY the facts below; if they do not cover the question, say you are not sure and point to the official portal. Never invent amounts, dates or phone numbers. ${mode === 'legal' ? 'This is educational legal information, not legal advice; mention that a licensed advocate or the District Legal Services Authority can help.' : ''}\n${profile}\nFACTS:\n${facts || '(none matched)'}`;
  const msgs = [...history.slice(-6).map(m => ({ role: m.role === 'user' ? 'user' : 'assistant', content: String(m.text || '').slice(0, 500) })), { role: 'user', content: q }];
  while (msgs.length && msgs[0].role !== 'user') msgs.shift();
  if (process.env.ANTHROPIC_API_KEY) {
    const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), 15000);
    try {
      const r = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST', signal: ctl.signal,
        headers: { 'content-type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({ model: process.env.CLAUDE_MODEL || 'claude-sonnet-5-5', max_tokens: 400, system, messages: msgs })
      });
      const j = await r.json();
      const t = (j.content || []).map(c => c.text || '').join('').trim();
      if (t) return t;
    } catch (e) { console.error('LLM error:', e.message); } finally { clearTimeout(tm); }
  }
  return null;
}

app.get('/api/chat/history', auth, (req, res) => {
  const mode = req.query.mode === 'legal' ? 'legal' : 'general';
  const rows = db.prepare('SELECT role, message, source, created_at FROM chat_history WHERE user_id=? AND source IN (?,?) ORDER BY id DESC LIMIT 30').all(req.user.id, mode, mode + ':ai').reverse();
  res.json({ messages: rows.map(r => ({ role: r.role, text: r.message })) });
});
app.post('/api/chat', chatLimiter, authOptional, async (req, res) => {
  try {
    const q = String((req.body && req.body.message) || '').slice(0, 600).trim();
    const lang = getLang(req);
    const mode = req.body.mode === 'legal' ? 'legal' : 'general';
    if (!q) return res.json({ reply: LTXT[lang].greet, schemes: [] });
    const history = Array.isArray(req.body.history) ? req.body.history.slice(-8) : [];
    const local = localAnswer(q, lang, mode, req.user);
    let reply = local.reply, source = 'local';
    if (process.env.ANTHROPIC_API_KEY) {
      const hits = retrieveSchemes(q).map(s => localizeScheme(s, lang));
      const legal = mode === 'legal' || retrieveLegal(q) ? retrieveLegal(q) : null;
      const facts = hits.map(s => `• ${s.name} (${s.level}, ${s.category}) – ${s.description} Benefits: ${(s.benefits || []).join('; ')}. Eligibility: ${(s.eligibility || []).join('; ')}. Documents: ${(s.documents || []).map(d => (docs.DOC_TYPES[d] || { label: d }).label).join(', ')}. Apply: ${(s.apply || []).join(' → ')}. Link: ${s.link}. Helpline: ${s.helpline || 'n/a'}`).join('\n') +
        (legal ? `\n• ${(legal[lang] || legal.en).act}: ${(legal[lang] || legal.en).summary} Next step: ${(legal[lang] || legal.en).step} (${(legal[lang] || legal.en).where})` : '');
      const t = await llmAnswer(q, lang, mode, history, req.user, facts);
      if (t) { reply = t; source = 'llm'; }
    }
    if (req.user) {
      const ins = db.prepare('INSERT INTO chat_history(user_id,role,message,source) VALUES(?,?,?,?)');
      ins.run(req.user.id, 'user', q, mode); ins.run(req.user.id, 'ai', reply, mode + ':ai');
      db.prepare('DELETE FROM chat_history WHERE user_id=? AND id NOT IN (SELECT id FROM chat_history WHERE user_id=? ORDER BY id DESC LIMIT 200)').run(req.user.id, req.user.id);
    }
    res.json({ reply, source, schemes: local.schemes || [], legal: local.legal || null });
  } catch (e) { console.error(e); fail(res, 500, 'ERR_SERVER'); }
});

/* ============================ ADMIN ============================ */
app.get('/api/admin/stats', adminOnly, (req, res) => {
  const c = sql => db.prepare(sql).get().c;
  res.json({
    users: c('SELECT COUNT(*) c FROM users WHERE verified=1'), schemes: SCHEMES.schemes.length, documentsChecked: c('SELECT COUNT(*) c FROM documents'),
    documentsValid: c("SELECT COUNT(*) c FROM documents WHERE status='valid'"), questions: c("SELECT COUNT(*) c FROM chat_history WHERE role='user'"),
    otp: { email: otp.smtpOn, sms: otp.smsOn, provider: otp.smsProvider || null }, ocr: (() => { try { require.resolve('tesseract.js'); return true; } catch (e) { return false; } })(),
    pdfText: (() => { try { require.resolve('pdf-parse'); return true; } catch (e) { return false; } })(), llm: !!process.env.ANTHROPIC_API_KEY, production: PROD
  });
});
app.get('/api/admin/schemes', adminOnly, (req, res) => res.json({ schemes: SCHEMES.schemes, updated: SCHEMES.updated }));
const cleanScheme = (b, old = {}) => {
  const arr = v => (Array.isArray(v) ? v : String(v || '').split('\n')).map(x => String(x).trim()).filter(Boolean);
  const s = { ...old };
  s.name = String(b.name || old.name || '').trim(); s.ministry = String(b.ministry || old.ministry || '').trim();
  s.level = b.level === 'gujarat' ? 'gujarat' : (b.level === 'central' ? 'central' : old.level || 'central');
  s.category = String(b.category || old.category || 'Welfare').trim();
  s.status = ['ongoing', 'new', 'upcoming'].includes(b.status) ? b.status : (old.status || 'ongoing');
  s.description = String(b.description || old.description || '').trim();
  s.benefits = b.benefits !== undefined ? arr(b.benefits) : (old.benefits || []);
  s.eligibility = b.eligibility !== undefined ? arr(b.eligibility) : (old.eligibility || []);
  s.apply = b.apply !== undefined ? arr(b.apply) : (old.apply || []);
  s.documents = b.documents !== undefined ? arr(b.documents).filter(d => docs.DOC_TYPES[d]) : (old.documents || ['aadhaar', 'bank']);
  s.link = /^https?:\/\//.test(b.link || '') ? b.link : (old.link || 'https://www.india.gov.in');
  if (b.helpline !== undefined) s.helpline = String(b.helpline).trim();
  if (b.note !== undefined) s.note = String(b.note).trim();
  s.launched = b.launched || old.launched || new Date().toISOString().slice(0, 10);
  if (old.id) s.edited = true;
  return s;
};
app.post('/api/admin/schemes', adminOnly, (req, res) => {
  const s = cleanScheme(req.body || {});
  if (!s.name || !s.description) return fail(res, 400, 'ERR_SCHEME_FIELDS');
  s.id = String(req.body.id || s.name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
  if (SCHEMES.schemes.some(x => x.id === s.id)) return fail(res, 409, 'ERR_EXISTS');
  SCHEMES.schemes.unshift(s); SCHEMES.updated = new Date().toISOString().slice(0, 10); saveSchemes();
  res.json({ ok: true, scheme: s });
});
app.put('/api/admin/schemes/:id', adminOnly, (req, res) => {
  const i = SCHEMES.schemes.findIndex(x => x.id === req.params.id);
  if (i < 0) return fail(res, 404, 'ERR_NOT_FOUND');
  SCHEMES.schemes[i] = cleanScheme(req.body || {}, SCHEMES.schemes[i]); SCHEMES.updated = new Date().toISOString().slice(0, 10); saveSchemes();
  res.json({ ok: true, scheme: SCHEMES.schemes[i] });
});
app.delete('/api/admin/schemes/:id', adminOnly, (req, res) => {
  const n = SCHEMES.schemes.length;
  SCHEMES.schemes = SCHEMES.schemes.filter(x => x.id !== req.params.id);
  if (SCHEMES.schemes.length === n) return fail(res, 404, 'ERR_NOT_FOUND');
  SCHEMES.updated = new Date().toISOString().slice(0, 10); saveSchemes();
  res.json({ ok: true });
});

/* ============================ STATIC ============================ */
app.get('/api/health', (_, res) => res.json({ ok: true, time: new Date().toISOString(), schemes: SCHEMES.schemes.length, otpEmail: otp.smtpOn, otpSms: otp.smsOn }));
app.use('/api', (req, res) => fail(res, 404, 'ERR_NOT_FOUND'));
app.use(express.static(path.join(__dirname, 'public'), {
  setHeaders: (res, p) => { if (/sw\.js$|\.html$/.test(p)) res.setHeader('Cache-Control', 'no-cache'); }
}));
app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
app.use((err, req, res, next) => { console.error(err); fail(res, 500, 'ERR_SERVER'); });

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`\nCitizen Assist India running on http://localhost:${PORT}  (${PROD ? 'production' : 'development'})`);
    console.log(`OTP email: ${otp.smtpOn ? 'ON' : 'off'} | OTP SMS: ${otp.smsOn ? 'ON (' + otp.smsProvider + ')' : 'off'}${!PROD && !otp.smtpOn && !otp.smsOn ? '  → codes will print in this console (dev mode)' : ''}\n`);
    if (PROD && !otp.smtpOn && !otp.smsOn) console.warn('WARNING: production mode but no SMTP / SMS provider configured – OTP login will be refused.');
  });
}
module.exports = { app, db };
