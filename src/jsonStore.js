const fs = require('fs');
const path = require('path');

const ROOT_DIR = path.resolve(__dirname, '..');
const DATA_DIR = path.join(ROOT_DIR, 'data');
const DATA_FILE = path.join(DATA_DIR, 'app-data.json');
const EXAMPLE_FILE = path.join(DATA_DIR, 'app-data.example.json');

const DEFAULT_DATA = {
  auth: {
    passwordHash: null,
    salt: null,
    sessionSecret: null,
    createdAt: null
  },
  gmail: {
    authMethod: 'google_oauth',
    email: '',
    appPassword: '',
    senderName: 'Bhavesh Chandegra',
    connected: false,
    lastVerifiedAt: null,
    googleOAuth: {
      clientId: '',
      clientSecret: '',
      refreshToken: '',
      accessToken: '',
      tokenExpiry: null
    }
  },
  whatsapp: {
    phoneNumber: '',
    defaultCountryCode: '91',
    connected: false,
    lastConnectedAt: null
  },
  template: {
    subject: 'Application for PHP & Laravel Developer Position',
    body: [
      'Dear Hiring Team,',
      '',
      'I am a PHP & Laravel Developer with 2.7+ years of professional experience in web application development.',
      '',
      'I have hands-on experience in PHP, Laravel, MySQL, REST APIs, JavaScript, AJAX, and database management. I have worked on complex business applications, SaaS-based projects, backend development, and third-party API integrations.',
      '',
      'I am actively looking for an opportunity to contribute my technical skills and experience to your organization. I would appreciate the opportunity to discuss how my skills and experience align with your requirements.',
      '',
      'Please find my resume attached for your consideration.',
      '',
      'Thank you for your time and consideration.',
      '',
      'Best Regards,',
      'Bhavesh Chandegra',
      'PHP & Laravel Developer',
      'Contact: +91 6354127547',
      'Location: Surat, Gujarat'
    ].join('\n'),
    resumePath: 'Bhavesh Chandegra - Laravel Developer.pdf'
  },
  history: []
};

let writeQueue = Promise.resolve();

function cloneDefault() {
  return JSON.parse(JSON.stringify(DEFAULT_DATA));
}

function mergeWithDefaults(parsed) {
  const base = cloneDefault();
  const parsedGmail = parsed.gmail || {};
  return {
    auth: { ...base.auth, ...(parsed.auth || {}) },
    gmail: {
      ...base.gmail,
      ...parsedGmail,
      googleOAuth: {
        ...base.gmail.googleOAuth,
        ...(parsedGmail.googleOAuth || {})
      }
    },
    whatsapp: { ...base.whatsapp, ...(parsed.whatsapp || {}) },
    template: { ...base.template, ...(parsed.template || {}) },
    history: Array.isArray(parsed.history) ? parsed.history : []
  };
}

function ensureDataFile() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(DATA_FILE)) {
    if (fs.existsSync(EXAMPLE_FILE)) {
      fs.copyFileSync(EXAMPLE_FILE, DATA_FILE);
    } else {
      fs.writeFileSync(DATA_FILE, JSON.stringify(cloneDefault(), null, 2), 'utf8');
    }
  }
}

function readData() {
  ensureDataFile();
  try {
    const raw = fs.readFileSync(DATA_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return mergeWithDefaults(parsed);
  } catch (err) {
    throw new Error(`Failed to read JSON store (${DATA_FILE}): ${err.message}`);
  }
}

function writeDataSync(data) {
  ensureDataFile();
  const normalized = mergeWithDefaults(data);
  const tmpFile = `${DATA_FILE}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(normalized, null, 2), 'utf8');
  fs.renameSync(tmpFile, DATA_FILE);
  return normalized;
}

function updateData(updater) {
  const next = writeQueue.then(() => {
    const current = readData();
    const updated = updater(current) || current;
    return writeDataSync(updated);
  });
  writeQueue = next.catch(() => {});
  return next;
}

function resolveResumePath(resumePath) {
  if (!resumePath) return '';
  return path.isAbsolute(resumePath) ? resumePath : path.resolve(ROOT_DIR, resumePath);
}

module.exports = {
  ROOT_DIR,
  DATA_FILE,
  ensureDataFile,
  readData,
  updateData,
  resolveResumePath
};
