
# 🇮🇳 Citizen Assist India

> A multilingual web app that helps Indian citizens discover government schemes, check their documents, and understand their legal rights — in **English, Hindi and Gujarati**.

![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A518-339933?logo=node.js&logoColor=white)
![Express](https://img.shields.io/badge/Express-4.x-000000?logo=express)
![SQLite](https://img.shields.io/badge/SQLite-better--sqlite3-003B57?logo=sqlite&logoColor=white)
![PWA](https://img.shields.io/badge/PWA-installable-5A0FC8)

---

## ✨ Features

- **Government scheme directory** – 30+ central and state schemes with benefits, eligibility, required documents, how to apply, official links and helpline numbers.
- **Scheme readiness check** – compares your profile against a scheme's requirements and shows what you are missing.
- **Document verification** – validates uploaded documents (see [details](#-document-verification)).
- **Legal rights & RTI** – plain-language legal information and an RTI application generator.
- **AI-assisted assistant** – answers searched across all three languages from the scheme/law data; optionally phrased by Claude, grounded *only* on that data.
- **Secure OTP login** – email (SMTP) and SMS (MSG91 / Fast2SMS / Twilio) one-time passwords, plus password login and reset.
- **Personal dashboard** – saved schemes, notifications, uploaded documents, login history and session revocation.
- **Admin panel** – add, edit and delete schemes; view system status.
- **Privacy tools** – export or delete all your data.
- **Installable PWA** – works on phones with a service worker and manifest.
- **Trilingual UI** – English, हिन्दी, ગુજરાતી.

## 🛠 Tech Stack

| Layer | Technology |
|---|---|
| Backend | Node.js, Express |
| Database | SQLite (`better-sqlite3`) |
| Auth & security | JWT, bcryptjs, Helmet, express-rate-limit |
| File uploads | Multer, AES-256-GCM encryption at rest |
| Email / SMS | Nodemailer, MSG91, Fast2SMS, Twilio |
| OCR (optional) | `tesseract.js`, `pdf-parse` |
| AI (optional) | Anthropic Claude API |
| Frontend | Vanilla JavaScript, HTML, CSS (PWA) |

## 📁 Project Structure

```
citizen-assist-app/
├── server.js              # Express API and app entry point
├── lib/
│   ├── otp.js             # Email / SMS OTP delivery
│   └── docverify.js       # Document validation logic
├── content/
│   ├── schemes.i18n.json  # Scheme translations (hi, gu)
│   └── legal.json         # Legal rights data
├── schemes.json           # Scheme database
├── public/                # Frontend (app.js, i18n.js, app.css, sw.js, manifest)
├── scripts/
│   └── check-links.js     # Verifies scheme links are still alive
├── .env.example           # Environment variable template
└── package.json
```

## 🚀 Getting Started

### Prerequisites
- [Node.js](https://nodejs.org/) **18 or newer**
- npm

### Installation

```bash
git clone https://github.com/<your-username>/<your-repo>.git
cd <your-repo>/citizen-assist-app

npm install            # builds better-sqlite3 for your machine
cp .env.example .env   # then edit .env
npm start              # http://localhost:3000
```

> ⚠️ Run `npm install` on each machine. Don't copy `node_modules` between computers — `better-sqlite3` is compiled natively.

### Development vs. production mode

| Mode | OTP behaviour |
|---|---|
| **Development** (no `.env` / `NODE_ENV` not `production`) | OTP codes are printed in the terminal and shown on the OTP screen, clearly labelled *Development mode*. |
| **Production** (`NODE_ENV=production`) | OTP codes are **never** shown or returned. If no email/SMS provider is configured, sending is refused rather than faked. |

## ⚙️ Configuration

Copy `.env.example` to `.env`. **Never commit `.env`.**

| Variable | Purpose |
|---|---|
| `PORT` | Server port (default `3000`) |
| `NODE_ENV` | `production` or development |
| `APP_HOST` | Your public domain (enables Android SMS auto-fill) |
| `JWT_SECRET`, `FILE_KEY` | Leave blank — auto-generated and saved in `data/` |
| `ADMIN_KEY` | Long random string to unlock the Administration page |
| `APP_NAME` | Name shown in OTP emails |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM` | Email OTP |
| `SMS_PROVIDER` | `msg91`, `fast2sms` or `twilio` |
| `ANTHROPIC_API_KEY`, `CLAUDE_MODEL` | Optional AI-phrased assistant answers |
| `OCR_LANGS` | OCR languages, e.g. `eng+hin+guj` |

### Email OTP (Gmail example)
Enable 2-step verification, create an **App password**, then set:
```
SMTP_HOST=smtp.gmail.com
SMTP_PORT=465
SMTP_USER=you@gmail.com
SMTP_PASS=<app password>
```
Brevo, SendGrid and AWS SES work the same way.

### SMS OTP (India)

| Provider | Required variables |
|---|---|
| `msg91` | `MSG91_AUTH_KEY`, `MSG91_TEMPLATE_ID` (DLT-approved OTP template) |
| `fast2sms` | `FAST2SMS_API_KEY` |
| `twilio` | `TWILIO_SID`, `TWILIO_TOKEN`, `TWILIO_FROM` (or `TWILIO_MESSAGING_SID`) |

Indian SMS requires a DLT-registered sender/template — this is a telecom regulation, not an app setting.

### OTP safety
6-digit codes, stored only as an HMAC hash, valid for 5 minutes, single use, max 5 wrong attempts, 30 s between resends, 5 codes/hour per identifier, plus per-IP rate limits.

## 📄 Document Verification

**What it checks**
- Real file type (JPG / PNG / PDF) via file signature
- File size and image resolution, blank-image detection
- Duplicate file reused for a different document
- Aadhaar (Verhoeff checksum), PAN, Voter ID, IFSC and bank account formats
- Certificate age and issue date

**With OCR enabled** (`npm i tesseract.js pdf-parse`) it also reads the document text and confirms it looks like the right document type and contains the number, date and your profile name.

**Limitation:** it **cannot prove a government office issued a document.** That requires official APIs (DigiLocker, UIDAI, Income Tax e-verify) which need a government/partner agreement. The app states this on screen.

Uploaded files are stored **AES-256-GCM encrypted** in `uploads/`.

## 🤖 Assistant

Answers come from `schemes.json` and `content/legal.json`, searched in all three languages. If `ANTHROPIC_API_KEY` is set, Claude phrases the answer using only those facts.

## 🔐 Admin

Set `ADMIN_KEY` in `.env`, open the menu → **Administration**, and enter the key to manage schemes and view system status.

## 🔗 Keeping Scheme Data Fresh

```bash
npm run check-links
```
Checks the official links in `schemes.json` so outdated schemes can be fixed.

## 🔌 API Overview

| Area | Endpoints |
|---|---|
| Auth | `POST /api/auth/register`, `/login`, `/otp/request`, `/otp/verify`, `/password/reset` |
| Schemes | `GET /api/schemes`, `/api/schemes/:id`, `/api/readiness/:schemeId` |
| Documents | `POST /api/verify-document`, `GET /api/my-documents` |
| Legal | `GET /api/legal`, `POST /api/legal/rti` |
| Assistant | `POST /api/chat`, `GET /api/chat/history` |
| User | `GET/PUT /api/profile`, `/api/settings`, `/api/me/export`, `DELETE /api/me` |
| Admin | `/api/admin/schemes`, `/api/admin/stats` |
| System | `GET /api/health` |

## 🔒 Security Notes

- Secrets live in `.env` / `data/` — both are git-ignored.
- Helmet headers and rate limiting on all sensitive routes.
- Passwords hashed with bcrypt; OTPs hashed with HMAC.
- Uploaded documents encrypted at rest.

## ⚠️ Disclaimer

This project provides general information about government schemes and legal rights. It is **not** legal advice and is **not** affiliated with any government body. Always confirm details on the official scheme website or helpline.

## 🤝 Contributing

Contributions are welcome — new schemes, translations and bug fixes especially.

1. Fork the repo
2. Create a branch: `git checkout -b feature/my-change`
3. Commit and push
4. Open a Pull Request

## 📜 License

Released under the [MIT License](LICENSE). *(Add a `LICENSE` file, or change this to your preferred license.)*

## 👤 Author

**<Your Name>** — [GitHub](https://github.com/<your-username>)
