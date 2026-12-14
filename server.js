const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// Load .env if present (without extra dependency)
const envPath = path.join(__dirname, '.env');
if (fs.existsSync(envPath)) {
  const lines = fs.readFileSync(envPath, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIndex = trimmed.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = trimmed.slice(0, eqIndex).trim();
    const val = trimmed.slice(eqIndex + 1).trim().replace(/^["']|["']$/g, '');
    if (key && !process.env[key]) {
      process.env[key] = val;
    }
  }
}

const express = require('express');
const multer = require('multer');

const {
  ROOT_DIR,
  DATA_FILE,
  ensureDataFile,
  readData,
  updateData,
  resolveResumePath
} = require('./src/jsonStore');

const {
  hasPasswordConfigured,
  setupPassword,
  loginWithPassword,
  changePassword,
  verifyToken,
  extractToken,
  requireAuth
} = require('./src/authService');

const {
  getGoogleClientCredentials,
  buildGoogleAuthUrl,
  exchangeGoogleCode,
  verifyGmailCredentials,
  sendApplicationEmail,
  parseRecipientList
} = require('./src/gmailService');

const {
  getWaStatus,
  connectWhatsApp,
  disconnectWhatsApp,
  autoRestoreSession,
  sendApplicationWhatsApp,
  parsePhoneList
} = require('./src/whatsappService');

const { ensurePwaIcons } = require('./src/pwaIconGenerator');

const app = express();
app.set('trust proxy', 1);
const PORT = Number(process.env.PORT) || 3000;
const UPLOADS_DIR = path.join(ROOT_DIR, 'uploads');
const oauthPendingStates = new Map();

ensureDataFile();
ensurePwaIcons(path.join(ROOT_DIR, 'public'));
if (!fs.existsSync(UPLOADS_DIR)) {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', req.headers.origin || '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-auth-token');
  if (req.method === 'OPTIONS') {
    return res.sendStatus(204);
  }
  return next();
});
app.use(express.json({ limit: '2mb' }));
app.use(express.static(path.join(ROOT_DIR, 'public')));

// Resume PDF upload storage
const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, UPLOADS_DIR),
  filename: (_req, file, cb) => {
    const safeBase = path.basename(file.originalname, path.extname(file.originalname)).replace(/[^a-zA-Z0-9._ -]/g, '_');
    cb(null, `${safeBase || 'Resume'}.pdf`);
  }
});

const upload = multer({
  storage,
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const isPdf = file.mimetype === 'application/pdf' || file.originalname.toLowerCase().endsWith('.pdf');
    if (!isPdf) {
      return cb(new Error('Only PDF files are allowed for the resume.'));
    }
    return cb(null, true);
  }
});

function personalizeBody(body, hrName, personalizeGreeting) {
  const cleanBody = String(body || '');
  const cleanHrName = String(hrName || '').trim();
  if (!personalizeGreeting || !cleanHrName) {
    return cleanBody;
  }
  return cleanBody.replace(/^Dear\s+Hiring\s+Team,/i, `Dear ${cleanHrName},`);
}

function buildSanitizedState(data, req) {
  const resumeAbsPath = resolveResumePath(data.template.resumePath);
  const resumeExists = Boolean(resumeAbsPath && fs.existsSync(resumeAbsPath));
  const { clientId, clientSecret, redirectUriOverride } = getGoogleClientCredentials(data.gmail);
  const dynamicRedirectUri = req
    ? computeGoogleRedirectUri(req, redirectUriOverride)
    : redirectUriOverride || `http://localhost:${PORT}/api/gmail/google/callback`;

  return {
    gmail: {
      authMethod: data.gmail.authMethod || 'google_oauth',
      email: data.gmail.email || '',
      senderName: data.gmail.senderName || 'Bhavesh Chandegra',
      connected: Boolean(data.gmail.connected),
      hasAppPassword: Boolean(data.gmail.appPassword),
      hasGoogleClientId: Boolean(clientId),
      hasGoogleClientSecret: Boolean(clientSecret),
      googleClientId: (data.gmail.googleOAuth && data.gmail.googleOAuth.clientId) || '',
      redirectUri: dynamicRedirectUri,
      lastVerifiedAt: data.gmail.lastVerifiedAt || null
    },
    whatsapp: {
      ...data.whatsapp,
      live: getWaStatus()
    },
    template: {
      subject: data.template.subject || '',
      body: data.template.body || '',
      resumePath: data.template.resumePath || '',
      resumeFileName: resumeAbsPath ? path.basename(resumeAbsPath) : '',
      resumeExists
    },
    history: data.history || [],
    jsonStorageFile: path.relative(ROOT_DIR, DATA_FILE)
  };
}

