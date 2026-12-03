// OTP delivery: email (SMTP) and SMS (MSG91 / Fast2SMS / Twilio).
// The code is NEVER returned to the browser unless the server is in development mode
// and no real provider is configured.
const nodemailer = require('nodemailer');

const isEmail = s => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(s || '').trim());
const OTP_MINUTES = 5;

// Brand shown in the email. Set APP_NAME="Antigravity IDE" in .env to use that name instead.
const copyFor = (lang, app, code) => ({
  en: { subject: `${code} is your ${app} verification code`, hi: `Welcome to ${app}`, intro: 'Use the one-time code below to verify your email and continue.', label: 'Your verification code', exp: `This code expires in ${OTP_MINUTES} minutes.`, warn: 'Never share this code with anyone. Our team will never ask for it. If you did not request it, you can safely ignore this email.' },
  hi: { subject: `${code} आपका ${app} सत्यापन कोड है`, hi: `${app} में आपका स्वागत है`, intro: 'ईमेल सत्यापित करने और आगे बढ़ने के लिए नीचे दिया वन-टाइम कोड इस्तेमाल करें।', label: 'आपका सत्यापन कोड', exp: `यह कोड ${OTP_MINUTES} मिनट में समाप्त हो जाएगा।`, warn: 'यह कोड किसी को न बताएँ। हमारी टीम कभी नहीं माँगेगी। आपने यह नहीं माँगा हो तो इस ईमेल को अनदेखा करें।' },
  gu: { subject: `${code} તમારો ${app} ચકાસણી કોડ છે`, hi: `${app} માં સ્વાગત છે`, intro: 'ઇમેઇલ ચકાસવા અને આગળ વધવા નીચેનો વન-ટાઇમ કોડ વાપરો.', label: 'તમારો ચકાસણી કોડ', exp: `આ કોડ ${OTP_MINUTES} મિનિટમાં સમાપ્ત થશે.`, warn: 'આ કોડ કોઈને જણાવશો નહીં. અમારી ટીમ ક્યારેય માંગશે નહીં. તમે આ ન માંગ્યો હોય તો ઇમેઇલ અવગણો.' }
}[lang] || null);

