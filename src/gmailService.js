const fs = require('fs');
const path = require('path');
const nodemailer = require('nodemailer');

const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_USERINFO_URL = 'https://www.googleapis.com/oauth2/v2/userinfo';
const GMAIL_SEND_URL = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send';

const GOOGLE_SCOPES = [
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/userinfo.email',
  'https://www.googleapis.com/auth/userinfo.profile'
].join(' ');

function readEnvFileValues() {
  const envPath = path.resolve(__dirname, '..', '.env');
  const result = {};
  if (!fs.existsSync(envPath)) return result;

  const lines = fs.readFileSync(envPath, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIndex = trimmed.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = trimmed.slice(0, eqIndex).trim();
    const val = trimmed.slice(eqIndex + 1).trim().replace(/^["']|["']$/g, '');
    if (key) {
      result[key] = val;
    }
  }
  return result;
}

function getGoogleClientCredentials(gmailConfig) {
  const oauth = (gmailConfig && gmailConfig.googleOAuth) || {};
  const fileEnv = readEnvFileValues();
  const clientId = String(fileEnv.GOOGLE_CLIENT_ID || process.env.GOOGLE_CLIENT_ID || oauth.clientId || '').trim();
  const clientSecret = String(
    fileEnv.GOOGLE_CLIENT_SECRET || process.env.GOOGLE_CLIENT_SECRET || oauth.clientSecret || ''
  ).trim();
  const redirectUriOverride = String(fileEnv.GOOGLE_REDIRECT_URI || process.env.GOOGLE_REDIRECT_URI || '').trim();
  return { clientId, clientSecret, redirectUriOverride };
}

function buildGoogleAuthUrl({ clientId, redirectUri, state }) {
  if (!clientId) {
    throw new Error('Google OAuth Client ID is required before connecting with Google.');
  }
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: GOOGLE_SCOPES,
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'true',
    state
  });
  return `${GOOGLE_AUTH_URL}?${params.toString()}`;
}

async function exchangeGoogleCode({ code, clientId, clientSecret, redirectUri }) {
  const tokenRes = await fetch(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code'
    })
  });

  const tokenData = await tokenRes.json();
  if (!tokenRes.ok || tokenData.error) {
    throw new Error(tokenData.error_description || tokenData.error || 'Failed to exchange Google OAuth code.');
  }

  const userRes = await fetch(GOOGLE_USERINFO_URL, {
    headers: { Authorization: `Bearer ${tokenData.access_token}` }
  });
  const userInfo = await userRes.json();
  if (!userRes.ok || !userInfo.email) {
    throw new Error('Connected to Google, but could not fetch your Gmail address.');
  }

  const expiresInSec = Number(tokenData.expires_in) || 3500;
  return {
    email: userInfo.email,
    name: userInfo.name || '',
    accessToken: tokenData.access_token,
    refreshToken: tokenData.refresh_token || '',
    tokenExpiry: Date.now() + expiresInSec * 1000
  };
}

async function refreshGoogleAccessToken({ clientId, clientSecret, refreshToken }) {
  if (!clientId || !clientSecret || !refreshToken) {
    throw new Error('Google OAuth session is incomplete. Please reconnect with Google.');
  }

  const res = await fetch(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: 'refresh_token'
    })
  });

  const data = await res.json();
  if (!res.ok || data.error) {
    throw new Error(
      `Google token refresh failed (${data.error_description || data.error || res.status}). Please reconnect with Google.`
    );
  }

  const expiresInSec = Number(data.expires_in) || 3500;
  return {
    accessToken: data.access_token,
    tokenExpiry: Date.now() + expiresInSec * 1000
  };
}

