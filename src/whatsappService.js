const fs = require('fs');
const path = require('path');
const QRCode = require('qrcode');
const pino = require('pino');
const { ROOT_DIR, readData, updateData } = require('./jsonStore');

const WA_AUTH_DIR = path.join(ROOT_DIR, 'data', 'wa-auth');
const WA_LOG_FILE = path.join(ROOT_DIR, 'data', 'wa-debug.log');

function writeWaDebugLog(event, details = {}) {
  const entry = {
    time: new Date().toISOString(),
    event,
    ...details
  };
  console.log(`[WhatsApp] ${event}:`, JSON.stringify(entry));
  try {
    fs.mkdirSync(path.dirname(WA_LOG_FILE), { recursive: true });
    fs.appendFileSync(WA_LOG_FILE, `${JSON.stringify(entry)}\n`, 'utf8');
  } catch {}
}

let sock = null;
let isConnecting = false;
let manualDisconnect = false;

const waState = {
  status: 'disconnected', // 'disconnected' | 'connecting' | 'qr' | 'pairing' | 'connected'
  qrDataUrl: null,
  pairingCode: null,
  connectedNumber: null,
  lastError: null,
  updatedAt: new Date().toISOString()
};

function setWaState(patch) {
  Object.assign(waState, patch, { updatedAt: new Date().toISOString() });
}

function getWaStatus() {
  return { ...waState };
}

function normalizePhoneNumber(rawPhone, defaultCountryCode = '91') {
  let digits = String(rawPhone || '').replace(/\D+/g, '');
  if (!digits) {
    throw new Error('Please enter a valid WhatsApp phone number.');
  }
  if (digits.startsWith('00')) {
    digits = digits.slice(2);
  }
  // Handle leading single zero for 11-digit local numbers like 09876543210
  if (digits.length === 11 && digits.startsWith('0')) {
    digits = digits.slice(1);
  }
  const cleanCountry = String(defaultCountryCode || '91').replace(/\D+/g, '') || '91';
  if (digits.length === 10) {
    digits = `${cleanCountry}${digits}`;
  }
  if (digits.length < 10 || digits.length > 15) {
    throw new Error(`Invalid phone number length: "${rawPhone}"`);
  }
  return digits;
}

