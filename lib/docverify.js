// Document verification engine.
// What it can PROVE: file is a real JPG/PNG/PDF, readable, not blank, not reused for another document,
// number formats / checksums are valid, and (when OCR / PDF text is available) the document text
// actually looks like the claimed document and contains the number, name and date the user typed.
// What it can NOT prove: that a government authority issued it. That needs DigiLocker / UIDAI / ITD APIs.
const path = require('path');

/* ---------------- checksums ---------------- */
const D = [[0,1,2,3,4,5,6,7,8,9],[1,2,3,4,0,6,7,8,9,5],[2,3,4,0,1,7,8,9,5,6],[3,4,0,1,2,8,9,5,6,7],[4,0,1,2,3,9,5,6,7,8],[5,9,8,7,6,0,4,3,2,1],[6,5,9,8,7,1,0,4,3,2],[7,6,5,9,8,2,1,0,4,3],[8,7,6,5,9,3,2,1,0,4],[9,8,7,6,5,4,3,2,1,0]];
const P = [[0,1,2,3,4,5,6,7,8,9],[1,5,7,6,2,8,3,0,9,4],[5,8,0,3,7,9,6,1,4,2],[8,9,1,6,0,4,3,5,2,7],[9,4,5,3,1,2,6,8,7,0],[4,2,8,6,5,7,3,9,0,1],[2,7,9,3,8,0,6,4,1,5],[7,0,4,6,9,1,3,2,5,8]];
const verhoeff = n => { let c = 0; [...String(n)].reverse().forEach((d, i) => { c = D[c][P[i % 8][+d]]; }); return c === 0; };

/* ---------------- document catalogue ---------------- */
// kw: words that should appear in a real copy of the document.  file: 'req' | 'opt'
const DOC_TYPES = {
  aadhaar:   { label: 'Aadhaar Card', hint: '12-digit UID (e.g. 5489 1234 5678)', kind: 'number', file: 'opt', id: true,
               kw: /aadhaar|आधार|uidai|unique identification|government of india|भारत सरकार|vid\b/i },
  pan:       { label: 'PAN Card', hint: '10 characters (e.g. ABCPE1234F)', kind: 'number', file: 'opt', id: true,
               kw: /income\s*tax|permanent\s*account|आयकर|pan\b/i },
  voter:     { label: 'Voter ID (EPIC)', hint: '3 letters + 7 digits (e.g. ABC1234567)', kind: 'number', file: 'opt', id: true,
               kw: /election\s*commission|elector|epic|मतदाता|निर्वाचन|identity card/i },
  bank:      { label: 'Bank Passbook / Statement', hint: 'Account number and 11-character IFSC', kind: 'account', file: 'opt',
               kw: /bank|ifsc|account|passbook|branch|statement|a\/c/i },
  income:    { label: 'Income Certificate', hint: 'Issued by Mamlatdar/Tehsildar within the last 12 months', kind: 'cert', file: 'req', maxAgeMonths: 12, minRef: 5,
               kw: /income|annual|tehsildar|mamlatdar|revenue|certificate|आय|आवक/i },
  caste:     { label: 'Caste Certificate', hint: 'Issued by the competent authority (SC/ST/OBC/EWS)', kind: 'cert', file: 'req', minRef: 5,
               kw: /caste|community|scheduled|backward|obc|sebc|ews|jati|जाति|જાતિ|certificate/i },
  domicile:  { label: 'Domicile / Residence Proof', hint: 'Domicile certificate, utility bill or rent agreement', kind: 'cert', file: 'req',
               kw: /domicile|resident|residence|address|bill|rent|निवास|રહેઠાણ|certificate/i },
  marksheet: { label: 'Latest Marksheet', hint: 'Most recent semester / standard marksheet', kind: 'cert', file: 'req', minRef: 4,
               kw: /marks|marksheet|mark sheet|grade|result|seat|university|board|semester|examination|statement of/i },
  land:      { label: 'Land Record (7/12 & 8-A)', hint: 'Latest land ownership extract (within 24 months)', kind: 'cert', file: 'req', maxAgeMonths: 24, minRef: 2,
               kw: /7\s*\/\s*12|8\s*-?\s*a\b|village form|survey|khata|record of rights|land|જમીન|सातबारा|जमीन/i },
  ration:    { label: 'Ration Card', hint: 'BPL / NFSA ration card with family member list', kind: 'cert', file: 'req', minRef: 8,
               kw: /ration|nfsa|food|civil supplies|राशन|રેશન|fair price/i },
  age_proof: { label: 'Age / Birth Proof', hint: 'Birth certificate, school leaving certificate or 10th marksheet', kind: 'cert', file: 'req',
               kw: /birth|date of birth|dob|school leaving|born|जन्म|જન્મ|age/i },
  disability:{ label: 'Disability Certificate (UDID)', hint: 'UDID card or medical board certificate', kind: 'cert', file: 'req',
               kw: /disab|udid|divyang|pwd|handicap|दिव्यांग|દિવ્યાંગ/i },
  vending:   { label: 'Certificate of Vending / LoR', hint: 'Letter of Recommendation from the Urban Local Body', kind: 'cert', file: 'req',
               kw: /vend|vendor|street|hawker|recommendation|municipal|corporation|nagar|ulb/i },
  elec_bill: { label: 'Electricity Bill', hint: 'Latest electricity bill (within 3 months)', kind: 'cert', file: 'req', maxAgeMonths: 3,
               kw: /electric|consumer|units|kwh|discom|bill|meter|ugvcl|dgvcl|mgvcl|pgvcl|torrent/i },
  photo:     { label: 'Passport Size Photo', hint: 'Recent clear colour photograph (JPG/PNG)', kind: 'photo', file: 'req', imageOnly: true }
};

