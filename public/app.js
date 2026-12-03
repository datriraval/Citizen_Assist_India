(function () {
'use strict';
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const TOK = 'cai_token', SETK = 'cai_settings';
const D = window.I18N;
const S = Object.assign({ lang: 'en', theme: 'auto', fontScale: 1, hc: false, voice: false, talk: false, rate: 1 }, JSON.parse(localStorage.getItem(SETK) || '{}'));
if (!localStorage.getItem(SETK)) { const nl = (navigator.language || '').slice(0, 2); if (D[nl]) S.lang = nl; }
let user = null, route = { name: 'landing', arg: null };

/* ---------- i18n ---------- */
const t = (k, p) => { let s = (D[S.lang] && D[S.lang][k]) || D.en[k] || k; if (p) for (const x in p) s = s.split('{' + x + '}').join(p[x]); return s; };
const tOpt = (pre, v) => (D[S.lang][pre + '.' + v] || D.en[pre + '.' + v] || v);
const tDoc = k => D[S.lang]['doc.' + k] || D.en['doc.' + k] || k;
const tDocHint = k => D[S.lang]['dh.' + k] || D.en['dh.' + k] || '';
const errText = (code, p) => (code && (D.en[code] ? t(code, p) : null)) || t('ERR_SERVER');
const LOC = { en: 'en-IN', hi: 'hi-IN', gu: 'gu-IN' };
const fmtDate = d => { try { return new Date(d).toLocaleDateString(LOC[S.lang], { day: '2-digit', month: 'short', year: 'numeric' }); } catch (e) { return d; } };

/* ---------- api ---------- */
async function api(path, o = {}) {
  const h = { 'X-Lang': S.lang, ...(o.headers || {}) };
  const tk = localStorage.getItem(TOK); if (tk) h.Authorization = 'Bearer ' + tk;
  let body = o.body;
  if (body && !(body instanceof FormData)) { h['Content-Type'] = 'application/json'; body = JSON.stringify(body); }
  let r;
  try { r = await fetch(path, { method: o.method || 'GET', headers: h, body }); } catch (e) { throw { code: 'ERR_NETWORK' }; }
  if (o.raw) return r;
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    if (r.status === 401 && tk && j.code === 'ERR_AUTH') { localStorage.removeItem(TOK); user = null; renderNav(); }
    if (r.status === 429 && !j.code) j.code = 'ERR_RATE';
    throw { ...j, status: r.status };
  }
  return j;
}

/* ---------- ui helpers ---------- */
function toast(m, bad) { const d = document.createElement('div'); d.className = 'toast'; if (bad) d.style.background = '#B3261E'; d.textContent = m; d.setAttribute('role', 'status'); document.body.appendChild(d); setTimeout(() => d.remove(), 3200); }
const spinner = '<span class="spin"></span>';
const loadingHtml = () => `<div class="shell section-tight"><div class="empty">${spinner} ${t('c.loading')}</div></div>`;
const errHtml = e => `<div class="shell section-tight"><div class="empty"><b>${esc(errText(e.code, e))}</b><button class="btn btn-outline btn-sm" data-a="retry">${t('c.retry')}</button></div></div>`;
function msg(id, text, kind = 'error') { const el = $('#' + id); if (!el) return; el.innerHTML = text ? `<div class="form-msg show ${kind}" role="alert">${esc(text)}</div>` : ''; }
function busy(btn, on, label) { if (!btn) return; if (on) { btn.dataset.l = btn.innerHTML; btn.disabled = true; btn.innerHTML = spinner + ' ' + (label || ''); } else { btn.disabled = false; if (btn.dataset.l) btn.innerHTML = btn.dataset.l; } }
const initials = n => (n || '?').trim().split(/\s+/).map(x => x[0]).join('').slice(0, 2).toUpperCase() || '?';
const optionsHtml = (pre, list, cur) => `<option value="">—</option>` + list.map(v => `<option value="${esc(v)}" ${v === cur ? 'selected' : ''}>${esc(tOpt(pre, v))}</option>`).join('');
const GENDER = ['Female', 'Male', 'Other', 'Prefer not to say'], OCC = ['Student', 'Farmer', 'Salaried', 'Self-employed', 'Unemployed', 'Other'], EDU = ['Secondary', 'Diploma', 'Undergraduate', 'Postgraduate', 'Other'], CASTE = ['General', 'OBC', 'SC', 'ST', 'Prefer not to say'];
const STATES = ['Gujarat', 'Maharashtra', 'Rajasthan', 'Madhya Pradesh', 'Uttar Pradesh', 'Delhi', 'Karnataka', 'Tamil Nadu', 'Kerala', 'West Bengal', 'Punjab', 'Bihar', 'Other'];
const CATS = ['Education', 'Agriculture', 'Health', 'Housing', 'Women & Child', 'Employment', 'Disability'];
const LOGO = '<img src="logo.png" alt="" width="40" height="40">';

/* ---------- settings / speech ---------- */
function saveSettings(sync = true) {
  localStorage.setItem(SETK, JSON.stringify(S));
  if (sync && user) api('/api/settings', { method: 'PUT', body: { lang: S.lang, theme: S.theme, fontScale: S.fontScale, highContrast: S.hc, voiceAssist: S.voice, talkative: S.talk, speechRate: S.rate } }).catch(() => {});
}
function applySettings() {
  const dark = S.theme === 'dark' || (S.theme === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.documentElement.style.fontSize = (S.fontScale * 100) + '%';
  document.documentElement.lang = S.lang;
  document.body.classList.toggle('hc', !!S.hc);
  $('meta[name=theme-color]')?.setAttribute('content', dark ? '#101623' : '#14294D');
}
let voices = [];
if ('speechSynthesis' in window) { const lv = () => { voices = speechSynthesis.getVoices() || []; }; lv(); speechSynthesis.onvoiceschanged = lv; }
function speak(text, force) {
  if (!('speechSynthesis' in window) || !text || !(force || S.voice)) return;
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(String(text).replace(/https?:\/\/\S+/g, '').replace(/₹/g, ' rupees ').slice(0, 900));
  u.lang = LOC[S.lang]; u.rate = S.rate || 1;
  const v = voices.find(x => x.lang === u.lang) || voices.find(x => x.lang.startsWith(S.lang)); if (v) u.voice = v;
  speechSynthesis.speak(u);
}

/* ---------- nav ---------- */
const MENU = [
  ['nav.explore', [['landing', 'nav.home', '⌂'], ['live', 'nav.live', '◷'], ['schemes', 'nav.schemes', '▦'], ['assistant', 'nav.assistant', '✉'], ['legal', 'nav.legal', '⚖']]],
  ['nav.account', [['dashboard', 'nav.dashboard', '◧'], ['documents', 'nav.documents', '▤'], ['readiness', 'nav.readiness', '✔'], ['notifications', 'nav.notifications', '🔔'], ['profile', 'nav.profile', '☺'], ['settings', 'nav.settings', '⚙']]],
  ['nav.admin', [['admin', 'nav.adminPanel', '▣']]]
];
const PROTECTED = ['dashboard', 'documents', 'readiness', 'notifications', 'profile', 'onboarding'];
let unread = 0;
function renderNav() {
  $('#navMenuPanel').innerHTML = MENU.map(([lab, items]) => `<div class="menu-section-label">${t(lab)}</div>` + items.map(([id, k, ic]) =>
    `<button class="nav-link ${route.name === id ? 'active' : ''}" data-a="go" data-p="${id}"><span class="mi">${ic}</span><span>${t(k)}${id === 'notifications' && unread ? ` <span class="tag tag-saffron" style="padding:1px 7px">${unread}</span>` : ''}</span></button>`).join('')).join('');
  $('#menuLabel').textContent = t('nav.menu');
  $('#langBtnLabel').textContent = S.lang.toUpperCase();
  $$('.lang-opt').forEach(o => o.classList.toggle('active', o.dataset.lang === S.lang));
  $('#navAuthArea').innerHTML = user
    ? `<button class="user-chip" data-a="go" data-p="profile" aria-label="${t('nav.profile')}"><span class="user-avatar-sm">${esc(initials(user.name))}</span><span class="user-name-sm">${esc((user.name || '').split(' ')[0] || '')}</span></button><button class="btn btn-outline btn-sm" data-a="logout">${t('nav.logout')}</button>`
    : `<button class="btn btn-ghost btn-sm" data-a="go" data-p="login">${t('nav.login')}</button><button class="btn btn-saffron btn-sm" data-a="go" data-p="register">${t('nav.start')}</button>`;
  $('#footLine').textContent = t('foot.line'); $('#footNote').textContent = t('foot.note');
  $('#vaFab')?.setAttribute('aria-label', t('asst.open'));
}
function tickClock() {
  const n = new Date();
  const s = n.toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', hour12: false }) + ' IST';
  $('#navClock').textContent = s; const b = $('#liveClockBig'); if (b) b.textContent = fmtDate(n) + ' · ' + s;
}

/* ---------- router ---------- */
const VIEWS = {};
async function go(name, arg, push = true) {
  if (PROTECTED.includes(name) && !user) { route = { name: 'login', arg: { next: name, notice: true } }; name = 'login'; arg = route.arg; }
  route = { name, arg };
  if (push) { const h = '#/' + name + (typeof arg === 'string' ? '/' + arg : ''); if (location.hash !== h) history.pushState(null, '', h); }
  closeMenus(); renderNav();
  const main = $('#view'); main.innerHTML = loadingHtml(); window.scrollTo(0, 0);
  try { await (VIEWS[name] || VIEWS.landing)(main, arg); } catch (e) { if (e && e.code) main.innerHTML = errHtml(e); else { console.error(e); main.innerHTML = errHtml({ code: 'ERR_SERVER' }); } }
  applyPageVoice();
}
function fromHash() { const m = location.hash.match(/^#\/([\w-]+)(?:\/([\w-]+))?/); return m ? [m[1], m[2] || null] : ['landing', null]; }
window.addEventListener('popstate', () => { const [n, a] = fromHash(); go(VIEWS[n] ? n : 'landing', a, false); });
function applyPageVoice() { if (S.voice) { const h = $('#view h2'); if (h) speak(h.textContent, true); } }
const refreshCounts = async () => { if (!user) { unread = 0; return; } try { unread = (await api('/api/notifications')).unreadCount; renderNav(); } catch (e) {} };

function closeMenus() { $('#navMenuPanel').classList.remove('open'); $('#menuBtn').classList.remove('open'); $('#menuBackdrop').classList.remove('open'); $('#langPanel').classList.remove('open'); $('#menuBtn').setAttribute('aria-expanded', 'false'); }

/* ---------- scheme card helpers ---------- */
const statusTag = s => {
  const m = { eligible: 'tag-green', potential: 'tag-saffron', not_yet: 'tag-red', upcoming: 'tag-navy' };
  if (s.eligibility_status && s.eligibility_status !== 'unknown') return `<span class="tag ${m[s.eligibility_status]}">${t('st.' + s.eligibility_status)}</span>`;
  return `<span class="tag ${s.status === 'upcoming' ? 'tag-navy' : s.status === 'new' ? 'tag-saffron' : 'tag-green'}">${t('sc.' + s.status)}</span>`;
};
const reasonText = r => errText && (D.en[r.c] ? t(r.c, r.p) : '');
function schemeCard(s) {
  return `<div class="card hoverable scheme-card"><div class="scheme-top"><h4>${esc(s.name)}</h4>${statusTag(s)}</div>
  <div class="meta">${esc(s.ministry)} · ${esc(tOpt('cat', s.category))} · ${t('lvl.' + s.level)}</div>
  <p style="font-size:.86rem;margin:6px 0;line-height:1.45">${esc(s.description.length > 130 ? s.description.slice(0, 130) + '…' : s.description)}</p>
  <div class="doc-row"><span class="muted mb-0">${t('sch.docsN', { n: (s.documents || []).length })}</span><button class="btn btn-outline btn-sm" data-a="scheme" data-id="${esc(s.id)}">${t('sch.details')} →</button></div></div>`;
}

/* ============================ VIEWS ============================ */
VIEWS.landing = async main => {
  let st = { schemes: 30, legal: 12 };
  try { st = await api('/api/public/stats'); } catch (e) {}
  const mods = [['m1', '▦'], ['m2', '▤'], ['m3', '⚖'], ['m4', '✉'], ['m5', '✎'], ['m6', '🔔'], ['m7', '⚿'], ['m8', '◍']];
  main.innerHTML = `<section class="page active"><div class="shell"><div class="hero"><div>
    <div class="eyebrow">${t('hero.eyebrow')}</div>
    <h1>${t('hero.title1')}<br>${t('hero.title2')}</h1><p class="lead">${t('hero.lead')}</p>
    <div class="hero-actions"><button class="btn btn-saffron" data-a="go" data-p="${user ? 'dashboard' : 'register'}">${t('hero.cta1')} →</button><button class="btn btn-outline" data-a="go" data-p="schemes">${t('hero.cta2')}</button><button class="btn btn-primary" data-a="go" data-p="live">${t('hero.cta3')}</button></div>
    <div class="hero-stats"><div><strong>${st.schemes}</strong><span>${t('hero.s1')}</span></div><div><strong>3</strong><span>${t('hero.s2')}</span></div><div><strong>${st.legal}</strong><span>${t('hero.s3')}</span></div></div></div>
    <div class="hero-art"><img src="logo.png" alt="Citizen Assist India"><div class="orbit-chip orbit-1">✓ ${t('hero.c1')}</div><div class="orbit-chip orbit-2">${t('hero.c2')}</div><div class="orbit-chip orbit-3">${t('hero.c3')}</div></div></div></div>
  <div class="shell section"><div class="eyebrow">${t('mod.eyebrow')}</div><h2>${t('mod.title')}</h2>
    <div class="grid grid-4 mt-24">${mods.map(([k, ic]) => `<div class="card hoverable module-card"><div class="icon">${ic}</div><h4>${t('mod.' + k)}</h4><p>${t('mod.' + k + 'd')}</p></div>`).join('')}</div></div>
  <div class="shell section-tight"><h3>${t('aud.title')}</h3><div class="chipbar mt-16">${[1, 2, 3, 4, 5, 6, 7, 8].map(i => `<span class="chip">${t('aud.' + i)}</span>`).join('')}</div></div>
  <div class="shell section-tight"><div class="card" style="background:linear-gradient(120deg,var(--cream-2),var(--paper));display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:16px"><div><h3 style="margin-bottom:4px">${t('cta.title')}</h3><p class="mb-0">${t('cta.sub')}</p></div><button class="btn btn-primary" data-a="go" data-p="${user ? 'dashboard' : 'register'}">${t('cta.btn')} →</button></div></div></section>`;
};

VIEWS.live = async main => {
  main.innerHTML = `<section class="page active"><div class="shell section-tight"><div class="flex-between"><div><div class="eyebrow">${t('live.eyebrow')}</div><h2>${t('live.title')}</h2></div><div class="live-badge"><span class="live-dot"></span><span id="liveClockBig">--</span></div></div>
  <p style="max-width:70ch">${t('live.sub')}</p><div id="liveNote" class="card" style="background:var(--cream-2);border:1px dashed var(--gold)"></div>
  <div class="grid grid-2 mt-24"><div class="live-panel"><div class="live-panel-head"><h3 style="margin:0">${t('live.central')}</h3><span class="tag tag-navy">${t('sch.central')}</span></div><div id="fC">${spinner}</div></div>
  <div class="live-panel"><div class="live-panel-head"><h3 style="margin:0">${t('live.state')}</h3><span class="tag tag-saffron">${t('sch.gujarat')}</span></div><div id="fG">${spinner}</div></div></div>
  <div class="mt-24"><h3>${t('live.laws')}</h3><p class="muted">${t('live.lawsub')}</p><div class="grid grid-2 mt-16" id="lawGrid">${spinner}</div></div></div></section>`;
  tickClock();
  const feed = (arr, el) => { el.innerHTML = arr.length ? arr.map(s => `<div class="live-feed-item"><div class="lf-time">${fmtDate(s.launched)}</div><div class="lf-body"><strong>${esc(s.name)}</strong><span>${esc(s.note || s.description.slice(0, 120) + '…')} — <em>${esc(s.ministry)}</em></span><div class="mt-8"><button class="btn btn-ghost btn-sm" style="padding:2px 0" data-a="scheme" data-id="${esc(s.id)}">${t('live.open')} →</button></div></div></div>`).join('') : `<p class="muted">${t('live.empty')}</p>`; };
  try {
    const [l, g] = await Promise.all([api('/api/live'), api('/api/legal')]);
    $('#liveNote').innerHTML = `<p class="mb-0">${t('live.note', { date: fmtDate(l.updated) })}</p>`;
    feed(l.central, $('#fC')); feed(l.gujarat, $('#fG'));
    $('#lawGrid').innerHTML = g.topics.map(x => `<div class="law-card"><div class="law-meta">${esc(x.cat)}</div><h4>${esc(x.act)}</h4><p class="mb-0" style="font-size:.85rem">${esc(x.summary)}</p></div>`).join('');
  } catch (e) { $('#fC').innerHTML = $('#fG').innerHTML = `<p class="muted">${t('live.loadfail')}</p>`; }
};

/* ---------- AUTH ---------- */
let pend = null, otpTimer = null, webOtpAbort = null;
VIEWS.login = (main, arg) => authView(main, 'login', arg);
VIEWS.register = (main, arg) => authView(main, 'register', arg);
function authView(main, mode, arg) {
  clearInterval(otpTimer); pend = null;
  const isReg = mode === 'register';
  main.innerHTML = `<section class="page active"><div class="auth-wrap"><div class="auth-card" id="authCard" style="max-width:${isReg ? 470 : 420}px">
  <div style="display:flex;align-items:center;gap:10px;margin-bottom:18px">${LOGO}<h3 style="margin:0" id="authTitle">${isReg ? t('auth.register') : t('auth.login')}</h3></div>
  <div id="authMsg">${arg && arg.notice ? `<div class="form-msg show error">${t('auth.need')}</div>` : ''}</div><div id="authBody"></div></div></div></section>`;
  isReg ? showRegister() : showLogin(arg && arg.next);
}
function showLogin(next, tab = 'password') {
  $('#authTitle').textContent = t('auth.login');
  $('#authBody').innerHTML = `<div class="method-tabs"><button class="${tab === 'password' ? 'active' : ''}" data-a="ltab" data-v="password">${t('auth.tabPass')}</button><button class="${tab === 'otp' ? 'active' : ''}" data-a="ltab" data-v="otp">${t('auth.tabOtp')}</button></div>
  <div class="field"><label for="lid">${t('auth.idLabel')}</label><input id="lid" autocomplete="username" inputmode="email" placeholder="${esc(t('auth.idPh'))}"></div>
  ${tab === 'password' ? `<div class="field"><label for="lpw">${t('auth.pass')}</label><input id="lpw" type="password" autocomplete="current-password"></div>
  <div class="check-row" style="justify-content:flex-end"><button class="link-btn" data-a="forgot">${t('auth.forgotLink')}</button></div>
  <button class="btn btn-primary btn-block" id="lgo" data-a="loginPw" data-next="${esc(next || '')}">${t('auth.submit')}</button>`
    : `<button class="btn btn-primary btn-block" id="lgo" data-a="loginOtp" data-next="${esc(next || '')}">${t('auth.sendOtp')} →</button>`}
  <div class="auth-switch">${t('auth.newHere')} <button data-a="go" data-p="register">${t('auth.create')}</button></div>`;
  ['lid', 'lpw'].forEach(id => $('#' + id)?.addEventListener('keydown', e => { if (e.key === 'Enter') $('#lgo').click(); }));
  $('#lid').focus();
}
function showRegister() {
  $('#authBody').innerHTML = `<div class="field"><label for="rn">${t('auth.name')}</label><input id="rn" autocomplete="name" placeholder="${esc(t('auth.namePh'))}"></div>
  <div class="field-row"><div class="field"><label for="re">${t('auth.email')}</label><input id="re" type="email" autocomplete="email" placeholder="you@example.com"></div><div class="field"><label for="rm">${t('auth.mobile')}</label><input id="rm" type="tel" inputmode="numeric" autocomplete="tel" placeholder="${esc(t('auth.mobilePh'))}"></div></div>
  <p class="field-hint" style="margin:-8px 0 12px">${t('auth.contactHint')}</p>
  <div class="field-row"><div class="field"><label for="rp">${t('auth.pass')}</label><input id="rp" type="password" autocomplete="new-password" placeholder="${esc(t('auth.passPh'))}"><div class="pw-meter"><i id="pwm"></i></div></div><div class="field"><label for="rp2">${t('auth.pass2')}</label><input id="rp2" type="password" autocomplete="new-password"></div></div>
  <label class="check-row"><input type="checkbox" id="ra" checked> <span>${t('auth.agree')}</span></label>
  <button class="btn btn-saffron btn-block" id="rgo" data-a="register">${t('auth.create')}</button>
  <div class="auth-switch">${t('auth.have')} <button data-a="go" data-p="login">${t('auth.login')}</button></div>`;
  $('#rp').addEventListener('input', e => { const v = e.target.value; const sc = (v.length >= 8) + /[A-Za-z]/.test(v) + /\d/.test(v) + (/[^A-Za-z0-9]/.test(v) || v.length >= 12); const m = $('#pwm'); m.style.width = sc * 25 + '%'; m.style.background = sc < 3 ? '#B3261E' : sc < 4 ? '#D9720F' : '#1F7A4D'; });
  $('#rn').focus();
}
function showForgot() {
  $('#authTitle').textContent = t('auth.forgot');
  $('#authBody').innerHTML = `<div class="field"><label for="fid">${t('auth.idLabel')}</label><input id="fid" placeholder="${esc(t('auth.idPh'))}"></div><button class="btn btn-primary btn-block" id="fgo" data-a="forgotSend">${t('auth.sendOtp')} →</button><div class="auth-switch"><button data-a="go" data-p="login">← ${t('auth.login')}</button></div>`;
  $('#fid').focus();
}
function otpStep(info, purpose, next) {
  pend = { id: info.identifier, purpose, next, token: Date.now() };
  $('#authTitle').textContent = purpose === 'reset' ? t('auth.forgot') : t('otp.title');
  const via = info.channel === 'email' ? t('otp.via.email') : info.channel === 'sms' ? t('otp.via.sms') : '';
  $('#authBody').innerHTML = `<p class="mb-0" style="font-size:.88rem">${t('otp.sentTo')} ${via}</p><p style="font-weight:700;color:var(--navy);margin-bottom:0">${esc(info.masked || info.identifier)} <button class="link-btn" style="font-size:.78rem;margin-left:6px" data-a="otpChange">${t('otp.change')}</button></p>
  <div class="otp-boxes" id="otpBoxes">${[0, 1, 2, 3, 4, 5].map(i => `<input maxlength="1" inputmode="numeric" autocomplete="${i ? 'off' : 'one-time-code'}" aria-label="${i + 1}">`).join('')}</div>
  <div class="otp-hint">${t('otp.expires', { min: Math.round((info.expiresIn || 300) / 60) })}</div>
  ${purpose === 'reset' ? `<div class="field"><label for="np">${t('otp.newPass')}</label><input id="np" type="password" autocomplete="new-password" placeholder="${esc(t('auth.passPh'))}"></div>` : ''}
  <button class="btn btn-primary btn-block" id="ovf" data-a="otpVerify">${purpose === 'reset' ? t('otp.resetBtn') : t('otp.verify')}</button>
  <div class="otp-timer mt-16"><span id="otpTm"></span> <button class="btn btn-ghost btn-sm" id="otpRs" style="display:none" data-a="otpResend">${t('otp.resend')}</button></div>
  ${info.devOtp ? `<div class="dev-box">${t('otp.dev')}<br><b>${esc(info.devOtp)}</b> <button class="btn btn-saffron btn-sm" data-a="otpFill" data-c="${esc(info.devOtp)}">${t('otp.autofill')}</button></div>` : ''}`;
  const boxes = $$('#otpBoxes input');
  boxes.forEach((b, i) => {
    b.addEventListener('input', () => { b.value = b.value.replace(/\D/g, '').slice(0, 1); b.classList.remove('invalid'); if (b.value && boxes[i + 1]) boxes[i + 1].focus(); if (i === 5 && boxes.every(x => x.value) && purpose !== 'reset') $('#ovf').click(); });
    b.addEventListener('keydown', e => { if (e.key === 'Backspace' && !b.value && boxes[i - 1]) boxes[i - 1].focus(); if (e.key === 'Enter') $('#ovf').click(); });
    b.addEventListener('paste', e => { e.preventDefault(); fillOtp((e.clipboardData.getData('text') || '').replace(/\D/g, '').slice(0, 6)); });
  });
  boxes[0].focus();
  let secs = info.resendIn || 30; clearInterval(otpTimer);
  const upd = () => { const el = $('#otpTm'); if (!el) return clearInterval(otpTimer); if (secs > 0) { el.textContent = `${t('otp.resendIn')} 00:${String(secs).padStart(2, '0')}`; $('#otpRs').style.display = 'none'; } else { el.textContent = ''; $('#otpRs').style.display = 'inline-flex'; clearInterval(otpTimer); } secs--; };
  upd(); otpTimer = setInterval(upd, 1000);
  // Android Chrome: auto-read the SMS code
  if ('OTPCredential' in window && info.channel === 'sms') {
    webOtpAbort?.abort(); webOtpAbort = new AbortController();
    navigator.credentials.get({ otp: { transport: ['sms'] }, signal: webOtpAbort.signal }).then(c => c && fillOtp(c.code)).catch(() => {});
  }
}
function fillOtp(code) { const d = String(code).replace(/\D/g, '').slice(0, 6).split(''); $$('#otpBoxes input').forEach((b, i) => { b.value = d[i] || ''; }); if (d.length === 6 && pend && pend.purpose !== 'reset') $('#ovf')?.click(); else if (d.length === 6) $('#np')?.focus(); }
async function afterAuth(res, next) {
  localStorage.setItem(TOK, res.token); user = res.user; clearInterval(otpTimer); webOtpAbort?.abort();
  if (user.settings && user.settings.lang && D[user.settings.lang]) { Object.assign(S, { lang: user.settings.lang, theme: user.settings.theme || S.theme, fontScale: user.settings.fontScale || S.fontScale, hc: user.settings.highContrast ?? S.hc, voice: user.settings.voiceAssist ?? S.voice, talk: user.settings.talkative ?? S.talk, rate: user.settings.speechRate || S.rate }); saveSettings(false); applySettings(); }
  await refreshCounts();
  toast(t('c.loggedIn')); go(!user.onboarded && !next ? 'onboarding' : (next || 'dashboard'));
}

/* ---------- ONBOARDING ---------- */
VIEWS.onboarding = async main => {
  const u = (await api('/api/me')).user; user = u;
  let step = 1;
  const val = id => $('#' + id)?.value;
  const paint = () => {
    main.innerHTML = `<section class="page active"><div class="shell-narrow section-tight"><div class="eyebrow">${t('ob.eyebrow')}</div><h2>${t('ob.title')}</h2><p>${t('ob.sub')}</p>
    <div class="progress-track">${[1, 2, 3].map(i => `<div class="progress-seg"><i style="width:${i <= step ? 100 : 0}%"></i></div>`).join('')}</div>
    <div class="card"><div id="obMsg"></div>${step === 1 ? `<h4>${t('ob.s1')}</h4>
      <div class="field-row"><div class="field"><label>${t('pf.age')}</label><input id="o_age" type="number" min="0" max="120" value="${u.age ?? ''}"></div><div class="field"><label>${t('pf.gender')}</label><select id="o_gender">${optionsHtml('g', GENDER, u.gender)}</select></div></div>
      <div class="field"><label>${t('pf.income')}</label><input id="o_inc" type="number" min="0" value="${u.annualIncome ?? ''}"></div>`
      : step === 2 ? `<h4>${t('ob.s2')}</h4>
      <div class="field-row"><div class="field"><label>${t('pf.state')}</label><select id="o_state"><option value="">—</option>${STATES.map(s => `<option ${s === u.state ? 'selected' : ''}>${s}</option>`).join('')}</select></div><div class="field"><label>${t('pf.district')}</label><input id="o_dist" value="${esc(u.district || '')}"></div></div>
      <div class="field-row"><div class="field"><label>${t('pf.occ')}</label><select id="o_occ">${optionsHtml('o', OCC, u.occupation)}</select></div><div class="field"><label>${t('pf.edu')}</label><select id="o_edu">${optionsHtml('e', EDU, u.education)}</select></div></div>`
      : `<h4>${t('ob.s3')}</h4><p class="muted">${t('ob.opt')}</p>
      ${[['o_dis', 'ob.dis', u.disabilityStatus], ['o_stu', 'ob.stu', u.studentStatus || u.occupation === 'Student'], ['o_far', 'ob.far', u.farmerStatus || u.occupation === 'Farmer'], ['o_bpl', 'ob.bpl', u.bplStatus]].map(([id, k, c]) => `<label class="status-pill"><input type="checkbox" id="${id}" ${c ? 'checked' : ''}> ${t(k)}</label>`).join('')}
      <div class="field-row mt-16"><div class="field"><label>${t('pf.caste')}</label><select id="o_caste">${optionsHtml('k', CASTE, u.casteCategory)}</select></div><div class="field"><label>${t('ob.land')}</label><input id="o_land" type="number" min="0" step="0.1" value="${u.landHolding || ''}"></div></div>`}
    <div class="step-actions">${step > 1 ? `<button class="btn btn-outline btn-sm" data-a="obBack">← ${t('ob.back')}</button>` : '<span></span>'}<button class="btn ${step === 3 ? 'btn-saffron' : 'btn-primary'} btn-sm" id="obNext" data-a="obNext">${step === 3 ? t('ob.finish') + ' ✓' : t('ob.next') + ' →'}</button></div></div></div></section>`;
  };
  paint();
  VIEWS._ob = {
    back() { step--; paint(); },
    async next() {
      if (step === 1) { const a = val('o_age'); if (a !== '' && !(a >= 0 && a <= 120)) return msg('obMsg', t('ERR_AGE')); Object.assign(u, { age: a === '' ? null : +a, gender: val('o_gender') || null, annualIncome: val('o_inc') === '' ? null : +val('o_inc') }); }
      if (step === 2) Object.assign(u, { state: val('o_state') || null, district: val('o_dist'), occupation: val('o_occ') || null, education: val('o_edu') || null });
      if (step < 3) { step++; return paint(); }
      Object.assign(u, { casteCategory: val('o_caste') || null, landHolding: +val('o_land') || 0, disabilityStatus: $('#o_dis').checked, studentStatus: $('#o_stu').checked, farmerStatus: $('#o_far').checked, bplStatus: $('#o_bpl').checked });
      const b = $('#obNext'); busy(b, true);
      try { const r = await api('/api/profile', { method: 'PUT', body: { ...u, onboarded: true } }); user = r.user; toast(t('pf.saved')); go('dashboard'); } catch (e) { busy(b, false); msg('obMsg', errText(e.code, e)); }
    }
  };
};

/* ---------- DASHBOARD ---------- */
VIEWS.dashboard = async main => {
  const d = await api('/api/dashboard'); user = d.user; unread = d.counts.unread; renderNav();
  const stat = (ic, n, l, bg, p) => `<div class="card hoverable stat-card" ${p ? `data-a="go" data-p="${p}" style="cursor:pointer"` : ''}><div class="stat-icon" style="background:${bg}">${ic}</div><div class="stat-num">${n}</div><div class="stat-label">${l}</div></div>`;
  main.innerHTML = `<section class="page active"><div class="shell section-tight"><div class="welcome-banner"><div><h2>${t('dash.hello', { name: esc((user.name || '').split(' ')[0]) })}</h2><p>${t('dash.profile', { pct: user.completeness })}</p></div><button class="btn btn-saffron" data-a="go" data-p="${user.onboarded ? 'profile' : 'onboarding'}">${t('dash.complete')}</button></div>
  <div class="grid grid-4 mt-24">${stat('✔', d.counts.eligible, t('dash.eligible'), 'rgba(31,122,77,.14)', 'schemes')}${stat('▤', `${d.counts.docsValid}/${d.counts.docsTotal}`, t('dash.docs'), 'rgba(230,138,46,.16)', 'documents')}${stat('★', d.counts.saved, t('dash.saved'), 'rgba(20,41,77,.1)', 'schemes')}${stat('🔔', d.counts.unread, t('dash.unread'), 'rgba(201,162,39,.18)', 'notifications')}</div>
  <div class="grid grid-2 mt-24" style="grid-template-columns:1.4fr .9fr"><div class="card"><div class="flex-between"><h3 style="margin:0">${t('dash.rec')}</h3><button class="btn btn-ghost btn-sm" data-a="go" data-p="schemes">${t('dash.viewall')} →</button></div>
    <div class="grid grid-2 mt-16">${d.recommended.length ? d.recommended.map(s => `<div class="card hoverable scheme-card" style="padding:16px"><div style="display:flex;justify-content:space-between;align-items:center">${statusTag(s)}<span class="muted" style="font-size:.76rem">${t('dash.match', { n: s.matchScore })}</span></div><h4 style="font-size:.94rem">${esc(s.name)}</h4><div class="meta">${esc(tOpt('cat', s.category))} · ${t('lvl.' + s.level)}</div><button class="btn btn-outline btn-sm" data-a="scheme" data-id="${esc(s.id)}">${t('sch.details')} →</button></div>`).join('') : `<p class="muted" style="grid-column:1/-1">${t('dash.norec')}</p>`}</div></div>
  <div class="card"><h3>${t('dash.recent')}</h3>${d.activity.length ? d.activity.map(n => `<div class="activity-item"><div class="activity-dot" style="background:${n.type === 'success' ? 'var(--green)' : n.type === 'warning' ? 'var(--saffron)' : 'var(--navy)'}"></div><div>${esc(notifText(n))}<div class="muted">${fmtDate(n.created_at)}</div></div></div>`).join('') : `<p class="muted">${t('dash.noact')}</p>`}</div></div></div></section>`;
};
const notifText = n => t('n.' + n.code, { ...n.params, doc: n.params && n.params.doc ? tDoc(n.params.doc) : '' });

/* ---------- SCHEMES ---------- */
let schemeFilter = 'All', schemeQuery = '', schemeData = [];
VIEWS.schemes = async main => {
  const r = await api('/api/schemes'); schemeData = r.schemes;
  main.innerHTML = `<section class="page active"><div class="shell section-tight"><div class="eyebrow">${t('sch.eyebrow')}</div><h2>${r.personalised ? t('sch.titleP') : t('sch.title')}</h2>
  ${r.personalised ? '' : `<div class="state-banner"><span>${t('sch.loginHint')}</span><button class="btn btn-saffron btn-sm" data-a="go" data-p="login">${t('nav.login')}</button></div>`}
  <div class="search-bar mt-16"><span style="padding-left:8px">⌕</span><input id="sq" type="search" value="${esc(schemeQuery)}" placeholder="${esc(t('sch.search'))}"><button class="btn btn-primary btn-sm" data-a="sq">${t('sch.btn')}</button></div>
  <div class="filter-row" id="sf"></div><div class="grid grid-3" id="sg"></div></div></section>`;
  $('#sq').addEventListener('input', e => { schemeQuery = e.target.value.trim(); paintSchemes(); });
  paintSchemes();
};
async function paintSchemes() {
  const chips = ['All', ...CATS, 'Gujarat', 'Central', ...(user ? ['Saved'] : [])];
  $('#sf').innerHTML = chips.map(c => `<span class="chip ${schemeFilter === c ? 'active' : ''}" data-a="sfilter" data-v="${c}" role="button" tabindex="0">${c === 'All' ? t('sch.all') : c === 'Gujarat' ? t('sch.gujarat') : c === 'Central' ? t('sch.central') : c === 'Saved' ? t('sch.saved') : t('cat.' + c)}</span>`).join('');
  let list = schemeData;
  if (schemeFilter === 'Gujarat') list = list.filter(s => s.level === 'gujarat'); else if (schemeFilter === 'Central') list = list.filter(s => s.level === 'central');
  else if (schemeFilter === 'Saved') { try { const ids = (await api('/api/saved')).ids; list = list.filter(s => ids.includes(s.id)); } catch (e) { list = []; } }
  else if (schemeFilter !== 'All') list = list.filter(s => s.category === schemeFilter);
  if (schemeQuery) { const q = schemeQuery.toLowerCase(); list = list.filter(s => (s.name + ' ' + s.description + ' ' + s.category + ' ' + s.ministry + ' ' + tOpt('cat', s.category)).toLowerCase().includes(q)); }
  const g = $('#sg'); if (g) g.innerHTML = list.length ? list.map(schemeCard).join('') : `<p class="muted">${t('sch.none')}</p>`;
}

VIEWS.scheme = async (main, id) => {
  const { scheme: s, saved, requiredDocuments: docs } = await api('/api/schemes/' + id);
  let rd = null; if (user && docs.length) { try { rd = await api('/api/readiness/' + id); } catch (e) {} }
  const dsTag = k => { const it = rd && rd.items.find(i => i.key === k); const st = it ? it.status : 'missing'; return `<span class="tag ${st === 'valid' ? 'tag-green' : st === 'review' ? 'tag-saffron' : st === 'invalid' ? 'tag-red' : 'tag-navy'}">${t('ds.' + st)}</span>`; };
  const tabs = [['benefits', 'det.benefits'], ['eligibility', 'det.elig'], ['docs', 'det.docs'], ['apply', 'det.how']];
  main.innerHTML = `<section class="page active"><div class="shell section-tight"><button class="btn btn-ghost btn-sm" data-a="go" data-p="schemes">← ${t('det.back')}</button>
  <div class="details-hero mt-16"><div><div style="display:flex;gap:8px;margin-bottom:10px;flex-wrap:wrap">${statusTag(s)}<span class="tag tag-navy">${t('lvl.' + s.level)}</span><span class="tag tag-saffron">${esc(tOpt('cat', s.category))}</span></div><h2 style="margin-bottom:4px">${esc(s.name)}</h2><p class="muted mb-0">${esc(s.ministry)}</p></div>
  <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center"><button class="btn btn-outline btn-sm save-btn ${saved ? 'on' : ''}" data-a="save" data-id="${esc(s.id)}">${saved ? '★ ' + t('det.saved') : '☆ ' + t('det.save')}</button><a class="btn btn-outline btn-sm" href="${esc(s.link)}" target="_blank" rel="noopener noreferrer">${t('det.official')}</a>${docs.length ? `<button class="btn btn-saffron btn-sm" data-a="verify" data-id="${esc(s.id)}">${t('det.verify')} →</button>` : ''}</div></div>
  <div class="why-box"><strong>${t('det.summary')}</strong><p class="mb-0 mt-8">${esc(s.description)}</p>${s.note ? `<p class="mb-0 mt-8" style="color:var(--saffron-deep);font-weight:600">${t('det.update')}: ${esc(s.note)}</p>` : ''}
  ${s.matchReasons && s.matchReasons.length && s.eligibility_status !== 'unknown' ? `<div style="margin-top:12px"><strong style="font-size:.84rem">${t('det.why')}</strong><ul style="margin:6px 0 0 18px;padding:0;font-size:.86rem">${s.matchReasons.map(r => `<li>${esc(reasonText(r))}</li>`).join('')}</ul></div>` : ''}</div>
  <div class="tab-row">${tabs.map(([k, l], i) => `<button class="tab-btn ${i ? '' : 'active'}" data-a="tab" data-tab="${k}">${t(l)}</button>`).join('')}</div>
  <div class="tab-panel active" id="tab-benefits"><ul>${s.benefits.map(x => `<li>${esc(x)}</li>`).join('')}</ul></div>
  <div class="tab-panel" id="tab-eligibility">${s.eligibility.map(x => `<div class="checklist-item">✔ ${esc(x)}</div>`).join('')}</div>
  <div class="tab-panel" id="tab-docs">${docs.length ? docs.map(d => `<div class="checklist-item" style="justify-content:space-between;flex-wrap:wrap"><span><b>${esc(tDoc(d.key))}</b> – <span class="muted">${esc(tDocHint(d.key))}</span></span>${user ? dsTag(d.key) : ''}</div>`).join('') + `<div style="margin-top:18px"><button class="btn btn-saffron" data-a="verify" data-id="${esc(s.id)}">${t('det.verify')} →</button></div>` : `<p class="muted">${t('det.noDocs')}</p>`}</div>
  <div class="tab-panel" id="tab-apply"><ol>${s.apply.map(x => `<li>${esc(x)}</li>`).join('')}</ol>${s.helpline ? `<p><b>${t('det.helpline')}:</b> ${esc(s.helpline)}</p>` : ''}<p><b>${t('det.link')}:</b> <a href="${esc(s.link)}" target="_blank" rel="noopener noreferrer">${esc(s.link)}</a></p></div></div></section>`;
  speak(s.name + '. ' + s.description);
};

/* ---------- DOCUMENT VERIFY ---------- */
const docFields = (d, key, withNum = true) => {
  const f = [];
  if (d.kind === 'number') f.push(`<div class="vfield"><label>${t('v.num')}</label><input class="f-num" autocomplete="off" inputmode="text" placeholder="${esc(tDocHint(key))}"></div>`);
  if (d.kind === 'account') f.push(`<div class="vfield"><label>${t('v.acc')}</label><input class="f-num" inputmode="numeric" autocomplete="off"></div><div class="vfield"><label>${t('v.ifsc')}</label><input class="f-ifsc" autocomplete="off" placeholder="SBIN0001234"></div>`);
  if (d.kind === 'cert') f.push(`<div class="vfield"><label>${t('v.ref')}</label><input class="f-num" autocomplete="off"></div>`);
  if (d.maxAgeMonths) f.push(`<div class="vfield"><label>${t('v.date')}</label><input class="f-date" type="date" max="${new Date().toISOString().slice(0, 10)}"></div>`);
  if (d.kind !== 'photo' || true) f.push(`<div class="vfield" style="flex:2;min-width:220px"><label>${t('v.file')} ${d.imageOnly ? t('v.imgOnly') : d.file === 'req' ? t('v.fileReq') : t('v.fileOpt')}</label><input class="f-file" type="file" accept="${d.imageOnly ? 'image/jpeg,image/png' : 'image/jpeg,image/png,application/pdf'}"></div>`);
  return f.join('');
};
const docBox = (key, d, sid) => `<div class="vdoc card" id="vd-${key}" data-key="${key}" data-sid="${esc(sid)}" style="margin-top:14px"><div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap"><b>${esc(tDoc(key))}</b><span class="v-status tag tag-navy">${t('ds.missing')}</span></div>
  <div class="muted" style="font-size:.82rem;margin:4px 0 8px">${esc(tDocHint(key))}</div><div class="row">${docFields(d, key)}</div>
  <div style="display:flex;gap:10px;align-items:flex-start;flex-wrap:wrap"><button class="btn btn-primary btn-sm" data-a="check" data-key="${key}">${t('v.check')}</button><div class="vres" role="status" style="flex:1;min-width:200px"></div></div></div>`;
VIEWS.verify = async (main, id) => {
  const { scheme: s, requiredDocuments: docs } = await api('/api/schemes/' + id);
  main.innerHTML = `<section class="page active"><div class="shell-narrow section-tight"><button class="btn btn-ghost btn-sm" data-a="scheme" data-id="${esc(s.id)}">← ${t('v.back')} ${esc(s.name)}</button><div class="eyebrow mt-16">${t('v.title')}</div><h2>${esc(s.name)}</h2><p class="muted">${t('v.sub')}</p>
  ${docs.map(d => docBox(d.key, d, s.id)).join('')}<div id="vSum" class="mt-24"></div><button class="btn btn-saffron btn-block mt-16" data-a="summ" data-id="${esc(s.id)}">${t('v.readiness')}</button></div></section>`;
  try { const rd = await api('/api/my-documents'); rd.documents.filter(x => x.scheme_id === s.id).forEach(x => paintDocResult(x.doc_type, { status: x.status, ...x.detail, ref: x.ref }, true)); } catch (e) {}
};
function paintDocResult(key, r, quiet) {
  const box = $('#vd-' + key); if (!box) return;
  box.classList.remove('ok', 'bad', 'review'); box.classList.add(r.status === 'valid' ? 'ok' : r.status === 'review' ? 'review' : 'bad');
  const tag = $('.v-status', box); tag.className = 'v-status tag ' + (r.status === 'valid' ? 'tag-green' : r.status === 'review' ? 'tag-saffron' : 'tag-red'); tag.textContent = t('ds.' + r.status);
  const res = $('.vres', box); res.className = 'vres ' + (r.status === 'valid' ? 'ok' : r.status === 'review' ? 'review' : 'bad');
  const li = a => (a || []).map(x => `<li>${esc(errText(x.c, x.p))}</li>`).join('');
  const head = r.status === 'valid' ? t('v.okMsg', { doc: tDoc(key) }) : r.status === 'review' ? t('v.reviewMsg', { doc: tDoc(key) }) : t('v.badMsg', { doc: tDoc(key) });
  const extra = [];
  if (r.info && r.info.engine) extra.push(t('v.engine.' + r.info.engine));
  if (r.info && r.info.nameMatch === 'match') extra.push(t('v.nameMatch'));
  if (r.info && r.info.numberInDoc === 'full') extra.push(t('v.numberIn'));
  res.innerHTML = `${r.status === 'valid' ? '✔ ' : r.status === 'review' ? '⚠ ' : '✖ '}${esc(head)}<ul>${li(r.problems)}${li(r.warnings)}${li(r.notes)}</ul>${extra.length ? `<div class="muted" style="font-weight:500;font-size:.78rem">${extra.map(esc).join(' · ')}</div>` : ''}`;
  if (!quiet) speak(head + ' ' + (r.problems || []).map(x => errText(x.c, x.p)).join(' '));
}
async function checkDoc(key, btn) {
  const box = $('#vd-' + key); if (!box) return;
  const f = $('.f-file', box)?.files[0];
  if (f && f.size > 10 * 1024 * 1024) { const res = $('.vres', box); res.className = 'vres bad'; res.textContent = t('v.bigFile'); return; }
  const fd = new FormData();
  fd.append('schemeId', box.dataset.sid); fd.append('docType', key);
  fd.append('number', $('.f-num', box)?.value || ''); fd.append('ifsc', $('.f-ifsc', box)?.value || ''); fd.append('issueDate', $('.f-date', box)?.value || '');
  if (f) fd.append('file', f);
  busy(btn, true, t('v.checking'));
  try { const r = await api('/api/verify-document', { method: 'POST', body: fd }); paintDocResult(key, r); }
  catch (e) { const res = $('.vres', box); res.className = 'vres bad'; res.textContent = errText(e.code, e); }
  busy(btn, false);
}
async function summarize(id) {
  const r = await api('/api/readiness/' + id);
  const bad = r.items.filter(i => i.status !== 'valid');
  $('#vSum').innerHTML = r.ready ? `<div class="banner ok"><h4 style="margin-bottom:6px">✔ ${t('v.ready')}</h4><p>${t('v.readyMsg', { n: r.total })}</p><a class="btn btn-primary" href="${esc(r.link)}" target="_blank" rel="noopener noreferrer">${t('v.open')}</a></div>`
    : `<div class="banner bad"><h4 style="margin-bottom:6px">${t('v.notReady')}</h4><p>${t('v.scoreMsg', { valid: r.valid, total: r.total, score: r.score })}</p><b>${t('v.fixes')}</b><ul style="margin:6px 0 0 20px">${bad.map(i => `<li><b>${esc(tDoc(i.key))}</b>: ${i.status === 'missing' ? t('v.missing') : esc([...(i.detail.problems || []), ...(i.detail.warnings || [])].map(x => errText(x.c, x.p)).join(' '))}</li>`).join('')}</ul></div>`;
  speak(r.ready ? t('v.readyMsg', { n: r.total }) : t('v.scoreMsg', { valid: r.valid, total: r.total, score: r.score }));
  $('#vSum').scrollIntoView({ behavior: 'smooth', block: 'center' });
}

/* ---------- VAULT ---------- */
VIEWS.documents = async main => {
  const [{ documents }, { types }] = await Promise.all([api('/api/my-documents'), api('/api/doc-types')]);
  const first = types[0];
  main.innerHTML = `<section class="page active"><div class="shell section-tight"><div class="eyebrow">${t('vault.eyebrow')}</div><div class="flex-between"><h2 style="margin-bottom:0">${t('vault.title')}</h2><span class="tag tag-navy">${t('vault.enc')}</span></div>
  <div class="card mt-16"><h4>${t('vault.add')}</h4><div class="field" style="max-width:340px"><label>${t('vault.type')}</label><select id="vtype">${types.map(x => `<option value="${x.key}">${esc(tDoc(x.key))}</option>`).join('')}</select></div><div id="vform"></div></div>
  <div class="mt-24" id="vlist"></div></div></section>`;
  const types2 = Object.fromEntries(types.map(x => [x.key, x]));
  const showForm = () => { const k = $('#vtype').value; $('#vform').innerHTML = docBox(k, types2[k], 'general'); };
  $('#vtype').addEventListener('change', showForm); showForm();
  paintVault(documents);
};
function paintVault(documents) {
  const el = $('#vlist'); if (!el) return;
  el.innerHTML = documents.length ? documents.map(d => {
    const st = d.status; const probs = [...(d.detail.problems || []), ...(d.detail.warnings || [])].map(x => errText(x.c, x.p));
    return `<div class="doc-row-card" style="flex-wrap:wrap"><div class="doc-icon">▤</div><div class="doc-meta" style="min-width:200px"><strong>${esc(tDoc(d.doc_type))}</strong><span>${esc(d.ref || d.file_name || '')}${d.file_name ? ' · ' + esc(d.file_name) : ''} · ${fmtDate(d.created_at)}${d.scheme_id !== 'general' ? ' · ' + t('vault.for') + ' ' + esc(d.scheme_id) : ''}</span>${probs.length ? `<span style="display:block;color:${st === 'invalid' ? '#B3261E' : 'var(--saffron-deep)'}">${esc(probs[0])}</span>` : ''}</div>
    <span class="tag ${st === 'valid' ? 'tag-green' : st === 'review' ? 'tag-saffron' : 'tag-red'}">${t('ds.' + st)}</span>
    <div class="doc-actions">${d.hasFile ? `<button class="icon-btn" title="${t('vault.view')}" data-a="dview" data-id="${d.id}">👁</button><button class="icon-btn" title="${t('vault.dl')}" data-a="ddl" data-id="${d.id}">⬇</button>` : ''}<button class="icon-btn" title="${t('vault.del')}" data-a="ddel" data-id="${d.id}">🗑</button></div></div>`;
  }).join('') : `<div class="card empty"><b>${t('vault.empty')}</b>${t('vault.emptyd')}</div>`;
}
async function fileOpen(id, dl) {
  try { const r = await api(`/api/my-documents/${id}/file${dl ? '?download=1' : ''}`, { raw: true }); if (!r.ok) throw { code: 'ERR_NOT_FOUND' }; const b = await r.blob(); const u = URL.createObjectURL(b);
    if (dl) { const a = document.createElement('a'); a.href = u; a.download = (r.headers.get('content-disposition') || '').match(/filename="([^"]+)"/)?.[1] || 'document'; a.click(); } else window.open(u, '_blank', 'noopener'); setTimeout(() => URL.revokeObjectURL(u), 60000);
  } catch (e) { toast(errText(e.code), true); }
}

/* ---------- READINESS ---------- */
VIEWS.readiness = async main => {
  const r = await api('/api/readiness');
  const circ = 452, off = circ - circ * r.score / 100;
  const sug = [];
  if (!r.uploaded) sug.push(t('rd.s0'));
  if (r.review) sug.push(t('rd.s1', { n: r.review })); if (r.invalid) sug.push(t('rd.s2', { n: r.invalid }));
  r.expiring.forEach(x => sug.push(t('rd.s3', { doc: tDoc(x.doc) })));
  if (!sug.length) sug.push(t('rd.s4'));
  main.innerHTML = `<section class="page active"><div class="shell section-tight"><div class="eyebrow">${t('rd.eyebrow')}</div><h2>${t('rd.title')}</h2><p>${t('rd.sub')}</p>
  <div class="card"><div class="gauge-wrap"><div class="gauge"><svg width="170" height="170"><circle cx="85" cy="85" r="72" fill="none" stroke="var(--line)" stroke-width="14"/><circle cx="85" cy="85" r="72" fill="none" stroke="url(#gg)" stroke-width="14" stroke-linecap="round" stroke-dasharray="${circ}" stroke-dashoffset="${off}"/><defs><linearGradient id="gg" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#E68A2E"/><stop offset="100%" stop-color="#1F7A4D"/></linearGradient></defs></svg><div class="gauge-num"><strong>${r.score}%</strong><span>${t('rd.valid')}</span></div></div>
  <div style="flex:1;min-width:240px"><div class="breakdown-row"><span>${t('rd.uploaded')}</span><strong>${r.uploaded}</strong></div><div class="breakdown-row"><span>${t('rd.valid')}</span><strong style="color:var(--green-deep)">${r.valid}</strong></div><div class="breakdown-row"><span>${t('rd.review')}</span><strong>${r.review}</strong></div><div class="breakdown-row"><span>${t('rd.invalid')}</span><strong style="color:${r.invalid ? '#B3261E' : 'inherit'}">${r.invalid}</strong></div><div class="breakdown-row"><span>${t('rd.dups')}</span><strong>${r.duplicates || t('rd.none')}</strong></div><div class="breakdown-row"><span>${t('rd.expiring')}</span><strong style="color:${r.expiring.length ? '#B3261E' : 'inherit'}">${r.expiring.length || t('rd.none')}</strong></div></div></div></div>
  <div class="grid grid-2 mt-24"><div class="card"><h3>${t('rd.sug')}</h3>${sug.map(x => `<div class="suggestion-item">💡 ${esc(x)}</div>`).join('')}<button class="btn btn-outline btn-sm mt-8" data-a="go" data-p="documents">${t('rd.go')} →</button></div>
  <div class="card"><h3>${t('rd.cons')}</h3><p class="muted">${t('rd.consd')}</p><div class="kv"><span>${t('rd.profileName')}</span><b>${esc(r.profileName || '—')}</b></div>
  ${r.nameChecks.match + r.nameChecks.mismatch ? `${r.nameChecks.match ? `<span class="tag tag-green mt-8">✔ ${t('rd.matched', { n: r.nameChecks.match })}</span><br>` : ''}${r.nameChecks.mismatch ? `<span class="tag tag-saffron mt-8">⚠ ${t('rd.mismatch', { n: r.nameChecks.mismatch })}</span>` : ''}` : `<p class="muted">${t('rd.nodata')}</p>`}</div></div></div></section>`;
  speak(t('rd.title') + ' ' + r.score + '%');
};

/* ---------- NOTIFICATIONS ---------- */
VIEWS.notifications = async main => {
  const r = await api('/api/notifications'); unread = r.unreadCount; renderNav();
  const prefs = Object.assign({ newScheme: true, deadlines: true, expiry: true }, (user.settings || {}).notifPrefs || {});
  main.innerHTML = `<section class="page active"><div class="shell section-tight"><div class="flex-between"><h2 style="margin-bottom:0">${t('ntf.title')}</h2><button class="btn btn-outline btn-sm" data-a="readall">${t('ntf.markall')}</button></div>
  <div class="mt-24">${r.notifications.length ? r.notifications.map(n => `<div class="notif-item ${n.is_read ? '' : 'unread'}" ${n.link ? `data-a="nlink" data-l="${esc(n.link)}" style="cursor:pointer"` : ''}><div class="n-icon" style="background:${n.type === 'success' ? 'rgba(31,122,77,.14)' : n.type === 'warning' ? 'rgba(217,114,15,.16)' : 'rgba(20,41,77,.1)'}">${n.type === 'success' ? '✔' : n.type === 'warning' ? '⚠' : 'ℹ'}</div><div style="flex:1">${esc(notifText(n))}<div class="muted" style="font-size:.78rem;margin-top:4px">${n.dynamic ? '' : fmtDate(n.created_at)}</div></div></div>`).join('') : `<div class="card empty">${t('ntf.none')}</div>`}</div>
  <div class="card mt-24"><h3>${t('ntf.prefs')}</h3>${[['newScheme', 'ntf.p1'], ['deadlines', 'ntf.p2'], ['expiry', 'ntf.p3']].map(([k, l]) => `<div class="pref-row"><span>${t(l)}</span><label class="switch"><input type="checkbox" data-a="npref" data-k="${k}" ${prefs[k] ? 'checked' : ''}><i></i></label></div>`).join('')}</div></div></section>`;
};

/* ---------- PROFILE ---------- */
VIEWS.profile = async main => {
  const u = (await api('/api/profile')).profile; user = u;
  main.innerHTML = `<section class="page active"><div class="shell section-tight"><div class="profile-head"><div class="avatar">${esc(initials(u.name))}</div><div><h2 style="margin-bottom:2px">${esc(u.name)}</h2><p class="mb-0 muted">${esc([u.email, u.mobile].filter(Boolean).join(' · '))} · ${[u.district, u.state].filter(Boolean).map(esc).join(', ')}</p></div></div>
  <div class="grid grid-2"><div class="card"><h3>${t('pf.personal')}</h3><div id="pfMsg"></div>
  <div class="field"><label>${t('pf.name')}</label><input id="p_name" value="${esc(u.name)}"></div>
  <div class="field-row"><div class="field"><label>${t('pf.age')}</label><input id="p_age" type="number" min="0" max="120" value="${u.age ?? ''}"></div><div class="field"><label>${t('pf.gender')}</label><select id="p_gender">${optionsHtml('g', GENDER, u.gender)}</select></div></div>
  <div class="field-row"><div class="field"><label>${t('pf.state')}</label><select id="p_state"><option value="">—</option>${STATES.map(s => `<option ${s === u.state ? 'selected' : ''}>${s}</option>`).join('')}</select></div><div class="field"><label>${t('pf.district')}</label><input id="p_dist" value="${esc(u.district || '')}"></div></div>
  <div class="field-row"><div class="field"><label>${t('pf.occ')}</label><select id="p_occ">${optionsHtml('o', OCC, u.occupation)}</select></div><div class="field"><label>${t('pf.edu')}</label><select id="p_edu">${optionsHtml('e', EDU, u.education)}</select></div></div>
  <div class="field-row"><div class="field"><label>${t('pf.income')}</label><input id="p_inc" type="number" min="0" value="${u.annualIncome ?? ''}"></div><div class="field"><label>${t('pf.caste')}</label><select id="p_caste">${optionsHtml('k', CASTE, u.casteCategory)}</select></div></div>
  ${[['p_dis', 'ob.dis', u.disabilityStatus], ['p_stu', 'ob.stu', u.studentStatus], ['p_far', 'ob.far', u.farmerStatus], ['p_bpl', 'ob.bpl', u.bplStatus]].map(([id, k, c]) => `<label class="status-pill"><input type="checkbox" id="${id}" ${c ? 'checked' : ''}> ${t(k)}</label>`).join('')}
  <button class="btn btn-primary btn-sm mt-16" id="psave" data-a="psave">${t('pf.save')}</button></div>
  <div><div class="card" style="margin-bottom:20px"><h3>${t('pf.sec')}</h3><div class="pref-row"><span>${t('pf.2fa')}</span><label class="switch"><input type="checkbox" data-a="twofa" ${u.twofa ? 'checked' : ''}><i></i></label></div>
  <div class="pref-row"><span>${t('pf.revoke')}</span><button class="btn btn-outline btn-sm" data-a="revoke">${t('pf.revoke').split(' ')[0]}</button></div>
  <div class="pref-row"><span>${t('pf.logins')}</span><button class="btn btn-ghost btn-sm" data-a="logins">→</button></div>
  <div class="pref-row"><span>${t('nav.logout')}</span><button class="btn btn-outline btn-sm" data-a="logout">${t('pf.logout')}</button></div></div>
  <div class="danger-zone"><h4 style="color:#B3261E">${t('pf.danger')}</h4><p class="mb-0">${t('pf.dangerd')}</p><div style="display:flex;gap:10px;margin-top:12px;flex-wrap:wrap"><button class="btn btn-outline btn-sm" data-a="export">${t('pf.export')}</button><button class="btn btn-danger btn-sm" data-a="delacct">${t('pf.delete')}</button></div></div></div></div></div></section>`;
};
async function saveProfile() {
  const v = id => $('#' + id).value, c = id => $('#' + id).checked;
  const body = { name: v('p_name'), age: v('p_age'), gender: v('p_gender'), state: v('p_state'), district: v('p_dist'), occupation: v('p_occ'), education: v('p_edu'), annualIncome: v('p_inc'), casteCategory: v('p_caste'), disabilityStatus: c('p_dis'), studentStatus: c('p_stu'), farmerStatus: c('p_far'), bplStatus: c('p_bpl'), onboarded: true };
  const b = $('#psave'); busy(b, true);
  try { const r = await api('/api/profile', { method: 'PUT', body }); user = r.user; renderNav(); toast(t('pf.saved')); speak(t('pf.saved')); } catch (e) { msg('pfMsg', errText(e.code, e)); }
  busy(b, false);
}

/* ---------- SETTINGS ---------- */
VIEWS.settings = main => {
  const seg = (id, opts, cur) => `<div class="seg" id="${id}">${opts.map(([v, l]) => `<button data-a="set" data-k="${id}" data-v="${v}" class="${String(cur) === String(v) ? 'on' : ''}">${l}</button>`).join('')}</div>`;
  const sw = (k, on) => `<label class="switch"><input type="checkbox" data-a="setsw" data-k="${k}" ${on ? 'checked' : ''}><i></i></label>`;
  main.innerHTML = `<section class="page active"><div class="shell-narrow section-tight"><h2>${t('set.title')}</h2><div class="card">
  <div class="s-row"><b>${t('set.lang')}</b>${seg('lang', [['en', 'English'], ['hi', 'हिन्दी'], ['gu', 'ગુજરાતી']], S.lang)}</div>
  <div class="s-row"><b>${t('set.theme')}</b>${seg('theme', [['light', t('set.light')], ['dark', t('set.dark')], ['auto', t('set.auto')]], S.theme)}</div>
  <div class="s-row"><b>${t('set.size')}</b>${seg('fontScale', [[0.9, 'A-'], [1, 'A'], [1.2, 'A+'], [1.4, 'A++']], S.fontScale)}</div>
  <div class="s-row"><b>${t('set.hc')}</b>${sw('hc', S.hc)}</div>
  <div class="s-row"><div><b>${t('set.voice')}</b><small>${t('set.voiced')}</small></div>${sw('voice', S.voice)}</div>
  <div class="s-row"><div><b>${t('set.talk')}</b><small>${t('set.talkd')}</small></div>${sw('talk', S.talk)}</div>
  <div class="s-row"><b>${t('set.rate')}</b>${seg('rate', [[0.8, '0.8×'], [1, '1×'], [1.25, '1.25×']], S.rate)}</div>
  <div class="s-row" style="border:none"><button class="btn btn-outline btn-sm" data-a="vtest">🔊 ${t('set.test')}</button></div></div></div></section>`;
};

/* ---------- CHAT (assistant + legal + floating) ---------- */
function mkChat(log, mode) {
  const hist = [];
  const add = (who, text) => { const d = document.createElement('div'); d.className = 'msg msg-' + who; d.textContent = text; log.appendChild(d); log.scrollTop = log.scrollHeight; return d; };
  return {
    add,
    async history() { if (!user) return; try { const r = await api('/api/chat/history?mode=' + mode); r.messages.forEach(m => { add(m.role === 'user' ? 'user' : 'ai', m.text); hist.push({ role: m.role, text: m.text }); }); } catch (e) {} },
    async ask(q) {
      q = (q || '').trim(); if (!q) return; add('user', q);
      const th = add('ai', t('asst.thinking'));
      try {
        const r = await api('/api/chat', { method: 'POST', body: { message: q, lang: S.lang, mode, history: hist.slice(-6) } });
        th.textContent = r.reply; hist.push({ role: 'user', text: q }, { role: 'ai', text: r.reply });
        if (r.schemes && r.schemes.length) {
          const acts = document.createElement('div'); acts.className = 'acts';
          r.schemes.slice(0, 3).forEach(id => { const b = document.createElement('button'); b.className = 'btn btn-outline btn-sm'; b.dataset.a = 'scheme'; b.dataset.id = id; b.textContent = (schemeData.find(s => s.id === id) || {}).name || id; acts.appendChild(b); });
          th.appendChild(acts);
          if (!schemeData.length) api('/api/schemes').then(x => { schemeData = x.schemes; $$('[data-a=scheme]', acts).forEach(b => { const s = schemeData.find(z => z.id === b.dataset.id); if (s) b.textContent = s.name; }); }).catch(() => {});
        }
        speak(r.reply, S.talk || S.voice);
      } catch (e) { th.textContent = errText(e.code, e) || t('asst.fail'); }
      log.scrollTop = log.scrollHeight;
    }
  };
}
let pageChat = null;
VIEWS.assistant = async main => {
  main.innerHTML = `<section class="page active"><div class="shell section-tight"><div class="eyebrow">${t('asst.eyebrow')}</div><h2>${t('asst.title')}</h2><div class="chat-shell mt-16"><div class="chat-side"><h4>${t('asst.prompts')}</h4>${[1, 2, 3, 4].map(i => `<button class="chat-topic" data-a="ask" data-q="${esc(t('asst.p' + i))}">${t('asst.p' + i)}</button>`).join('')}</div>
  <div class="chat-main"><div class="chat-disclaimer">${t('asst.note')}</div><div class="chat-log" id="clog" aria-live="polite"></div><div class="chat-input-row"><input id="cin" placeholder="${esc(t('asst.ph'))}" aria-label="${esc(t('asst.ph'))}"><button class="btn btn-outline btn-sm" data-a="mic" title="${t('asst.mic')}">🎤</button><button class="btn btn-primary btn-sm" data-a="csend">${t('asst.send')}</button></div></div></div></div></section>`;
  pageChat = mkChat($('#clog'), 'general'); pageChat.mode = 'page';
  await pageChat.history(); if (!$('#clog').children.length) pageChat.add('ai', t('asst.hello'));
  $('#cin').addEventListener('keydown', e => { if (e.key === 'Enter') $('[data-a=csend]').click(); });
};
let legalTopics = [];
VIEWS.legal = async main => {
  const r = await api('/api/legal'); legalTopics = r.topics;
  main.innerHTML = `<section class="page active"><div class="shell section-tight"><div class="eyebrow">${t('leg.eyebrow')}</div><h2>${t('leg.title')}</h2><div class="card" style="background:var(--cream-2);border:1px dashed var(--gold);margin-bottom:20px"><p class="mb-0">${t('leg.disc')}</p></div>
  <div class="chat-shell" style="height:560px"><div class="chat-side"><h4>${t('leg.topics')}</h4>${legalTopics.map(x => `<button class="chat-topic" data-a="ltopic" data-id="${x.id}">${esc(x.cat)}</button>`).join('')}<button class="btn btn-saffron btn-sm" style="width:100%;margin-top:12px" data-a="rti">${t('leg.rti')}</button></div>
  <div class="chat-main"><div class="chat-disclaimer">${t('leg.disc')}</div><div class="chat-log" id="clog"></div><div class="chat-input-row"><input id="cin" placeholder="${esc(t('leg.ph'))}" aria-label="${esc(t('leg.ph'))}"><button class="btn btn-outline btn-sm" data-a="mic" title="${t('asst.mic')}">🎤</button><button class="btn btn-primary btn-sm" data-a="csend">${t('asst.send')}</button></div></div></div></div></section>`;
  pageChat = mkChat($('#clog'), 'legal');
  await pageChat.history(); if (!$('#clog').children.length) pageChat.add('ai', t('leg.pick'));
  $('#cin').addEventListener('keydown', e => { if (e.key === 'Enter') $('[data-a=csend]').click(); });
};
function legalCard(x) {
  const d = document.createElement('div'); d.className = 'msg msg-ai';
  d.innerHTML = `<b>${esc(x.cat)}</b><br><span class="muted">${t('leg.act')}:</span> ${esc(x.act)}<br><br>${esc(x.summary)}<br><br><b>${t('leg.step')}:</b> ${esc(x.step)}<br><b>${t('leg.where')}:</b> ${esc(x.where)}${x.id === 'rti' ? `<div class="acts"><button class="btn btn-saffron btn-sm" data-a="rti">${t('leg.rti')}</button></div>` : ''}`;
  return d;
}
function rtiModal() {
  if (!user) { toast(t('rti.login'), true); return go('login', { next: 'legal', notice: true }); }
  const m = document.createElement('div'); m.className = 'modal'; m.id = 'rtiM';
  m.innerHTML = `<div class="card" role="dialog" aria-modal="true"><div class="flex-between"><h3 style="margin:0">${t('rti.title')}</h3><button class="btn btn-ghost btn-sm" data-a="mclose">✕</button></div><p class="muted" style="font-size:.85rem;margin:8px 0 14px">${t('rti.sub')}</p><div id="rtiMsg"></div>
  <div class="field"><label>${t('rti.dept')}</label><input id="r_d"></div><div class="field"><label>${t('rti.subject')}</label><input id="r_s"></div><div class="field"><label>${t('rti.q')}</label><textarea id="r_q" rows="4"></textarea></div>
  <button class="btn btn-primary btn-block" id="rgen" data-a="rgen">${t('rti.gen')}</button><div id="rtiOut" class="mt-16"></div></div>`;
  document.body.appendChild(m); $('#r_d').focus();
}

/* ---------- ADMIN ---------- */
VIEWS.admin = async main => {
  const key = sessionStorage.getItem('cai_admin');
  if (!key) { main.innerHTML = `<section class="page active"><div class="auth-wrap"><div class="auth-card"><h3>${t('adm.title')}</h3><p class="muted">${t('adm.sub')}</p><div id="admMsg"></div><div class="field"><label>${t('adm.key')}</label><input id="akey" type="password" autocomplete="off"></div><button class="btn btn-primary btn-block" data-a="akey">${t('adm.enter')}</button></div></div></section>`; return; }
  const H = { headers: { 'x-admin-key': key } };
  let st, sc;
  try { [st, sc] = await Promise.all([api('/api/admin/stats', H), api('/api/admin/schemes', H)]); } catch (e) { sessionStorage.removeItem('cai_admin'); toast(errText(e.code), true); return VIEWS.admin(main); }
  const on = v => `<span class="tag ${v ? 'tag-green' : 'tag-red'}">${v ? t('adm.on') : t('adm.off')}</span>`;
  main.innerHTML = `<section class="page active"><div class="shell section-tight"><div class="eyebrow">${t('adm.title')}</div><h2>${t('adm.title')}</h2>
  <div class="grid grid-4">${[['users', 'adm.users'], ['schemes', 'adm.schemes'], ['documentsChecked', 'adm.docs'], ['questions', 'adm.q']].map(([k, l]) => `<div class="card stat-card"><div class="stat-num">${st[k]}</div><div class="stat-label">${t(l)}</div></div>`).join('')}</div>
  <div class="card mt-24"><h3>${t('adm.sys')}</h3><div class="kv"><span>${t('adm.email')}</span>${on(st.otp.email)}</div><div class="kv"><span>${t('adm.sms')}</span>${on(st.otp.sms)}</div><div class="kv"><span>${t('adm.ocr')}</span>${on(st.ocr)}</div><div class="kv"><span>${t('adm.pdf')}</span>${on(st.pdfText)}</div><div class="kv"><span>${t('adm.llm')}</span>${on(st.llm)}</div><div class="kv"><span>${t('adm.mode')}</span><b>${st.production ? t('adm.prod') : t('adm.dev')}</b></div></div>
  <div class="card mt-24"><div class="flex-between"><h3 style="margin:0">${t('adm.manage')}</h3><button class="btn btn-primary btn-sm" data-a="aedit" data-id="">+ ${t('adm.add')}</button></div><p class="muted" style="font-size:.8rem">${t('adm.note')}</p>
  <div style="overflow-x:auto"><table class="admin-table mt-16"><thead><tr><th>${t('adm.th')}</th><th>${t('adm.fLevel')}</th><th>${t('adm.fCat')}</th><th>${t('adm.fStatus')}</th><th></th></tr></thead><tbody>${sc.schemes.map(s => `<tr><td>${esc(s.name)}</td><td>${t('lvl.' + s.level)}</td><td>${esc(tOpt('cat', s.category))}</td><td><span class="tag tag-navy">${esc(s.status)}</span></td><td style="white-space:nowrap"><button class="icon-btn" data-a="aedit" data-id="${esc(s.id)}" title="${t('adm.edit')}">✎</button> <button class="icon-btn" data-a="adel" data-id="${esc(s.id)}" title="${t('adm.del')}">🗑</button></td></tr>`).join('')}</tbody></table></div></div></div></section>`;
  VIEWS._admSchemes = sc.schemes;
};
function schemeModal(id) {
  const s = (VIEWS._admSchemes || []).find(x => x.id === id) || { level: 'central', status: 'ongoing', category: 'Employment', documents: ['aadhaar', 'bank'], benefits: [], eligibility: [], apply: [] };
  const m = document.createElement('div'); m.className = 'modal'; m.id = 'admM'; m.dataset.id = id || '';
  const L = a => esc((a || []).join('\n'));
  m.innerHTML = `<div class="card" role="dialog" aria-modal="true"><div class="flex-between"><h3 style="margin:0">${id ? t('adm.edit') : t('adm.add')}</h3><button class="btn btn-ghost btn-sm" data-a="mclose">✕</button></div><div id="amsg"></div>
  <div class="field mt-16"><label>${t('adm.fName')}</label><input id="a_n" value="${esc(s.name || '')}"></div><div class="field"><label>${t('adm.fMin')}</label><input id="a_m" value="${esc(s.ministry || '')}"></div>
  <div class="field-row"><div class="field"><label>${t('adm.fLevel')}</label><select id="a_l"><option value="central" ${s.level === 'central' ? 'selected' : ''}>${t('lvl.central')}</option><option value="gujarat" ${s.level === 'gujarat' ? 'selected' : ''}>${t('lvl.gujarat')}</option></select></div><div class="field"><label>${t('adm.fCat')}</label><select id="a_c">${[...CATS, 'Welfare', 'Energy'].map(c => `<option value="${c}" ${s.category === c ? 'selected' : ''}>${t('cat.' + c)}</option>`).join('')}</select></div><div class="field"><label>${t('adm.fStatus')}</label><select id="a_s">${['ongoing', 'new', 'upcoming'].map(c => `<option ${s.status === c ? 'selected' : ''}>${c}</option>`).join('')}</select></div></div>
  <div class="field"><label>${t('adm.fDesc')}</label><textarea id="a_d" rows="3">${esc(s.description || '')}</textarea></div>
  <div class="field"><label>${t('adm.fBen')}</label><textarea id="a_b" rows="3">${L(s.benefits)}</textarea></div><div class="field"><label>${t('adm.fEl')}</label><textarea id="a_e" rows="3">${L(s.eligibility)}</textarea></div><div class="field"><label>${t('adm.fAp')}</label><textarea id="a_a" rows="3">${L(s.apply)}</textarea></div>
  <div class="field"><label>${t('adm.fDocs')}</label><textarea id="a_x" rows="2">${L(s.documents)}</textarea><div class="field-hint">aadhaar, pan, voter, bank, income, caste, domicile, marksheet, land, ration, age_proof, disability, vending, elec_bill, photo</div></div>
  <div class="field-row"><div class="field"><label>${t('adm.fLink')}</label><input id="a_k" value="${esc(s.link || 'https://')}"></div><div class="field"><label>${t('adm.fHelp')}</label><input id="a_h" value="${esc(s.helpline || '')}"></div></div>
  <div style="display:flex;gap:10px"><button class="btn btn-primary" data-a="asave">${t('adm.save')}</button><button class="btn btn-outline" data-a="mclose">${t('adm.cancel')}</button></div></div>`;
  document.body.appendChild(m);
}

/* ---------- floating assistant ---------- */
let fab = null, fabChat = null, rec = null, recOn = false;
function buildFab() {
  const b = document.createElement('button'); b.id = 'vaFab'; b.setAttribute('aria-label', t('asst.open'));
  b.innerHTML = '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a8 8 0 0 1-11.6 7.1L3 21l1.9-5.4A8 8 0 1 1 21 12z"/></svg>';
  const p = document.createElement('div'); p.id = 'vaPanel'; p.setAttribute('role', 'dialog');
  p.innerHTML = `<div id="vaHead"><span id="vaTitle"></span><span><button id="vaRead" data-a="vread">🔊</button><button id="vaClose" data-a="vclose">✕</button></span></div><div id="vaLog" aria-live="polite"></div><div id="vaRow"><input id="vaInput"><button id="vaMic" data-a="mic">🎤</button><button data-a="vsend">➤</button></div>`;
  document.body.append(b, p);
  b.addEventListener('click', () => { const open = p.classList.toggle('open'); if (open) { if (!fabChat) { fabChat = mkChat($('#vaLog'), 'general'); fabChat.add('ai', t('asst.hello')); } $('#vaTitle').textContent = t('nav.assistant'); $('#vaInput').placeholder = t('asst.ph'); $('#vaInput').focus(); } });
  $('#vaInput').addEventListener('keydown', e => { if (e.key === 'Enter') { const q = e.target.value; e.target.value = ''; fabChat.ask(q); } });
}
function toggleMic() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) return toast(t('asst.nomic'), true);
  if (recOn) { rec && rec.stop(); return; }
  rec = new SR(); rec.lang = LOC[S.lang]; rec.interimResults = false; recOn = true; $$('[data-a=mic]').forEach(b => b.classList.add('rec')); toast(t('asst.listening'));
  rec.onresult = e => { const q = e.results[0][0].transcript; const pn = $('#vaPanel.open'); if (pn) { fabChat.ask(q); } else if ($('#cin')) { $('#cin').value = ''; pageChat.ask(q); } };
  rec.onend = rec.onerror = () => { recOn = false; $$('[data-a=mic]').forEach(b => b.classList.remove('rec')); };
  speechSynthesis?.cancel(); rec.start();
}

/* ============================ ACTIONS ============================ */
const A = {
  go: el => go(el.dataset.p),
  retry: () => go(route.name, route.arg, false),
  scheme: el => go('scheme', el.dataset.id), verify: el => go('verify', el.dataset.id),
  logout: async () => { localStorage.removeItem(TOK); user = null; unread = 0; sessionStorage.removeItem('cai_admin'); renderNav(); toast(t('c.loggedOut')); go('landing'); },
  ltab: el => showLogin(null, el.dataset.v),
  loginPw: async el => {
    msg('authMsg', '');
    const id = $('#lid').value.trim(), pw = $('#lpw').value;
    if (!id) return msg('authMsg', t('ERR_IDENTIFIER')); if (!pw) return msg('authMsg', t('ERR_PASSWORD_REQUIRED'));
    busy(el, true);
    try { const r = await api('/api/auth/login', { method: 'POST', body: { identifier: id, password: pw } }); if (r.needsOtp) { otpStep(r, 'login', el.dataset.next); } else await afterAuth(r, el.dataset.next); }
    catch (e) { msg('authMsg', errText(e.code, e)); }
    busy(el, false);
  },
  loginOtp: async el => {
    msg('authMsg', ''); const id = $('#lid').value.trim(); if (!id) return msg('authMsg', t('ERR_IDENTIFIER'));
    busy(el, true);
    try { const r = await api('/api/auth/otp/request', { method: 'POST', body: { identifier: id } }); otpStep(r, 'login', el.dataset.next); toast(t('otp.sent')); }
    catch (e) { msg('authMsg', errText(e.code, e)); }
    busy(el, false);
  },
  forgot: () => showForgot(),
  forgotSend: async el => {
    msg('authMsg', ''); const id = $('#fid').value.trim(); if (!id) return msg('authMsg', t('ERR_IDENTIFIER'));
    busy(el, true);
    try { const r = await api('/api/auth/otp/request', { method: 'POST', body: { identifier: id, purpose: 'reset' } }); otpStep(r, 'reset'); toast(t('otp.sent')); }
    catch (e) { msg('authMsg', errText(e.code, e)); }
    busy(el, false);
  },
  register: async el => {
    msg('authMsg', '');
    const name = $('#rn').value.trim(), email = $('#re').value.trim(), mobile = $('#rm').value.trim(), pw = $('#rp').value;
    if (name.length < 2) return msg('authMsg', t('ERR_NAME'));
    if (!email && !mobile) return msg('authMsg', t('ERR_CONTACT'));
    if (pw.length < 8 || !/[A-Za-z]/.test(pw) || !/\d/.test(pw)) return msg('authMsg', t('ERR_PASSWORD'));
    if (pw !== $('#rp2').value) return msg('authMsg', t('auth.pass2') + ' ≠');
    if (!$('#ra').checked) return msg('authMsg', t('auth.agree'));
    busy(el, true);
    try { const r = await api('/api/auth/register', { method: 'POST', body: { name, email, mobile, password: pw } }); otpStep(r, 'register', 'onboarding'); toast(t('otp.sent')); }
    catch (e) { msg('authMsg', errText(e.code, e)); }
    busy(el, false);
  },
  otpChange: () => { clearInterval(otpTimer); route.name === 'register' ? showRegister() : showLogin(); },
  otpFill: el => fillOtp(el.dataset.c),
  otpResend: async el => {
    busy(el, true);
    try { const r = await api('/api/auth/otp/request', { method: 'POST', body: { identifier: pend.id, purpose: pend.purpose === 'reset' ? 'reset' : 'login' } }); otpStep(r, pend.purpose, pend.next); toast(t('otp.sent')); msg('authMsg', ''); }
    catch (e) { msg('authMsg', errText(e.code, e)); busy(el, false); }
  },
  otpVerify: async el => {
    msg('authMsg', ''); const boxes = $$('#otpBoxes input'); const code = boxes.map(b => b.value).join('');
    if (code.length < 6) { boxes.forEach(b => !b.value && b.classList.add('invalid')); return msg('authMsg', t('otp.enter6')); }
    busy(el, true);
    try {
      if (pend.purpose === 'reset') {
        await api('/api/auth/password/reset', { method: 'POST', body: { identifier: pend.id, code, newPassword: $('#np').value } });
        toast(t('otp.resetDone')); route = { name: 'login' }; showLogin(); msg('authMsg', t('otp.resetDone'), 'success');
      } else { const r = await api('/api/auth/otp/verify', { method: 'POST', body: { identifier: pend.id, code } }); await afterAuth(r, pend.next); }
    } catch (e) { busy(el, false); msg('authMsg', errText(e.code, e)); if (pend && pend.purpose !== 'reset' || e.code === 'ERR_OTP_INVALID' || e.code === 'ERR_OTP_EXPIRED') { const bx = $$('#otpBoxes input'); bx.forEach(b => { b.value = ''; b.classList.add('invalid'); }); bx[0] && bx[0].focus(); } }
  },
  obBack: () => VIEWS._ob.back(), obNext: () => VIEWS._ob.next(),
  sq: () => paintSchemes(),
  sfilter: el => { schemeFilter = el.dataset.v; paintSchemes(); },
  tab: el => { $$('.tab-btn').forEach(b => b.classList.toggle('active', b === el)); $$('.tab-panel').forEach(p => p.classList.toggle('active', p.id === 'tab-' + el.dataset.tab)); },
  save: async el => { if (!user) { toast(t('det.loginSave'), true); return go('login', { next: 'scheme', notice: true }); } try { const r = await api('/api/saved/' + el.dataset.id, { method: 'POST' }); el.classList.toggle('on', r.saved); el.textContent = r.saved ? '★ ' + t('det.saved') : '☆ ' + t('det.save'); } catch (e) { toast(errText(e.code), true); } },
  check: el => { if (!user) return go('login', { next: 'documents', notice: true }); return checkDoc(el.dataset.key, el); },
  summ: async el => { if (!user) return go('login', { notice: true }); try { await summarize(el.dataset.id); } catch (e) { toast(errText(e.code), true); } },
  dview: el => fileOpen(el.dataset.id, false), ddl: el => fileOpen(el.dataset.id, true),
  ddel: async el => { if (!confirm(t('vault.delc'))) return; try { await api('/api/my-documents/' + el.dataset.id, { method: 'DELETE' }); toast(t('vault.deleted')); const r = await api('/api/my-documents'); paintVault(r.documents); } catch (e) { toast(errText(e.code), true); } },
  readall: async () => { await api('/api/notifications/read-all', { method: 'POST' }); go('notifications', null, false); },
  nlink: el => { const l = el.dataset.l; if (l.startsWith('scheme:')) go('scheme', l.slice(7)); else go(l); },
  npref: async el => { user.settings = user.settings || {}; user.settings.notifPrefs = { newScheme: true, deadlines: true, expiry: true, ...(user.settings.notifPrefs || {}), [el.dataset.k]: el.checked }; try { await api('/api/settings', { method: 'PUT', body: { notifPrefs: user.settings.notifPrefs } }); } catch (e) {} },
  psave: () => saveProfile(),
  twofa: async el => { try { await api('/api/me/security', { method: 'PUT', body: { twofa: el.checked } }); user.twofa = el.checked; toast(t('pf.saved')); } catch (e) { el.checked = !el.checked; toast(errText(e.code), true); } },
  revoke: async () => { try { const r = await api('/api/me/revoke-sessions', { method: 'POST' }); localStorage.setItem(TOK, r.token); toast(t('pf.revoked')); } catch (e) { toast(errText(e.code), true); } },
  logins: async () => { try { const r = await api('/api/me/logins'); const m = document.createElement('div'); m.className = 'modal'; m.innerHTML = `<div class="card"><div class="flex-between"><h3 style="margin:0">${t('pf.logins')}</h3><button class="btn btn-ghost btn-sm" data-a="mclose">✕</button></div>${r.events.length ? r.events.map(e => `<div class="kv"><span>${fmtDate(e.created_at)} · ${esc(e.method)}</span><span class="muted" style="text-align:right">${esc((e.ua || '').slice(0, 60))}</span></div>`).join('') : `<p class="muted">${t('pf.noLogins')}</p>`}</div>`; document.body.appendChild(m); } catch (e) { toast(errText(e.code), true); } },
  export: async () => { try { const r = await api('/api/me/export', { raw: true }); const b = await r.blob(); const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = 'citizen-assist-my-data.json'; a.click(); } catch (e) { toast(errText(e.code), true); } },
  delacct: async () => { if (!confirm(t('pf.delc'))) return; try { await api('/api/me', { method: 'DELETE' }); localStorage.removeItem(TOK); user = null; renderNav(); go('landing'); } catch (e) { toast(errText(e.code), true); } },
  set: el => { const k = el.dataset.k, v = el.dataset.v; if (k === 'lang') return setLang(v); if (k === 'theme') S.theme = v; if (k === 'fontScale') S.fontScale = +v; if (k === 'rate') S.rate = +v; saveSettings(); applySettings(); $$('#' + k + ' button').forEach(b => b.classList.toggle('on', b.dataset.v === v)); },
  setsw: el => { const k = el.dataset.k; S[k] = el.checked; if (k === 'voice' && el.checked) { S.talk = true; const tk = $('[data-k=talk]'); if (tk) tk.checked = true; } saveSettings(); applySettings(); if (k === 'voice') speak(el.checked ? t('set.voiceOn') : t('set.voiceOff'), true); },
  vtest: () => speak(t('asst.hello'), true),
  ask: el => pageChat && pageChat.ask(el.dataset.q),
  csend: () => { const i = $('#cin'); const q = i.value; i.value = ''; pageChat.ask(q); },
  vsend: () => { const i = $('#vaInput'); const q = i.value; i.value = ''; fabChat.ask(q); },
  vclose: () => $('#vaPanel').classList.remove('open'),
  vread: () => speak(($('#view')?.innerText || '').replace(/\s+/g, ' ').slice(0, 1200), true),
  mic: toggleMic,
  ltopic: el => { const x = legalTopics.find(z => z.id === el.dataset.id); if (x) { const log = $('#clog'); log.appendChild(legalCard(x)); log.scrollTop = log.scrollHeight; speak(x.act + '. ' + x.summary + ' ' + x.step); } },
  rti: () => rtiModal(), mclose: el => el.closest('.modal').remove(),
  rgen: async el => {
    const subject = $('#r_s').value.trim(), questions = $('#r_q').value.trim(); if (!subject || !questions) return msg('rtiMsg', t('ERR_RTI_FIELDS'));
    busy(el, true);
    try { const r = await api('/api/legal/rti', { method: 'POST', body: { department: $('#r_d').value, subject, questions } }); $('#rtiOut').innerHTML = `<div class="rti-out" id="rtiText">${esc(r.draft)}</div><div style="display:flex;gap:8px;margin-top:10px"><button class="btn btn-outline btn-sm" data-a="rcopy">${t('rti.copy')}</button><button class="btn btn-saffron btn-sm" data-a="rprint">${t('rti.print')}</button></div>`; } catch (e) { msg('rtiMsg', errText(e.code, e)); }
    busy(el, false);
  },
  rcopy: () => { navigator.clipboard.writeText($('#rtiText').textContent).then(() => toast(t('rti.copied'))); },
  rprint: () => { const w = window.open('', '_blank'); if (!w) return; w.document.write('<pre style="font:14px/1.6 serif;white-space:pre-wrap;padding:30px">' + esc($('#rtiText').textContent) + '</pre>'); w.document.close(); w.print(); },
  akey: async () => { const k = $('#akey').value.trim(); if (!k) return; try { await api('/api/admin/stats', { headers: { 'x-admin-key': k } }); sessionStorage.setItem('cai_admin', k); go('admin', null, false); } catch (e) { msg('admMsg', errText(e.code, e)); } },
  aedit: el => schemeModal(el.dataset.id),
  adel: async el => { if (!confirm(t('adm.delc'))) return; try { await api('/api/admin/schemes/' + el.dataset.id, { method: 'DELETE', headers: { 'x-admin-key': sessionStorage.getItem('cai_admin') } }); go('admin', null, false); } catch (e) { toast(errText(e.code), true); } },
  asave: async () => {
    const m = $('#admM'), id = m.dataset.id; const v = x => $('#' + x).value;
    const body = { name: v('a_n'), ministry: v('a_m'), level: v('a_l'), category: v('a_c'), status: v('a_s'), description: v('a_d'), benefits: v('a_b'), eligibility: v('a_e'), apply: v('a_a'), documents: v('a_x'), link: v('a_k'), helpline: v('a_h') };
    try { await api(id ? '/api/admin/schemes/' + id : '/api/admin/schemes', { method: id ? 'PUT' : 'POST', body, headers: { 'x-admin-key': sessionStorage.getItem('cai_admin') } }); m.remove(); toast(t('adm.saved')); go('admin', null, false); } catch (e) { msg('amsg', errText(e.code, e)); }
  },
  menu: () => { const p = $('#navMenuPanel'); const o = !p.classList.contains('open'); closeMenus(); if (o) { p.classList.add('open'); $('#menuBtn').classList.add('open'); $('#menuBackdrop').classList.add('open'); $('#menuBtn').setAttribute('aria-expanded', 'true'); } },
  langPanel: () => { const p = $('#langPanel'); const o = !p.classList.contains('open'); closeMenus(); if (o) p.classList.add('open'); },
  lang: el => setLang(el.dataset.lang)
};
function setLang(l) {
  if (!D[l]) return; S.lang = l; saveSettings(); applySettings(); closeMenus(); renderNav();
  const vp = $('#vaPanel'); if (vp) { $('#vaTitle').textContent = t('nav.assistant'); $('#vaInput').placeholder = t('asst.ph'); }
  if (rec) rec.lang = LOC[l];
  if (route.name === 'login' || route.name === 'register') { if (!pend) go(route.name, route.arg, false); else renderNav(); }
  else if (route.name === 'verify' || route.name === 'onboarding') go(route.name, route.arg, false);
  else go(route.name, route.arg, false);
}
document.addEventListener('click', e => {
  const el = e.target.closest('[data-a]'); if (el && el.tagName !== 'INPUT' && A[el.dataset.a]) { e.preventDefault(); const r = A[el.dataset.a](el, e); if (r && r.catch) r.catch(err => console.error(err)); return; }
  if (!e.target.closest('.nav-menu-wrap') && !e.target.closest('.lang-switch')) closeMenus();
});
document.addEventListener('change', e => { const el = e.target; if (el.tagName === 'INPUT' && el.dataset.a && A[el.dataset.a]) A[el.dataset.a](el, e); });
document.addEventListener('keydown', e => { if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('.chip[data-a]')) { e.preventDefault(); e.target.click(); } if (e.key === 'Escape') { $$('.modal').forEach(m => m.remove()); closeMenus(); } });

/* ============================ BOOT ============================ */
/* ---------- intro: logo runs left -> right, right -> centre, grows, then reveals the home page ---------- */
function runIntro() {
  const root = $('#intro'); if (!root) return Promise.resolve();
  const logo = $('#introLogo'), glow = $('.intro-glow', root), rings = $$('.intro-ring', root);
  const finish = () => { root.remove(); const v = $('#view'), n = $('#siteNav'); const o = { duration: 800, easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'backwards' };
    v.animate([{ opacity: 0, transform: 'translateY(26px) scale(.97)' }, { opacity: 1, transform: 'none' }], o);
    n && n.animate([{ opacity: 0, transform: 'translateY(-100%)' }, { opacity: 1, transform: 'none' }], { ...o, duration: 600 }); };
  if (!logo.animate || matchMedia('(prefers-reduced-motion: reduce)').matches) { finish(); return Promise.resolve(); }
  const D = 4000;                                   // total ms
  const f = (x, r, sc) => `translateX(${x}vw) rotate(${r}deg) scale(${sc})`;
  const run = logo.animate([
    { transform: f(-40, 0, 1),    opacity: 1, offset: 0 },                                   // starts at the left
    { transform: f(40, 720, 1),   opacity: 1, offset: .27, easing: 'ease-in-out' },          // runs to the right (rolling)
    { transform: f(0, 360, 1),    opacity: 1, offset: .52, easing: 'cubic-bezier(.25,.8,.3,1)' }, // right -> centre
    { transform: f(0, 360, 1),    opacity: 1, offset: .56, easing: 'cubic-bezier(.2,1.5,.4,1)' },
    { transform: f(0, 360, 2.7),  opacity: 1, offset: .80, easing: 'ease-in' },               // enlarges at the centre
    { transform: f(0, 360, 9),    opacity: 0, offset: 1 }                                    // zooms through into the app
  ], { duration: D, fill: 'forwards' });
  const t0 = .56 * D, pulse = { duration: .24 * D, delay: t0, fill: 'forwards', easing: 'ease-out' };   // 'forwards' only: hidden until their turn
  glow.animate([{ opacity: 0, transform: 'scale(.3)' }, { opacity: 1, transform: 'scale(1.15)', offset: .6 }, { opacity: 0, transform: 'scale(1.9)' }], pulse);
  rings.forEach((r, i) => r.animate([{ opacity: .9, transform: 'scale(1)' }, { opacity: 0, transform: 'scale(5.5)' }], { ...pulse, delay: t0 + i * 160 }));
  root.animate([{ opacity: 1 }, { opacity: 1, offset: .82 }, { opacity: 0 }], { duration: D, fill: 'forwards', easing: 'linear' });
  return new Promise(res => {
    let done = false; const end = () => { if (done) return; done = true; run.cancel(); finish(); res(); };
    run.onfinish = end; root.addEventListener('click', end); document.addEventListener('keydown', end, { once: true });
  });
}

async function boot() {
  runIntro();
  applySettings(); renderNav(); buildFab(); tickClock(); setInterval(tickClock, 1000);
  if (localStorage.getItem(TOK)) { try { user = (await api('/api/me')).user; refreshCounts(); } catch (e) { if (e.code === 'ERR_AUTH') localStorage.removeItem(TOK); } }
  renderNav();
  const [n, a] = fromHash(); const known = VIEWS[n] && !n.startsWith('_');
  await go(known ? n : (user ? 'dashboard' : 'landing'), a, false);
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
}
boot();
})();
