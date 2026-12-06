const express = require('express');
const twilio = require('twilio');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');
const QRCode = require('qrcode');
require('dotenv').config();

const dataDir = process.env.DATA_DIR || path.join(__dirname, 'data');
const uploadDir = process.env.UPLOAD_DIR || path.join(__dirname, 'public', 'uploads');
const recordsPath = path.join(dataDir, 'records.json');
fs.mkdirSync(dataDir, { recursive: true });
fs.mkdirSync(uploadDir, { recursive: true });
if (!fs.existsSync(recordsPath)) fs.writeFileSync(recordsPath, JSON.stringify({}, null, 2));
const records = JSON.parse(fs.readFileSync(recordsPath, 'utf8'));
const app = express();
app.set('trust proxy', 1);
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));
app.use('/uploads', express.static(uploadDir));

const twilioClient = process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN
  ? twilio(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN)
  : null;
const formPin = process.env.FORM_PIN;
const upload = multer({
  dest: uploadDir,
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (!file.mimetype.startsWith('image/')) return cb(new Error('Only image files are allowed'));
    cb(null, true);
  }
});

function pinValid(provided) {
  if (!formPin || typeof provided !== 'string') return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(formPin);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function publicBase(req) {
  return (process.env.PUBLIC_BASE_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
}

function recordUrl(req, tagId) {
  return `${publicBase(req)}/view.html?tagId=${encodeURIComponent(tagId)}`;
}

app.post('/api/verify-pin', (req, res) => {
  if (pinValid(req.body.pin)) return res.json({ status: 'ok' });
  res.status(401).json({ error: 'Invalid PIN' });
});

app.post('/api/upload', upload.single('photo'), (req, res) => {
  if (!pinValid(req.body.pin)) {
    if (req.file) fs.unlinkSync(req.file.path);
    return res.status(401).json({ error: 'Invalid PIN' });
  }
  if (!req.file) return res.status(400).json({ error: 'No photo uploaded' });
  const ext = path.extname(req.file.originalname) || '.png';
  const filename = req.file.filename + ext;
  fs.renameSync(req.file.path, path.join(uploadDir, filename));
  res.json({ url: '/uploads/' + filename });
});

async function sendQr(res, url) {
  try {
    const png = await QRCode.toBuffer(url, { width: 256, margin: 2 });
    res.type('png').set('Cache-Control', 'public, max-age=3600').send(png);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

app.get('/api/qr/:tagId', async (req, res) => {
  if (!records[req.params.tagId]) return res.status(404).json({ error: 'Record not found' });
  await sendQr(res, recordUrl(req, req.params.tagId));
});

app.get('/api/qr-public/:tagId', async (req, res) => {
  const tagId = req.params.tagId;
  if (!records[tagId]) return res.status(404).json({ error: 'Record not found' });
  const url = `${publicBase(req)}/emergency.html?tagId=${encodeURIComponent(tagId)}`;
  await sendQr(res, url);
});

app.get('/', (req, res) => {
  res.redirect('/view.html');
});

app.get('/api', (req, res) => {
  res.json({
    message: 'NFC Emergency backend',
    endpoints: ['GET /api/records', 'GET /api/records/:tagId', 'GET /api/qr/:tagId', 'GET /api/qr-public/:tagId', 'POST /api/verify-pin', 'POST /api/upload', 'POST /api/records', 'POST /api/notify/:tagId'],
    formUrl: '/form.html',
    viewerUrl: '/view.html',
    emergencyUrl: '/emergency.html',
    sampleTagIds: Object.keys(records)
  });
});

app.get('/api/records', (req, res) => {
  res.json(records);
});

app.post('/api/records', (req, res) => {
  const { tagId, type, name, details, emergencyContact, emergencyContacts, pin } = req.body;
  if (!pinValid(pin)) return res.status(401).json({ error: 'Invalid PIN' });
  if (!tagId || !type || !name || !emergencyContact) {
    return res.status(400).json({ error: 'tagId, type, name and emergencyContact are required' });
  }
  records[tagId] = { type, name, details: details || {}, emergencyContact, emergencyContacts: emergencyContacts || [] };
  fs.writeFileSync(recordsPath, JSON.stringify(records, null, 2));
  res.json({ status: 'saved', tagId });
});

app.get('/api/records/:tagId', (req, res) => {
  const record = records[req.params.tagId];
  if (!record) return res.status(404).json({ error: 'Record not found' });
  res.json(record);
});

app.post('/api/notify/:tagId', async (req, res) => {
  const record = records[req.params.tagId];
  if (!record) return res.status(404).json({ error: 'Record not found' });
  if (!twilioClient || !process.env.TWILIO_FROM_NUMBER) {
    return res.status(503).json({ error: 'SMS is not configured' });
  }
  try {
    const message = await twilioClient.messages.create({
      body: `NFC scan alert: ${record.name} (${record.type}). Details: ${JSON.stringify(record.details)}`,
      from: process.env.TWILIO_FROM_NUMBER,
      to: record.emergencyContact
    });
    res.json({ status: 'sent', sid: message.sid });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

const port = process.env.PORT || 3000;
app.listen(port, () => console.log(`Backend listening on ${port}`));