/* ---------------- file helpers ---------------- */
function sniff(buf) {
  if (!buf || buf.length < 4) return null;
  if (buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF) return 'jpg';
  if (buf[0] === 0x89 && buf.slice(1, 4).toString() === 'PNG') return 'png';
  if (buf.slice(0, 4).toString() === '%PDF') return 'pdf';
  return null;
}

function imageDims(buf, ext) {
  try {
    if (ext === 'png') return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
    if (ext === 'jpg') {
      let i = 2;
      while (i < buf.length - 9) {
        if (buf[i] !== 0xFF) { i++; continue; }
        const m = buf[i + 1];
        if (m === 0xD8 || m === 0x01 || (m >= 0xD0 && m <= 0xD7)) { i += 2; continue; }
        const len = buf.readUInt16BE(i + 2);
        if (m >= 0xC0 && m <= 0xCF && m !== 0xC4 && m !== 0xC8 && m !== 0xCC) {
          return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) };
        }
        i += 2 + len;
      }
    }
  } catch (e) {}
  return null;
}

/* ---------------- text extraction (optional OCR / PDF text) ---------------- */
let tess = null, tessFailed = false, worker = null;
let pdfParse = null, pdfFailed = false;
const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);

async function ocrImage(buf, dataDir) {
  if (tessFailed) return null;
  try {
    if (!tess) tess = require('tesseract.js');
    if (!worker) {
      const langs = process.env.OCR_LANGS || 'eng';
      worker = await withTimeout(tess.createWorker(langs, 1, { cachePath: path.join(dataDir || '.', 'tessdata') }), 90000);
    }
    const { data } = await withTimeout(worker.recognize(buf), 60000);
    return { text: data.text || '', conf: data.confidence || 0, engine: 'ocr' };
  } catch (e) {
    if (e.code === 'MODULE_NOT_FOUND') tessFailed = true;
    else console.error('OCR error:', e.message);
    return null;
  }
}

async function pdfText(buf) {
  if (pdfFailed) return null;
  try {
    if (!pdfParse) pdfParse = require('pdf-parse');
    const r = await withTimeout(pdfParse(buf), 30000);
    return { text: r.text || '', conf: 100, engine: 'pdf' };
  } catch (e) {
    if (e.code === 'MODULE_NOT_FOUND') pdfFailed = true;
    return null;
  }
}

async function extractText(buf, ext, dims, dataDir) {
  if (ext === 'pdf') return pdfText(buf);
  if (dims && dims.w * dims.h > 36e6) return null;
  return ocrImage(buf, dataDir);
}

/* ---------------- text matching ---------------- */
const alnum = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const monthsAgo = d => (Date.now() - new Date(d).getTime()) / (30.44 * 864e5);