const esc = v => String(v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Responsive, table-based HTML (works in Gmail/Outlook/Apple Mail). Dark card with cyan/purple accents.
function emailHtml(c, app, code) {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="dark"></head>
<body style="margin:0;padding:0;background:#0b0d12;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#0b0d12;padding:28px 12px;"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#14171f;border:1px solid #262b38;border-radius:14px;overflow:hidden;font-family:'SF Mono',Menlo,Consolas,monospace;">
<tr><td style="height:4px;background:linear-gradient(90deg,#8b5cf6,#38bdf8,#22d3ee);font-size:0;line-height:0;">&nbsp;</td></tr>
<tr><td style="padding:30px 28px 8px;">
  <div style="font-size:13px;letter-spacing:2px;color:#22d3ee;text-transform:uppercase;">&gt; ${esc(app)}</div>
  <h1 style="margin:10px 0 6px;font-size:22px;line-height:1.3;color:#f1f5f9;font-family:'SF Mono',Menlo,Consolas,monospace;">${esc(c.hi)}</h1>
  <p style="margin:0;font-size:14px;line-height:1.6;color:#94a3b8;font-family:Arial,sans-serif;">${esc(c.intro)}</p>
</td></tr>
<tr><td style="padding:18px 28px;">
  <div style="font-size:12px;color:#8b5cf6;margin-bottom:8px;">${esc(c.label)}</div>
  <div style="background:#0b0d12;border:1px solid #8b5cf6;border-radius:10px;padding:18px 10px;text-align:center;">
    <span style="font-size:36px;font-weight:700;letter-spacing:12px;color:#22d3ee;padding-left:12px;">${esc(code)}</span>
  </div>
</td></tr>
<tr><td style="padding:0 28px 8px;">
  <div style="background:#1d1a2b;border-left:3px solid #f59e0b;border-radius:6px;padding:12px 14px;font-size:13px;line-height:1.5;color:#fbbf24;font-family:Arial,sans-serif;"><b>&#9201; ${esc(c.exp)}</b></div>
</td></tr>
<tr><td style="padding:14px 28px 28px;"><p style="margin:0;font-size:12px;line-height:1.6;color:#64748b;font-family:Arial,sans-serif;">${esc(c.warn)}</p></td></tr>
</table></td></tr></table></body></html>`;
}

function create(env, { prod = false } = {}) {
  const smtpOn = !!(env.SMTP_HOST && env.SMTP_USER && env.SMTP_PASS);
  const mailer = smtpOn ? nodemailer.createTransport({
    host: env.SMTP_HOST,
    port: +(env.SMTP_PORT || 465),
    secure: +(env.SMTP_PORT || 465) === 465,
    auth: { user: env.SMTP_USER, pass: env.SMTP_PASS },
    connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 15000
  }) : null;

  const smsProvider = (env.SMS_PROVIDER || '').toLowerCase();
  const smsOn = (smsProvider === 'msg91' && env.MSG91_AUTH_KEY && env.MSG91_TEMPLATE_ID) ||
                (smsProvider === 'fast2sms' && env.FAST2SMS_API_KEY) ||
                (smsProvider === 'twilio' && env.TWILIO_SID && env.TWILIO_TOKEN && (env.TWILIO_FROM || env.TWILIO_MESSAGING_SID));

  async function timedFetch(url, opts = {}, ms = 12000) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), ms);
    try { return await fetch(url, { ...opts, signal: ctl.signal }); } finally { clearTimeout(t); }
  }

  function smsText(code) {
    // "@host #code" suffix lets Android Chrome auto-fill the code (WebOTP API).
    const host = env.APP_HOST ? `\n\n@${env.APP_HOST} #${code}` : '';
    return `${code} is your Citizen Assist India verification code. Valid for ${OTP_MINUTES} minutes. Do not share it.${host}`;
  }

  async function sendSms(mobile10, code) {
    if (smsProvider === 'msg91') {
      const q = new URLSearchParams({ template_id: env.MSG91_TEMPLATE_ID, mobile: '91' + mobile10, authkey: env.MSG91_AUTH_KEY, otp: code, otp_expiry: String(OTP_MINUTES) });
      const r = await timedFetch('https://control.msg91.com/api/v5/otp?' + q, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || j.type === 'error') throw new Error('MSG91: ' + (j.message || r.status));
    } else if (smsProvider === 'fast2sms') {
      const r = await timedFetch('https://www.fast2sms.com/dev/bulkV2', {
        method: 'POST',
        headers: { authorization: env.FAST2SMS_API_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({ route: 'otp', variables_values: code, numbers: mobile10, flash: 0 })
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || j.return === false) throw new Error('Fast2SMS: ' + (j.message || r.status));
    } else if (smsProvider === 'twilio') {
      const body = new URLSearchParams({ To: '+91' + mobile10, Body: smsText(code) });
      if (env.TWILIO_MESSAGING_SID) body.set('MessagingServiceSid', env.TWILIO_MESSAGING_SID); else body.set('From', env.TWILIO_FROM);
      const r = await timedFetch(`https://api.twilio.com/2010-04-01/Accounts/${env.TWILIO_SID}/Messages.json`, {
        method: 'POST',
        headers: { Authorization: 'Basic ' + Buffer.from(env.TWILIO_SID + ':' + env.TWILIO_TOKEN).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded' },
        body
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error('Twilio: ' + (j.message || r.status));
    }
  }

  async function sendMail(to, code, lang) {
    const app = env.APP_NAME || 'Citizen Assist India';
    const c = copyFor(lang, app, code) || copyFor('en', app, code);
    await mailer.sendMail({
      from: env.MAIL_FROM || env.SMTP_USER,
      to,
      subject: c.subject,
      text: `${c.hi}\n\n${c.label}: ${code}\n${c.exp}\n\n${c.warn}`,
      html: emailHtml(c, app, code)
    });
  }

  return {
    smtpOn, smsOn: !!smsOn, smsProvider,
    // Which delivery channel will be used for this identifier?
    channelFor: id => (isEmail(id) ? (smtpOn ? 'email' : null) : (smsOn ? 'sms' : null)),
    ready: id => (isEmail(id) ? smtpOn : !!smsOn),
    mask(id) {
      if (isEmail(id)) { const [u, d] = id.split('@'); return u.slice(0, 1) + '•••@' + d; }
      return '+91 ' + '•'.repeat(6) + String(id).slice(-4);
    },
    async send(id, code, lang = 'en') {
      if (isEmail(id) && smtpOn) { await sendMail(id, code, lang); return { mode: 'email' }; }
      if (!isEmail(id) && smsOn) { await sendSms(id, code); return { mode: 'sms' }; }
      if (!prod) {
        console.log(`\n[DEV OTP] ${id}  >>>  ${code}  <<<   (configure SMTP_* / SMS_PROVIDER in .env to send real codes)\n`);
        return { mode: 'dev', devOtp: code };
      }
      const e = new Error('OTP delivery is not configured for this channel.');
      e.code = 'OTP_NOT_CONFIGURED';
      throw e;
    },
    isEmail, OTP_MINUTES
  };
}

module.exports = { create, isEmail, OTP_MINUTES };