// Health check
app.get('/api/health', (_req, res) => {
  res.json({ ok: true, time: new Date().toISOString() });
});

// Auth endpoints
app.get('/api/auth/status', (req, res) => {
  const token = extractToken(req);
  res.json({
    ok: true,
    hasPassword: hasPasswordConfigured(),
    authenticated: verifyToken(token)
  });
});

app.post('/api/auth/setup', async (req, res) => {
  try {
    const token = await setupPassword(req.body.password);
    res.json({ ok: true, token });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.post('/api/auth/login', async (req, res) => {
  try {
    const token = await loginWithPassword(req.body.password);
    res.json({ ok: true, token });
  } catch (err) {
    res.status(401).json({ ok: false, error: err.message });
  }
});

app.post('/api/auth/change-password', requireAuth, async (req, res) => {
  try {
    const token = await changePassword(req.body.currentPassword, req.body.newPassword);
    res.json({ ok: true, token });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

const OAUTH_LOG_FILE = path.join(ROOT_DIR, 'data', 'oauth-debug.log');

function writeOAuthDebugLog(event, details = {}) {
  const entry = {
    time: new Date().toISOString(),
    event,
    ...details
  };
  console.log(`[Google OAuth] ${event}:`, JSON.stringify(entry));
  try {
    fs.mkdirSync(path.dirname(OAUTH_LOG_FILE), { recursive: true });
    fs.appendFileSync(OAUTH_LOG_FILE, `${JSON.stringify(entry)}\n`, 'utf8');
  } catch {}
}

function computeGoogleRedirectUri(req, redirectUriOverride) {
  if (redirectUriOverride) return redirectUriOverride;
  let host = String(req.get('host') || `localhost:${PORT}`);
  if (host.startsWith('127.0.0.1')) {
    host = host.replace(/^127\.0\.0\.1/, 'localhost');
  }
  return `${req.protocol}://${host}/api/gmail/google/callback`;
}

// App state
app.get('/api/state', requireAuth, (req, res) => {
  const data = readData();
  res.json({ ok: true, state: buildSanitizedState(data, req) });
});

// Gmail Google OAuth 2.0 + App Password connect / disconnect
app.post('/api/gmail/google/config', requireAuth, async (req, res) => {
  try {
    const clientId = String(req.body.clientId || '').trim();
    const clientSecret = String(req.body.clientSecret || '').trim();
    const senderName = String(req.body.senderName || 'Bhavesh Chandegra').trim();

    if (!clientId) {
      return res.status(400).json({ ok: false, error: 'Google OAuth Client ID is required.' });
    }

    const updated = await updateData((data) => {
      data.gmail.senderName = senderName || data.gmail.senderName;
      data.gmail.googleOAuth = {
        ...(data.gmail.googleOAuth || {}),
        clientId,
        clientSecret: clientSecret || (data.gmail.googleOAuth && data.gmail.googleOAuth.clientSecret) || ''
      };
      return data;
    });

    const creds = getGoogleClientCredentials(updated.gmail);
    if (!creds.clientSecret) {
      return res.status(400).json({ ok: false, error: 'Google OAuth Client Secret is required.' });
    }

    res.json({ ok: true, state: buildSanitizedState(updated) });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.get('/api/gmail/google/auth-url', requireAuth, (req, res) => {
  try {
    const data = readData();
    const { clientId, clientSecret, redirectUriOverride } = getGoogleClientCredentials(data.gmail);
    if (!clientId || !clientSecret) {
      return res.status(400).json({
        ok: false,
        error: 'Google OAuth keys missing in .env. Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in .env and restart the server.'
      });
    }

    // Prune expired OAuth states
    const now = Date.now();
    for (const [key, val] of oauthPendingStates.entries()) {
      if (now - val.createdAt > 10 * 60 * 1000) {
        oauthPendingStates.delete(key);
      }
    }

    const baseOrigin = `${req.protocol}://${req.get('host')}`;
    const redirectUri = computeGoogleRedirectUri(req, redirectUriOverride);
    const returnTo = String(req.query.returnTo || `${baseOrigin}/`).trim();
    const state = crypto.randomBytes(24).toString('hex');

    oauthPendingStates.set(state, { createdAt: now, redirectUri, returnTo });
    const url = buildGoogleAuthUrl({ clientId, redirectUri, state });

    writeOAuthDebugLog('auth_url_generated', {
      protocol: req.protocol,
      host: req.get('host'),
      clientId,
      redirectUri,
      returnTo,
      authUrl: url
    });

    res.json({ ok: true, url, redirectUri });
  } catch (err) {
    writeOAuthDebugLog('auth_url_error', { error: err.message });
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.get('/api/gmail/google/callback', async (req, res) => {
  const stateKey = String(req.query.state || '');
  const pending = oauthPendingStates.get(stateKey);
  oauthPendingStates.delete(stateKey);

  const fallbackHome = (pending && pending.returnTo) || '/';
  const buildRedirect = (params) => {
    const sep = fallbackHome.includes('?') ? '&' : '?';
    return `${fallbackHome}${sep}${new URLSearchParams(params).toString()}`;
  };

  if (req.query.error) {
    writeOAuthDebugLog('callback_google_error', {
      error: String(req.query.error),
      errorDescription: String(req.query.error_description || '')
    });
    return res.redirect(buildRedirect({ gmail_error: String(req.query.error) }));
  }

  if (!pending) {
    writeOAuthDebugLog('callback_expired_state', { queryKeys: Object.keys(req.query || {}) });
    return res.redirect(buildRedirect({ gmail_error: 'OAuth session expired. Please try Connect with Google again.' }));
  }

  const code = String(req.query.code || '');
  if (!code) {
    writeOAuthDebugLog('callback_missing_code');
    return res.redirect(buildRedirect({ gmail_error: 'Missing Google authorization code.' }));
  }

  try {
    const data = readData();
    const { clientId, clientSecret } = getGoogleClientCredentials(data.gmail);
    const tokens = await exchangeGoogleCode({
      code,
      clientId,
      clientSecret,
      redirectUri: pending.redirectUri
    });

    await updateData((d) => {
      const prevRefresh = d.gmail.googleOAuth && d.gmail.googleOAuth.refreshToken;
      d.gmail.authMethod = 'google_oauth';
      d.gmail.email = tokens.email;
      d.gmail.senderName = d.gmail.senderName || tokens.name || 'Bhavesh Chandegra';
      d.gmail.connected = true;
      d.gmail.lastVerifiedAt = new Date().toISOString();
      d.gmail.googleOAuth = {
        ...(d.gmail.googleOAuth || {}),
        clientId: '',
        clientSecret: '',
        refreshToken: tokens.refreshToken || prevRefresh || '',
        accessToken: tokens.accessToken,
        tokenExpiry: tokens.tokenExpiry
      };
      return d;
    });

    writeOAuthDebugLog('callback_success', {
      email: tokens.email,
      hasRefreshToken: Boolean(tokens.refreshToken)
    });

    return res.redirect(buildRedirect({ gmail_connected: '1', gmail_email: tokens.email }));
  } catch (err) {
    writeOAuthDebugLog('callback_exchange_error', { error: err.message });
    return res.redirect(buildRedirect({ gmail_error: err.message }));
  }
});

app.post('/api/gmail/connect', requireAuth, async (req, res) => {
  try {
    const email = String(req.body.email || '').trim();
    const appPassword = String(req.body.appPassword || '').trim();
    const senderName = String(req.body.senderName || 'Bhavesh Chandegra').trim();

    if (!email || !appPassword) {
      return res.status(400).json({ ok: false, error: 'Gmail address and App Password are required.' });
    }

    await verifyGmailCredentials({ email, appPassword });

    const updated = await updateData((data) => {
      data.gmail = {
        ...data.gmail,
        authMethod: 'app_password',
        email,
        appPassword: appPassword.replace(/\s+/g, ''),
        senderName,
        connected: true,
        lastVerifiedAt: new Date().toISOString()
      };
      return data;
    });

    res.json({ ok: true, state: buildSanitizedState(updated) });
  } catch (err) {
    res.status(400).json({
      ok: false,
      error: `Gmail verification failed: ${err.message}`
    });
  }
});

app.post('/api/gmail/disconnect', requireAuth, async (req, res) => {
  const updated = await updateData((data) => {
    data.gmail.connected = false;
    data.gmail.appPassword = '';
    if (data.gmail.googleOAuth) {
      data.gmail.googleOAuth.clientId = '';
      data.gmail.googleOAuth.clientSecret = '';
      data.gmail.googleOAuth.refreshToken = '';
      data.gmail.googleOAuth.accessToken = '';
      data.gmail.googleOAuth.tokenExpiry = null;
    }
    return data;
  });
  res.json({ ok: true, state: buildSanitizedState(updated, req) });
});

// WhatsApp connect / status / disconnect
app.get('/api/whatsapp/status', requireAuth, (_req, res) => {
  res.json({ ok: true, whatsapp: getWaStatus() });
});

app.post('/api/whatsapp/connect', requireAuth, async (req, res) => {
  try {
    const mode = req.body.mode === 'pairing' ? 'pairing' : 'qr';
    const phoneNumber = String(req.body.phoneNumber || '').trim();
    const defaultCountryCode = String(req.body.defaultCountryCode || '91').replace(/\D+/g, '') || '91';

    await updateData((data) => {
      data.whatsapp.defaultCountryCode = defaultCountryCode;
      if (phoneNumber) {
        data.whatsapp.phoneNumber = phoneNumber;
      }
      return data;
    });

    const status = await connectWhatsApp({ mode, phoneNumber, defaultCountryCode });
    res.json({ ok: true, whatsapp: status });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.post('/api/whatsapp/disconnect', requireAuth, async (_req, res) => {
  try {
    const status = await disconnectWhatsApp();
    res.json({ ok: true, whatsapp: status });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// Template & Resume management
app.put('/api/template', requireAuth, async (req, res) => {
  try {
    const subject = String(req.body.subject || '').trim();
    const body = String(req.body.body || '');
    const resumePath = req.body.resumePath !== undefined ? String(req.body.resumePath).trim() : undefined;

    if (!subject || !body.trim()) {
      return res.status(400).json({ ok: false, error: 'Subject and message content cannot be empty.' });
    }

    const updated = await updateData((data) => {
      data.template.subject = subject;
      data.template.body = body;
      if (resumePath) {
        data.template.resumePath = resumePath;
      }
      return data;
    });

    res.json({ ok: true, state: buildSanitizedState(updated) });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.post('/api/template/upload-resume', requireAuth, upload.single('resume'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ ok: false, error: 'Please select a PDF resume file.' });
    }
    const relPath = path.relative(ROOT_DIR, req.file.path).replace(/\\/g, '/');
    const updated = await updateData((data) => {
      data.template.resumePath = relPath;
      return data;
    });
    res.json({ ok: true, state: buildSanitizedState(updated) });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.get('/api/template/resume', requireAuth, (_req, res) => {
  const data = readData();
  const absPath = resolveResumePath(data.template.resumePath);
  if (!absPath || !fs.existsSync(absPath)) {
    return res.status(404).json({ ok: false, error: 'Resume PDF file not found.' });
  }
  return res.sendFile(absPath);
});

// Send Email to HR
app.post('/api/send/email', requireAuth, async (req, res) => {
  const data = readData();
  const recipients = parseRecipientList(req.body.hrEmail);
  if (recipients.length === 0) {
    return res.status(400).json({ ok: false, error: 'Please enter at least one HR email address.' });
  }

  const hrName = String(req.body.hrName || '').trim();
  const companyName = String(req.body.companyName || '').trim();
  const personalizeGreeting = Boolean(req.body.personalizeGreeting);
  const subject = String(req.body.subject || data.template.subject).trim();
  const rawBody = String(req.body.body || data.template.body);
  const body = personalizeBody(rawBody, hrName, personalizeGreeting);
  const resumeAbsPath = resolveResumePath(data.template.resumePath);

  const results = [];
  const historyEntries = [];

  for (const recipient of recipients) {
    try {
      const latestData = readData();
      const info = await sendApplicationEmail({
        gmailConfig: latestData.gmail,
        onTokenRefresh: async ({ accessToken, tokenExpiry }) => {
          await updateData((d) => {
            if (d.gmail && d.gmail.googleOAuth) {
              d.gmail.googleOAuth.accessToken = accessToken;
              d.gmail.googleOAuth.tokenExpiry = tokenExpiry;
            }
            return d;
          });
        },
        toEmail: recipient,
        subject,
        body,
        resumeAbsPath
      });
      const entry = {
        id: crypto.randomUUID(),
        channel: 'email',
        recipient,
        hrName,
        companyName,
        subject,
        resumeFileName: info.resumeFileName,
        status: 'sent',
        error: null,
        sentAt: new Date().toISOString()
      };
      historyEntries.push(entry);
      results.push({ recipient, ok: true, entry });
    } catch (err) {
      const entry = {
        id: crypto.randomUUID(),
        channel: 'email',
        recipient,
        hrName,
        companyName,
        subject,
        resumeFileName: resumeAbsPath ? path.basename(resumeAbsPath) : '',
        status: 'failed',
        error: err.message,
        sentAt: new Date().toISOString()
      };
      historyEntries.push(entry);
      results.push({ recipient, ok: false, error: err.message, entry });
    }
  }

  const updated = await updateData((d) => {
    d.history = [...historyEntries.reverse(), ...(d.history || [])].slice(0, 200);
    return d;
  });

  const allFailed = results.every((r) => !r.ok);
  res.status(allFailed ? 400 : 200).json({
    ok: !allFailed,
    results,
    state: buildSanitizedState(updated),
    error: allFailed ? results[0].error : undefined
  });
});

// Send WhatsApp to HR
app.post('/api/send/whatsapp', requireAuth, async (req, res) => {
  const data = readData();
  const recipients = parsePhoneList(req.body.hrPhone);
  if (recipients.length === 0) {
    return res.status(400).json({ ok: false, error: 'Please enter at least one HR WhatsApp number.' });
  }

  const hrName = String(req.body.hrName || '').trim();
  const companyName = String(req.body.companyName || '').trim();
  const personalizeGreeting = Boolean(req.body.personalizeGreeting);
  const subject = String(req.body.subject || data.template.subject).trim();
  const rawBody = String(req.body.body || data.template.body);
  const body = personalizeBody(rawBody, hrName, personalizeGreeting);
  const resumeAbsPath = resolveResumePath(data.template.resumePath);
  const defaultCountryCode = (data.whatsapp && data.whatsapp.defaultCountryCode) || '91';

  const results = [];
  const historyEntries = [];

  for (const phone of recipients) {
    try {
      const info = await sendApplicationWhatsApp({
        toPhone: phone,
        defaultCountryCode,
        subject,
        body,
        resumeAbsPath
      });
      const entry = {
        id: crypto.randomUUID(),
        channel: 'whatsapp',
        recipient: `+${info.phoneNumber}`,
        hrName,
        companyName,
        subject,
        resumeFileName: info.resumeFileName,
        status: 'sent',
        error: null,
        sentAt: new Date().toISOString()
      };
      historyEntries.push(entry);
      results.push({ recipient: phone, ok: true, entry });
    } catch (err) {
      const entry = {
        id: crypto.randomUUID(),
        channel: 'whatsapp',
        recipient: phone,
        hrName,
        companyName,
        subject,
        resumeFileName: resumeAbsPath ? path.basename(resumeAbsPath) : '',
        status: 'failed',
        error: err.message,
        sentAt: new Date().toISOString()
      };
      historyEntries.push(entry);
      results.push({ recipient: phone, ok: false, error: err.message, entry });
    }
  }

  const updated = await updateData((d) => {
    d.history = [...historyEntries.reverse(), ...(d.history || [])].slice(0, 200);
    return d;
  });

  const allFailed = results.every((r) => !r.ok);
  res.status(allFailed ? 400 : 200).json({
    ok: !allFailed,
    results,
    state: buildSanitizedState(updated),
    error: allFailed ? results[0].error : undefined
  });
});

// History management
app.delete('/api/history/:id', requireAuth, async (req, res) => {
  const updated = await updateData((d) => {
    d.history = (d.history || []).filter((item) => item.id !== req.params.id);
    return d;
  });
  res.json({ ok: true, state: buildSanitizedState(updated) });
});

app.delete('/api/history', requireAuth, async (_req, res) => {
  const updated = await updateData((d) => {
    d.history = [];
    return d;
  });
  res.json({ ok: true, state: buildSanitizedState(updated) });
});

// Error handler (including multer errors)
app.use((err, _req, res, _next) => {
  res.status(400).json({ ok: false, error: err.message || 'Request failed.' });
});

// SPA fallback
app.get('*', (_req, res) => {
  res.sendFile(path.join(ROOT_DIR, 'public', 'index.html'));
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`HR Apply Hub running at http://localhost:${PORT}`);
  console.log(`JSON data stored in: ${DATA_FILE}`);
  autoRestoreSession().catch(() => {});
});