function datesInText(text) {
  const out = [];
  const re = /\b(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4}|\d{2})\b/g;
  let m;
  while ((m = re.exec(text))) {
    let y = +m[3]; if (y < 100) y += 2000;
    out.push(`${y}-${String(+m[2]).padStart(2, '0')}-${String(+m[1]).padStart(2, '0')}`);
  }
  const mon = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
  const re2 = /\b(\d{1,2})\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*[\s,.-]+(\d{4})\b/gi;
  while ((m = re2.exec(text))) out.push(`${m[3]}-${String(mon[m[2].toLowerCase()]).padStart(2, '0')}-${String(+m[1]).padStart(2, '0')}`);
  return out;
}

function nameMatch(text, name) {
  const toks = String(name || '').toLowerCase().split(/[^a-z]+/).filter(t => t.length > 2);
  if (!toks.length) return 'unknown';
  const lower = text.toLowerCase();
  const hit = toks.filter(t => lower.includes(t)).length;
  return hit / toks.length >= 0.5 ? 'match' : 'mismatch';
}

/* ---------------- number validation ---------------- */
function checkNumber(type, val, ifsc) {
  const out = [];
  const v = String(val || '').trim();
  if (type === 'aadhaar') {
    const n = v.replace(/\s/g, '');
    if (!/^[2-9]\d{11}$/.test(n)) out.push({ c: 'ERR_AADHAAR_FORMAT' });
    else if (!verhoeff(n)) out.push({ c: 'ERR_AADHAAR_CHECKSUM' });
  } else if (type === 'pan') {
    if (!/^[A-Z]{3}[PCHFATBLJG][A-Z][0-9]{4}[A-Z]$/.test(v.toUpperCase())) out.push({ c: 'ERR_PAN_FORMAT' });
  } else if (type === 'voter') {
    if (!/^[A-Z]{3}[0-9]{7}$/.test(v.toUpperCase())) out.push({ c: 'ERR_VOTER_FORMAT' });
  } else if (type === 'bank') {
    if (!/^\d{9,18}$/.test(v.replace(/\s/g, ''))) out.push({ c: 'ERR_BANK_ACC' });
    if (!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(String(ifsc || '').toUpperCase().trim())) out.push({ c: 'ERR_IFSC' });
  } else if (type === 'disability') {
    if (v && !/^[A-Z0-9]{8,18}$/i.test(v.replace(/\s/g, ''))) out.push({ c: 'ERR_UDID_FORMAT' });
  } else if (type === 'elec_bill') {
    if (v && !/^\d{9,12}$/.test(v.replace(/\s/g, ''))) out.push({ c: 'ERR_ELEC_FORMAT' });
  } else {
    const min = DOC_TYPES[type].minRef;
    if (v && min && v.length < min) out.push({ c: 'ERR_REF_SHORT', p: { min } });
  }
  return out;
}

