# HR Apply Hub (Browser + Mobile App)

A cross-platform job application sender that runs in **both web browsers and mobile apps (PWA + Capacitor Android)**, built for **Bhavesh Chandegra** to send formatted job applications with a PDF resume directly via **Gmail** and **WhatsApp**.

All configuration, password hashes, templates, and sent logs are stored in a local JSON file (`data/app-data.json`).

---

## Features

- **Password Protection**: Create a password on first launch (`scrypt` salted hash) to lock/unlock the app.
- **Connect Gmail**: Verify and connect your Gmail using a Google 16-character App Password.
- **Connect WhatsApp Number**: Link your WhatsApp account via **QR Code** (on desktop) or **8-digit Phone Pairing Code** (directly on mobile).
- **Pre-loaded Resume, Subject & Content**:
  - Subject: `Application for PHP & Laravel Developer Position`
  - Resume PDF: `Bhavesh Chandegra - Laravel Developer.pdf`
  - Editable anytime from the **Template** tab (including uploading a new PDF).
- **Direct HR Sending**:
  - Enter one or multiple HR Email addresses -> click **Send Email with Resume** -> sends directly via Gmail with PDF attached.
  - Enter one or multiple HR WhatsApp numbers -> click **Send WhatsApp with Resume** -> sends the formatted message and PDF resume directly on WhatsApp.
  - **Send Both** button to send Email + WhatsApp together.
- **JSON Data Store**: Saves auth, Gmail/WhatsApp settings, template, and sent history in `data/app-data.json`.
- **Browser + Mobile App**:
  - Installable as a **Mobile PWA** (Android Chrome / iOS Safari -> *Add to Home Screen*).
  - Ready for **Capacitor** (`capacitor.config.json`) to build an Android `.apk`.

---

## Quick Start (Browser & Local Wi-Fi Mobile)

1. Install **Node.js 18+** if not already installed.
2. Install dependencies and start the server:
   ```bash
   npm install
   npm start
   ```
3. Open in browser:
   - On PC: `http://localhost:3000`
   - On Phone (same Wi-Fi): `http://<YOUR_PC_IP>:3000`
   - On Phone Chrome/Safari: tap **Install App** / **Add to Home Screen** to use it like a native mobile app!

---

## How to Connect to Gmail (One-Click Google Sign-In)

1. Open [Google Cloud Console](https://console.cloud.google.com/) and create/select a project.
2. Go to **APIs & Services -> Library**, search for **Gmail API**, and click **Enable**.
3. Go to **Google Auth Platform (OAuth consent screen)** -> choose **External** -> add your Gmail address under **Test users**.
4. Go to **Clients / Credentials -> Create OAuth Client ID -> Web application** and add this **Authorized redirect URI**:
   - `http://localhost:3000/api/gmail/google/callback`
5. Put your Client ID and Client Secret into `.env` (see `.env.example`):
   ```env
   GOOGLE_CLIENT_ID=your-client-id.apps.googleusercontent.com
   GOOGLE_CLIENT_SECRET=your-client-secret
   ```
6. Restart the server (`npm start`), open **Connect**, and click **Connect to Gmail** — it will open Google's sign-in page directly and connect automatically.

---

## How to Connect WhatsApp

1. Open **Connect -> Connect WhatsApp Number**.
2. Choose either:
   - **QR Code**: Click **Connect WhatsApp**, then scan the QR from WhatsApp -> *Linked Devices* -> *Link a Device*.
   - **Phone Pairing Code** (best when using on your phone): Select *Phone Pairing Code*, enter your WhatsApp number, click **Connect WhatsApp**, and enter the 8-digit code in WhatsApp -> *Linked Devices* -> *Link with phone number*.

---

## Build Android Mobile App (.apk) with Capacitor (Optional)

```bash
npm install @capacitor/core @capacitor/cli @capacitor/android
npx cap add android
npx cap sync android
npx cap open android
```

In the app's lock screen (`Mobile App Server URL`), enter your running backend URL (for example `http://192.168.1.10:3000` on local Wi-Fi or your deployed Render/Railway/VPS URL).

---

## Push to GitHub Safely

`.gitignore` automatically excludes sensitive runtime files (`data/app-data.json`, `data/wa-auth/`, `uploads/`, `node_modules/`) so your password, Gmail App Password, and WhatsApp session are **never** uploaded to GitHub. `data/app-data.example.json` is committed as the clean starter template.

Run these commands to push to GitHub:

```bash
git init
git add .
git commit -m "Initial commit: HR Apply Hub (Gmail + WhatsApp + JSON store)"
git branch -M main
git remote add origin https://github.com/<YOUR_USERNAME>/<YOUR_REPO_NAME>.git
git push -u origin main
```