async function buildRawMimeBase64Url(mailOptions) {
  const composer = nodemailer.createTransport({
    streamTransport: true,
    newline: 'unix',
    buffer: true
  });
  const built = await composer.sendMail(mailOptions);
  return built.message
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

async function sendViaGmailApi({ gmailConfig, onTokenRefresh, mailOptions }) {
  const oauth = (gmailConfig && gmailConfig.googleOAuth) || {};
  const { clientId, clientSecret } = getGoogleClientCredentials(gmailConfig);

  if (!oauth.refreshToken) {
    throw new Error('Google account is not connected yet. Click "Connect with Google" in the Connect tab.');
  }

  let accessToken = oauth.accessToken;
  let tokenExpiry = Number(oauth.tokenExpiry) || 0;
  let refreshedNow = false;

  if (!accessToken || tokenExpiry <= Date.now() + 60 * 1000) {
    const fresh = await refreshGoogleAccessToken({
      clientId,
      clientSecret,
      refreshToken: oauth.refreshToken
    });
    accessToken = fresh.accessToken;
    tokenExpiry = fresh.tokenExpiry;
    refreshedNow = true;
    if (typeof onTokenRefresh === 'function') {
      await onTokenRefresh(fresh);
    }
  }

  const raw = await buildRawMimeBase64Url(mailOptions);

  const postMessage = async (token) => {
    const res = await fetch(GMAIL_SEND_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ raw })
    });
    const body = await res.json().catch(() => ({}));
    return { res, body };
  };

  let { res, body } = await postMessage(accessToken);

  if (res.status === 401 && !refreshedNow) {
    const fresh = await refreshGoogleAccessToken({
      clientId,
      clientSecret,
      refreshToken: oauth.refreshToken
    });
    accessToken = fresh.accessToken;
    if (typeof onTokenRefresh === 'function') {
      await onTokenRefresh(fresh);
    }
    ({ res, body } = await postMessage(accessToken));
  }

  if (!res.ok) {
    const msg = (body && body.error && body.error.message) || `Gmail API error (${res.status})`;
    throw new Error(msg);
  }

  return {
    messageId: body.id || '',
    threadId: body.threadId || ''
  };
}

function createGmailTransporter({ email, appPassword }) {
  if (!email || !appPassword) {
    throw new Error('Gmail address and App Password are required.');
  }

  return nodemailer.createTransport({
    service: 'gmail',
    auth: {
      user: email.trim(),
      pass: appPassword.replace(/\s+/g, '')
    }
  });
}

async function verifyGmailCredentials({ email, appPassword }) {
  const transporter = createGmailTransporter({ email, appPassword });
  await transporter.verify();
  return true;
}

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email || '').trim());
}

function parseRecipientList(rawInput) {
  return String(rawInput || '')
    .split(/[\n,;]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

async function sendApplicationEmail({ gmailConfig, onTokenRefresh, toEmail, subject, body, resumeAbsPath }) {
  if (!gmailConfig || !gmailConfig.connected) {
    throw new Error('Gmail is not connected yet. Connect with Google in the Connect tab first.');
  }

  const recipient = String(toEmail || '').trim();
  if (!isValidEmail(recipient)) {
    throw new Error(`Invalid HR email address: "${recipient}"`);
  }

  if (!resumeAbsPath || !fs.existsSync(resumeAbsPath)) {
    throw new Error(`Resume PDF not found at: ${resumeAbsPath || '(empty)'}`);
  }

  const senderName = (gmailConfig.senderName || 'Bhavesh Chandegra').trim();
  const resumeFileName = path.basename(resumeAbsPath);

  const mailOptions = {
    from: `"${senderName}" <${gmailConfig.email.trim()}>`,
    to: recipient,
    subject: String(subject || '').trim(),
    text: String(body || ''),
    attachments: [
      {
        filename: resumeFileName,
        path: resumeAbsPath,
        contentType: 'application/pdf'
      }
    ]
  };

  if (gmailConfig.authMethod === 'google_oauth' || (gmailConfig.googleOAuth && gmailConfig.googleOAuth.refreshToken)) {
    const info = await sendViaGmailApi({ gmailConfig, onTokenRefresh, mailOptions });
    return {
      messageId: info.messageId,
      accepted: [recipient],
      resumeFileName
    };
  }

  const transporter = createGmailTransporter(gmailConfig);
  const info = await transporter.sendMail(mailOptions);

  return {
    messageId: info.messageId,
    accepted: info.accepted || [],
    resumeFileName
  };
}

module.exports = {
  getGoogleClientCredentials,
  buildGoogleAuthUrl,
  exchangeGoogleCode,
  verifyGmailCredentials,
  sendApplicationEmail,
  parseRecipientList,
  isValidEmail
};