/* ---------------- main entry ---------------- */
async function verify(opts, ctx = {}) {
  const { docType, number = '', ifsc = '', issueDate = '', file = null, profileName = '', dupOf = null } = opts;
  const def = DOC_TYPES[docType];
  if (!def) return { status: 'invalid', problems: [{ c: 'ERR_UNKNOWN_DOC' }], warnings: [], notes: [], info: {} };

  const problems = [], warnings = [], notes = [];
  const info = { engine: null, nameMatch: 'unknown', numberInDoc: null };
  const val = String(number || '').trim();
  let ext = null, dims = null, extracted = null;

  /* 1. file integrity */
  if (file) {
    ext = sniff(file.buffer);
    if (!ext) problems.push({ c: 'ERR_FILE_FORMAT' });
    else if (def.imageOnly && ext === 'pdf') problems.push({ c: 'ERR_PHOTO_PDF' });
    else if (file.size < 8 * 1024) problems.push({ c: 'ERR_FILE_SMALL' });
    if (ext && ext !== 'pdf') {
      dims = imageDims(file.buffer, ext);
      info.dims = dims;
      const minSide = def.kind === 'photo' ? 200 : 500;
      if (dims) {
        if (Math.min(dims.w, dims.h) < minSide) problems.push({ c: 'ERR_IMG_LOWRES', p: { min: minSide } });
        else if (file.size / (dims.w * dims.h) < (ext === 'png' ? 0.015 : 0.03)) problems.push({ c: 'ERR_IMG_BLANK' });
        if (def.kind === 'photo') {
          const ar = dims.w / dims.h;
          if (ar < 0.6 || ar > 1.25) problems.push({ c: 'ERR_PHOTO_ASPECT' });
        }
      }
    }
    if (dupOf) problems.push({ c: 'ERR_FILE_DUP', p: { other: dupOf } });
  } else if (def.file === 'req') {
    problems.push({ c: 'ERR_FILE_REQUIRED' });
  }

  /* 2. number / reference checks */
  if (def.kind === 'number' || def.kind === 'account') {
    if (!val) problems.push({ c: 'ERR_NUMBER_REQUIRED' });
    else problems.push(...checkNumber(docType, val, ifsc));
    if (def.kind === 'account' && !ifsc) problems.push({ c: 'ERR_IFSC' });
  } else if (def.kind === 'cert') {
    problems.push(...checkNumber(docType, val, ifsc));
  }
  // de-duplicate (IFSC may be added twice)
  const seen = new Set();
  for (let i = problems.length - 1; i >= 0; i--) { const k = problems[i].c; if (seen.has(k)) problems.splice(i, 1); else seen.add(k); }

  /* 3. issue date */
  if (def.maxAgeMonths) {
    const dt = new Date(issueDate);
    if (!issueDate) problems.push({ c: 'ERR_DATE_REQUIRED' });
    else if (isNaN(dt.getTime())) problems.push({ c: 'ERR_DATE_INVALID' });
    else if (dt > new Date()) problems.push({ c: 'ERR_DATE_FUTURE' });
    else if (monthsAgo(issueDate) > def.maxAgeMonths) problems.push({ c: 'ERR_DATE_OLD', p: { months: def.maxAgeMonths } });
  }

  /* 4. content check — only when the file itself is sound */
  if (file && ext && !problems.some(p => ['ERR_FILE_FORMAT', 'ERR_PHOTO_PDF', 'ERR_FILE_SMALL', 'ERR_IMG_LOWRES', 'ERR_IMG_BLANK', 'ERR_PHOTO_ASPECT'].includes(p.c)) && def.kind !== 'photo') {
    extracted = await (ctx.extractText || extractText)(file.buffer, ext, dims, ctx.dataDir);
    const text = extracted ? extracted.text : '';
    const conf = extracted ? extracted.conf : 0;
    info.engine = extracted ? extracted.engine : null;
    info.textChars = text.trim().length;

    if (!extracted) {
      notes.push({ c: 'WARN_NO_READER' });
    } else if (text.trim().length < 40) {
      warnings.push({ c: 'WARN_UNREADABLE' });
    } else {
      const strict = conf >= 55;
      // looks like the claimed document?
      if (def.kw && !def.kw.test(text)) {
        (strict ? problems : warnings).push({ c: strict ? 'ERR_CONTENT_MISMATCH' : 'WARN_UNREADABLE' });
      }
      // typed number appears in the document?
      if (val && (def.kind === 'number' || def.kind === 'account' || def.kind === 'cert')) {
        const a = alnum(val), t = alnum(text);
        if (a.length >= 4) {
          if (t.includes(a)) info.numberInDoc = 'full';
          else if (t.includes(a.slice(-4)) && (docType === 'aadhaar' || docType === 'bank')) { info.numberInDoc = 'partial'; notes.push({ c: 'NOTE_NUMBER_PARTIAL' }); }
          else { info.numberInDoc = 'no'; (strict ? problems : warnings).push({ c: strict ? 'ERR_NUMBER_NOT_IN_DOC' : 'WARN_UNREADABLE' }); }
        }
      }
      // name on document matches profile?
      info.nameMatch = nameMatch(text, profileName);
      if (info.nameMatch === 'mismatch') warnings.push({ c: 'WARN_NAME_MISMATCH' });
      // issue date appears in the document?
      if (def.maxAgeMonths && issueDate) {
        const ds = datesInText(text);
        if (ds.length && !ds.includes(issueDate)) warnings.push({ c: 'WARN_DATE_NOT_IN_DOC' });
      }
    }
  } else if (!file && (def.kind === 'number' || def.kind === 'account') && !problems.length) {
    notes.push({ c: 'NOTE_FORMAT_ONLY' });
  }

  const uniqW = []; const sw = new Set();
  warnings.forEach(w => { if (!sw.has(w.c)) { sw.add(w.c); uniqW.push(w); } });
  const status = problems.length ? 'invalid' : uniqW.length ? 'review' : 'valid';
  return { status, problems, warnings: uniqW, notes, info, ext };
}

module.exports = { DOC_TYPES, verify, sniff, imageDims, verhoeff, datesInText, nameMatch, checkNumber };
