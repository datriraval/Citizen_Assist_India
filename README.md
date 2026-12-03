# Citizen Assist India

Government schemes, document checks and legal rights in English, Hindi and Gujarati.

## Run it
```bash
npm install          # builds better-sqlite3 for YOUR machine (don't copy node_modules between computers)
cp .env.example .env # then edit .env (see below)
npm start            # http://localhost:3000
```
With no `.env` it starts in **development mode**: OTP codes are printed in the terminal and shown on the OTP screen
(clearly labelled "Development mode"). In `NODE_ENV=production` codes are **never** shown or returned. If no email/SMS
provider is configured, production refuses to send an OTP instead of faking it.

## Real OTP (what to put in `.env`)
**Email OTP** – any SMTP account. Gmail: turn on 2-step verification, create an *App password*, then
`SMTP_HOST=smtp.gmail.com`, `SMTP_PORT=465`, `SMTP_USER=you@gmail.com`, `SMTP_PASS=<app password>`.
Brevo / SendGrid / AWS SES work the same way.

**SMS OTP (India)** – pick one in `SMS_PROVIDER`:
| Provider | Needed |
|---|---|
| `msg91` | `MSG91_AUTH_KEY`, `MSG91_TEMPLATE_ID` (DLT-approved OTP template) |
| `fast2sms` | `FAST2SMS_API_KEY` |
| `twilio` | `TWILIO_SID`, `TWILIO_TOKEN`, `TWILIO_FROM` (or `TWILIO_MESSAGING_SID`) |

Indian SMS needs a DLT-registered sender/template – that is a telecom rule, not an app setting.
Set `APP_HOST` to your domain so Android Chrome can auto-fill the SMS code.

OTP safety built in: 6 digits, stored only as an HMAC hash, valid 5 minutes, single use, max 5 wrong tries, 30 s between
resends, 5 codes/hour per identifier, plus per-IP rate limits.

## Document verification – what it really does
Checks: real file type (JPG/PNG/PDF by file signature), size/resolution, blank image, duplicate file reused for another
document, Aadhaar (Verhoeff checksum), PAN / Voter ID / IFSC / account formats, certificate age, issue date.
With `tesseract.js` / `pdf-parse` installed (they are optional dependencies; `OCR_LANGS=eng+hin+guj` for Indian
scripts) it also reads the document text and checks it looks like that document type and contains the number, the date
and your profile name.
**It cannot prove a government office issued the document.** That needs an official API (DigiLocker, UIDAI, Income Tax
e-verify) which requires a government/partner agreement. The app says this on screen.
Uploaded files are stored AES-256-GCM encrypted in `uploads/`.

## Assistant
Answers come from `schemes.json` + `content/legal.json` (searched in all three languages). Add `ANTHROPIC_API_KEY` to have
Claude phrase the answer, grounded only on those facts.

## Admin
Set `ADMIN_KEY` in `.env`, open the menu → Administration, enter the key. Add/edit/delete schemes, see system status.

## Files
`server.js` API · `lib/otp.js` email/SMS · `lib/docverify.js` checks · `content/` translations & legal data ·
`public/` app (`app.js`, `i18n.js`, `app.css`). Keep `schemes.json` current: `npm run check-links`.