function parsePhoneList(rawInput) {
  return String(rawInput || '')
    .split(/[\n,;]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

async function loadBaileys() {
  const mod = await import('@whiskeysockets/baileys');
  const makeWASocket = mod.default?.default || mod.default || mod.makeWASocket;
  const useMultiFileAuthState = mod.useMultiFileAuthState || mod.default?.useMultiFileAuthState;
  const DisconnectReason = mod.DisconnectReason || mod.default?.DisconnectReason;
  const fetchLatestBaileysVersion = mod.fetchLatestBaileysVersion || mod.default?.fetchLatestBaileysVersion;
  const Browsers = mod.Browsers || mod.default?.Browsers;

  if (typeof makeWASocket !== 'function' || typeof useMultiFileAuthState !== 'function') {
    throw new Error('Failed to load @whiskeysockets/baileys exports.');
  }

  return {
    makeWASocket,
    useMultiFileAuthState,
    DisconnectReason,
    fetchLatestBaileysVersion,
    Browsers
  };
}

async function connectWhatsApp({ mode = 'qr', phoneNumber = '', defaultCountryCode = '91' } = {}) {
  if (isConnecting) {
    return getWaStatus();
  }

  manualDisconnect = false;
  isConnecting = true;
  setWaState({
    status: 'connecting',
    qrDataUrl: null,
    pairingCode: null,
    lastError: null
  });

  try {
    if (!fs.existsSync(WA_AUTH_DIR)) {
      fs.mkdirSync(WA_AUTH_DIR, { recursive: true });
    }

    // Close existing socket if reconnecting
    if (sock) {
      try {
        sock.end(undefined);
      } catch {}
      sock = null;
    }

    const { makeWASocket, useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion, Browsers } = await loadBaileys();
    const { state, saveCreds } = await useMultiFileAuthState(WA_AUTH_DIR);

    let version;
    try {
      const latest = await fetchLatestBaileysVersion();
      version = latest && latest.version;
    } catch {
      version = undefined;
    }

    const logger = pino({ level: 'silent' });
    const socketConfig = {
      auth: state,
      logger,
      printQRInTerminal: false,
      browser: Browsers ? Browsers.macOS('Chrome') : ['Mac OS', 'Chrome', '14.4.1'],
      syncFullHistory: false
    };
    if (version) {
      socketConfig.version = version;
    }

    sock = makeWASocket(socketConfig);
    sock.ev.on('creds.update', saveCreds);

    // If user requested Pairing Code mode and isn't registered yet
    if (mode === 'pairing' && !state.creds.registered) {
      const normalized = normalizePhoneNumber(phoneNumber, defaultCountryCode);
      setTimeout(async () => {
        try {
          if (sock && !state.creds.registered) {
            const code = await sock.requestPairingCode(normalized);
            const formatted = code && code.match(/.{1,4}/g) ? code.match(/.{1,4}/g).join('-') : code;
            setWaState({
              status: 'pairing',
              pairingCode: formatted,
              qrDataUrl: null,
              lastError: null
            });
          }
        } catch (err) {
          setWaState({
            status: 'disconnected',
            lastError: `Pairing code error: ${err.message}`
          });
        }
      }, 1500);
    }

    sock.ev.on('connection.update', async (update) => {
      const { connection, lastDisconnect, qr } = update;

      if (qr && mode !== 'pairing') {
        try {
          const qrDataUrl = await QRCode.toDataURL(qr, { width: 320, margin: 2 });
          setWaState({
            status: 'qr',
            qrDataUrl,
            pairingCode: null,
            lastError: null
          });
        } catch (err) {
          setWaState({ lastError: `Failed to render QR: ${err.message}` });
        }
      }

      if (connection === 'open') {
        isConnecting = false;
        const rawJid = sock?.user?.id || '';
        const connectedNum = rawJid.split(':')[0].split('@')[0] || '';
        setWaState({
          status: 'connected',
          qrDataUrl: null,
          pairingCode: null,
          connectedNumber: connectedNum,
          lastError: null
        });

        await updateData((data) => {
          data.whatsapp.connected = true;
          data.whatsapp.phoneNumber = connectedNum || data.whatsapp.phoneNumber;
          data.whatsapp.lastConnectedAt = new Date().toISOString();
          return data;
        }).catch(() => {});
      }

      if (connection === 'close') {
        isConnecting = false;
        const statusCode = lastDisconnect?.error?.output?.statusCode;
        const loggedOutCode = DisconnectReason ? DisconnectReason.loggedOut : 401;
        const shouldReconnect = !manualDisconnect && statusCode !== loggedOutCode;

        if (statusCode === loggedOutCode) {
          clearAuthDir();
          setWaState({
            status: 'disconnected',
            qrDataUrl: null,
            pairingCode: null,
            connectedNumber: null,
            lastError: 'WhatsApp session logged out. Please reconnect.'
          });
          await updateData((data) => {
            data.whatsapp.connected = false;
            return data;
          }).catch(() => {});
        } else if (shouldReconnect) {
          setWaState({
            status: 'connecting',
            lastError: lastDisconnect?.error?.message || null
          });
          setTimeout(() => {
            connectWhatsApp({ mode: 'qr' }).catch(() => {});
          }, 2500);
        } else {
          setWaState({
            status: 'disconnected',
            qrDataUrl: null,
            pairingCode: null,
            connectedNumber: null
          });
        }
      }
    });

    return getWaStatus();
  } catch (err) {
    isConnecting = false;
    setWaState({
      status: 'disconnected',
      qrDataUrl: null,
      pairingCode: null,
      lastError: err.message
    });
    throw err;
  }
}

function clearAuthDir() {
  try {
    if (fs.existsSync(WA_AUTH_DIR)) {
      fs.rmSync(WA_AUTH_DIR, { recursive: true, force: true });
    }
  } catch {}
}

async function disconnectWhatsApp() {
  manualDisconnect = true;
  isConnecting = false;
  if (sock) {
    try {
      await sock.logout();
    } catch {
      try {
        sock.end(undefined);
      } catch {}
    }
    sock = null;
  }
  clearAuthDir();
  setWaState({
    status: 'disconnected',
    qrDataUrl: null,
    pairingCode: null,
    connectedNumber: null,
    lastError: null
  });
  await updateData((data) => {
    data.whatsapp.connected = false;
    return data;
  });
  return getWaStatus();
}

async function autoRestoreSession() {
  const credsPath = path.join(WA_AUTH_DIR, 'creds.json');
  if (fs.existsSync(credsPath)) {
    try {
      await connectWhatsApp({ mode: 'qr' });
    } catch (err) {
      setWaState({ lastError: `Auto-restore failed: ${err.message}` });
    }
  } else {
    const data = readData();
    if (data.whatsapp && data.whatsapp.connected) {
      await updateData((d) => {
        d.whatsapp.connected = false;
        return d;
      }).catch(() => {});
    }
  }
}

async function sendApplicationWhatsApp({ toPhone, defaultCountryCode = '91', subject, body, resumeAbsPath }) {
  if (!sock || waState.status !== 'connected') {
    throw new Error('WhatsApp is not connected yet. Connect your WhatsApp number in the Connect tab first.');
  }

  if (!resumeAbsPath || !fs.existsSync(resumeAbsPath)) {
    throw new Error(`Resume PDF not found at: ${resumeAbsPath || '(empty)'}`);
  }

  const digits = normalizePhoneNumber(toPhone, defaultCountryCode);
  let targetJid = `${digits}@s.whatsapp.net`;

  try {
    const results = await sock.onWhatsApp(targetJid);
    writeWaDebugLog('on_whatsapp_check', { digits, results });
    if (Array.isArray(results) && results.length > 0) {
      if (!results[0].exists) {
        throw new Error(`Number +${digits} is not registered on WhatsApp.`);
      }
      targetJid = results[0].jid || targetJid;
    }
  } catch (err) {
    writeWaDebugLog('on_whatsapp_error', { digits, error: err.message });
    if (err.message.includes('not registered on WhatsApp')) {
      throw err;
    }
    // Proceed with default JID if lookup fails transiently
  }

  const cleanSubject = String(subject || '').trim();
  const cleanBody = String(body || '').trim();
  const formattedText = cleanSubject ? `*${cleanSubject}*\n\n${cleanBody}` : cleanBody;

  try {
    // 1. Send formatted cover message
    await sock.sendMessage(targetJid, { text: formattedText });
    writeWaDebugLog('send_text_ok', { targetJid });

    // 2. Send PDF resume attachment directly
    const pdfBuffer = fs.readFileSync(resumeAbsPath);
    const resumeFileName = path.basename(resumeAbsPath);

    await sock.sendMessage(targetJid, {
      document: pdfBuffer,
      mimetype: 'application/pdf',
      fileName: resumeFileName
    });
    writeWaDebugLog('send_pdf_ok', { targetJid, resumeFileName });

    return {
      jid: targetJid,
      phoneNumber: digits,
      resumeFileName
    };
  } catch (err) {
    writeWaDebugLog('send_failed', {
      targetJid,
      error: err.message,
      statusCode: err?.output?.statusCode || err?.data || null,
      stack: err?.stack ? String(err.stack).split('\n').slice(0, 4).join(' | ') : null
    });
    if (String(err.message).toLowerCase() === 'bad-request') {
      throw new Error(
        'WhatsApp returned "bad-request" (400). Run "npm install" to upgrade Baileys to v7, then Disconnect and Reconnect WhatsApp once.'
      );
    }
    throw err;
  }
}

module.exports = {
  getWaStatus,
  connectWhatsApp,
  disconnectWhatsApp,
  autoRestoreSession,
  sendApplicationWhatsApp,
  normalizePhoneNumber,
  parsePhoneList
};
