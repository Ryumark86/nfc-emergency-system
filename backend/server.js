require('dotenv').config();

const express = require('express');
const twilio = require('twilio');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');
const QRCode = require('qrcode');

const {
  initStorage,
  listRecords,
  getRecord,
  saveRecord,
  isPostgres
} = require('./storage');
const { uploadPhoto, saveBackupSnapshot } = require('./object-storage');

const uploadDir = process.env.UPLOAD_DIR || path.join(__dirname, 'public', 'uploads');
fs.mkdirSync(uploadDir, { recursive: true });

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));
app.use('/uploads', express.static(uploadDir));

const twilioClient = process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN
  ? twilio(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN)
  : null;
const formPin = process.env.FORM_PIN;
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (!file.mimetype.startsWith('image/')) return cb(new Error('Only image files are allowed'));
    cb(null, true);
  }
});
const lastNotify = new Map();
const NOTIFY_COOLDOWN_MS = 10 * 60 * 1000;

function safeEqual(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string' || !provided || !expected) {
    return false;
  }
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function pinValid(provided) {
  return safeEqual(provided, formPin);
}

function backupTokenValid(provided) {
  if (safeEqual(provided, process.env.BACKUP_TOKEN)) return true;
  return pinValid(provided);
}

function asyncHandler(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
}

function publicBase(req) {
  return (process.env.PUBLIC_BASE_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
}

function recordUrl(req, tagId) {
  return `${publicBase(req)}/view.html?tagId=${encodeURIComponent(tagId)}`;
}

function emergencyUrl(req, tagId) {
  return `${publicBase(req)}/emergency.html?tagId=${encodeURIComponent(tagId)}`;
}

app.get('/health', (req, res) => {
  res.json({ status: 'ok', storage: isPostgres() ? 'postgres' : 'json' });
});

app.post('/api/verify-pin', (req, res) => {
  if (pinValid(req.body.pin)) return res.json({ status: 'ok' });
  res.status(401).json({ error: 'Invalid PIN' });
});

app.post('/api/upload', upload.single('photo'), asyncHandler(async (req, res) => {
  if (!pinValid(req.body.pin)) return res.status(401).json({ error: 'Invalid PIN' });
  if (!req.file) return res.status(400).json({ error: 'No photo uploaded' });
  try {
    const url = await uploadPhoto(req.file, uploadDir);
    res.json({ url });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
}));

async function sendQr(res, url) {
  try {
    const png = await QRCode.toBuffer(url, { width: 256, margin: 2 });
    res.type('png').set('Cache-Control', 'public, max-age=3600').send(png);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

app.get('/api/qr/:tagId', asyncHandler(async (req, res) => {
  if (!(await getRecord(req.params.tagId))) return res.status(404).json({ error: 'Record not found' });
  await sendQr(res, recordUrl(req, req.params.tagId));
}));

app.get('/api/qr-public/:tagId', asyncHandler(async (req, res) => {
  if (!(await getRecord(req.params.tagId))) return res.status(404).json({ error: 'Record not found' });
  await sendQr(res, emergencyUrl(req, req.params.tagId));
}));

app.get('/', (req, res) => {
  res.redirect('/view.html');
});

app.get('/api', (req, res) => {
  res.json({
    message: 'NFC Emergency backend',
    endpoints: [
      'GET /health',
      'GET /api/records (PIN header x-form-pin)',
      'GET /api/records/:tagId',
      'GET /api/qr/:tagId',
      'GET /api/qr-public/:tagId',
      'GET /api/backup (backup token or PIN)',
      'POST /api/verify-pin',
      'POST /api/upload',
      'POST /api/records',
      'POST /api/notify/:tagId'
    ],
    storage: isPostgres() ? 'postgres' : 'json',
    formUrl: '/form.html',
    viewerUrl: '/view.html',
    emergencyUrl: '/emergency.html'
  });
});

app.get('/api/records', asyncHandler(async (req, res) => {
  if (!pinValid(req.get('x-form-pin'))) return res.status(401).json({ error: 'Invalid PIN' });
  res.json(await listRecords());
}));

app.post('/api/records', asyncHandler(async (req, res) => {
  const { tagId, type, name, details, emergencyContact, emergencyContacts, pin } = req.body;
  if (!pinValid(pin)) return res.status(401).json({ error: 'Invalid PIN' });
  if (!tagId || !type || !name || !emergencyContact) {
    return res.status(400).json({ error: 'tagId, type, name and emergencyContact are required' });
  }
  if (!/^[0-9a-f]+$/i.test(tagId)) {
    return res.status(400).json({ error: 'tagId must be hexadecimal' });
  }
  await saveRecord({
    tagId,
    type,
    name,
    details: details || {},
    emergencyContact,
    emergencyContacts: Array.isArray(emergencyContacts) ? emergencyContacts : []
  });
  try {
    await saveBackupSnapshot(await listRecords());
  } catch (err) {
    console.error('Backup snapshot failed:', err.message);
  }
  res.json({ status: 'saved', tagId });
}));

app.get('/api/records/:tagId', asyncHandler(async (req, res) => {
  const record = await getRecord(req.params.tagId);
  if (!record) return res.status(404).json({ error: 'Record not found' });
  res.json(record);
}));

app.get('/api/backup', asyncHandler(async (req, res) => {
  const provided = req.get('x-backup-token') || req.get('x-form-pin') || '';
  if (!backupTokenValid(provided)) return res.status(401).json({ error: 'Invalid backup token' });
  const records = await listRecords();
  const date = new Date().toISOString().slice(0, 10);
  res.setHeader('Content-Disposition', `attachment; filename="nfc-records-backup-${date}.json"`);
  res.type('application/json').send(JSON.stringify(records, null, 2));
}));

app.post('/api/notify/:tagId', asyncHandler(async (req, res) => {
  const record = await getRecord(req.params.tagId);
  if (!record) return res.status(404).json({ error: 'Record not found' });
  if (!twilioClient || !process.env.TWILIO_FROM_NUMBER) {
    return res.status(503).json({ error: 'SMS is not configured' });
  }
  const tagId = req.params.tagId;
  const lastSent = lastNotify.get(tagId) || 0;
  if (Date.now() - lastSent < NOTIFY_COOLDOWN_MS) {
    return res.status(429).json({ error: 'Please wait before sending another alert' });
  }
  try {
    const message = await twilioClient.messages.create({
      body: `NFC scan alert: ${record.name} (${record.type}). Details: ${JSON.stringify(record.details)}`,
      from: process.env.TWILIO_FROM_NUMBER,
      to: record.emergencyContact
    });
    lastNotify.set(tagId, Date.now());
    res.json({ status: 'sent', sid: message.sid });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}));

app.use((err, req, res, next) => {
  console.error(err);
  if (err instanceof multer.MulterError || err.message === 'Only image files are allowed') {
    return res.status(400).json({ error: err.message });
  }
  res.status(500).json({ error: err.message || 'Server error' });
});

async function start() {
  await initStorage();
  const port = process.env.PORT || 3000;
  app.listen(port, () => {
    console.log(`Backend listening on ${port} (${isPostgres() ? 'postgres' : 'json'})`);
  });
}

start().catch((err) => {
  console.error('Failed to start backend:', err);
  process.exit(1);
});
