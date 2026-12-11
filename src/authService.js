const crypto = require('crypto');
const { readData, updateData } = require('./jsonStore');

const TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

function hashPassword(password, salt) {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}

function hasPasswordConfigured() {
  const data = readData();
  return Boolean(data.auth && data.auth.passwordHash && data.auth.salt);
}

async function setupPassword(password) {
  if (!password || String(password).trim().length < 4) {
    throw new Error('Password must be at least 4 characters long.');
  }

  const cleanPassword = String(password);
  const current = readData();
  if (current.auth && current.auth.passwordHash) {
    throw new Error('Password is already set. Please login instead.');
  }

  const salt = crypto.randomBytes(16).toString('hex');
  const passwordHash = hashPassword(cleanPassword, salt);
  const sessionSecret = crypto.randomBytes(32).toString('hex');

  const updated = await updateData((data) => {
    data.auth = {
      passwordHash,
      salt,
      sessionSecret,
      createdAt: new Date().toISOString()
    };
    return data;
  });

  return issueToken(updated.auth.sessionSecret);
}

function verifyPassword(password, auth) {
  if (!auth || !auth.passwordHash || !auth.salt) return false;
  const derivedHex = hashPassword(String(password || ''), auth.salt);
  const expectedBuf = Buffer.from(auth.passwordHash, 'hex');
  const actualBuf = Buffer.from(derivedHex, 'hex');
  if (expectedBuf.length !== actualBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, actualBuf);
}

async function loginWithPassword(password) {
  const data = readData();
  if (!data.auth || !data.auth.passwordHash) {
    throw new Error('No password configured yet. Please create a password first.');
  }
  if (!verifyPassword(password, data.auth)) {
    throw new Error('Invalid password.');
  }

  let secret = data.auth.sessionSecret;
  if (!secret) {
    secret = crypto.randomBytes(32).toString('hex');
    await updateData((d) => {
      d.auth.sessionSecret = secret;
      return d;
    });
  }

  return issueToken(secret);
}

async function changePassword(currentPassword, newPassword) {
  if (!newPassword || String(newPassword).trim().length < 4) {
    throw new Error('New password must be at least 4 characters long.');
  }

  const data = readData();
  if (!verifyPassword(currentPassword, data.auth)) {
    throw new Error('Current password is incorrect.');
  }

  const salt = crypto.randomBytes(16).toString('hex');
  const passwordHash = hashPassword(String(newPassword), salt);
  const sessionSecret = crypto.randomBytes(32).toString('hex');

  await updateData((d) => {
    d.auth = {
      ...d.auth,
      passwordHash,
      salt,
      sessionSecret,
      updatedAt: new Date().toISOString()
    };
    return d;
  });

  return issueToken(sessionSecret);
}

function issueToken(sessionSecret) {
  const payload = Buffer.from(
    JSON.stringify({ exp: Date.now() + TOKEN_TTL_MS, rnd: crypto.randomBytes(8).toString('hex') })
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', sessionSecret).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifyToken(token) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return false;
  const data = readData();
  const secret = data.auth && data.auth.sessionSecret;
  if (!secret) return false;

  const [payload, sig] = token.split('.');
  if (!payload || !sig) return false;

  const expectedSig = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length) return false;
  if (!crypto.timingSafeEqual(sigBuf, expectedBuf)) return false;

  try {
    const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return Boolean(decoded.exp && decoded.exp > Date.now());
  } catch {
    return false;
  }
}

function extractToken(req) {
  const authHeader = req.headers.authorization || '';
  if (authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  if (req.headers['x-auth-token']) {
    return String(req.headers['x-auth-token']).trim();
  }
  if (req.query && req.query.token) {
    return String(req.query.token).trim();
  }
  return '';
}

function requireAuth(req, res, next) {
  const token = extractToken(req);
  if (!verifyToken(token)) {
    return res.status(401).json({ ok: false, error: 'Unauthorized. Please unlock with your password.' });
  }
  return next();
}

module.exports = {
  hasPasswordConfigured,
  setupPassword,
  loginWithPassword,
  changePassword,
  verifyToken,
  extractToken,
  requireAuth
};
