require('dotenv').config();

const express = require('express');
const twilio = require('twilio');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const net = require('net');
const multer = require('multer');
const QRCode = require('qrcode');

const {
  initStorage,
  listRecords,
  getRecord,
  saveRecord,
  saveScanEvent,
  listScanEvents,
  scanSummary,
  getLastNotifiedAt,
  setLastNotified,
  listAlertStates,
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
const NOTIFY_COOLDOWN_MS = 10 * 60 * 1000;
const SCAN_THROTTLE_MS = 5 * 1000;
const scanHits = new Map();
const geoCache = new Map();
const GEO_CACHE_TTL_MS = 6 * 60 * 60 * 1000;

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

function normalizeIp(value) {
  return String(value || '').trim().replace(/^::ffff:/, '');
}

function clientIp(req) {
  const candidates = [
    req.get('cf-connecting-ip'),
    req.get('true-client-ip'),
    (req.get('x-forwarded-for') || '').split(',')[0],
    req.ip
  ]
    .map(normalizeIp)
    .filter((ip) => net.isIP(ip));
  return candidates.find((ip) => !isPrivateIp(ip)) || candidates[0] || '';
}

function isPrivateIp(ip) {
  if (!ip) return true;
  if (ip === '::1' || ip === '127.0.0.1' || ip === 'localhost') return true;
  if (/^10\./.test(ip)) return true;
  if (/^192\.168\./.test(ip)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(ip)) return true;
  if (/^(fc|fd)/i.test(ip)) return true;
  if (/^fe80:/i.test(ip)) return true;
  return false;
}

async function lookupGeo(ip) {
  if (isPrivateIp(ip)) return {};
  const cached = geoCache.get(ip);
  if (cached && cached.expires > Date.now()) return cached.data;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    const response = await fetch('https://ipwho.is/' + encodeURIComponent(ip), {
      signal: controller.signal
    });
    clearTimeout(timer);
    if (!response.ok) return {};
    const data = await response.json();
    if (!data || data.success === false) return {};
    const result = {
      city: typeof data.city === 'string' ? data.city : '',
      region: typeof data.region === 'string' ? data.region : '',
      country: typeof data.country === 'string' ? data.country : '',
      latitude: typeof data.latitude === 'number' ? data.latitude : null,
      longitude: typeof data.longitude === 'number' ? data.longitude : null
    };
    if (geoCache.size > 500) geoCache.clear();
    geoCache.set(ip, { data: result, expires: Date.now() + GEO_CACHE_TTL_MS });
    return result;
  } catch (err) {
    return {};
  }
}

function recordRecipientPhones(record) {
  const phones = [];
  const add = (value) => {
    const phone = String(value || '').trim();
    if (phone && !phones.includes(phone)) phones.push(phone);
  };
  if (Array.isArray(record.emergencyContacts)) {
    record.emergencyContacts.forEach((contact) => add(contact && contact.phone));
  }
  add(record.emergencyContact);
  return phones;
}

function mapLink(req, scan) {
  if (scan && typeof scan.latitude === 'number' && typeof scan.longitude === 'number') {
    return `https://www.google.com/maps?q=${scan.latitude},${scan.longitude}`;
  }
  const place = [scan && scan.city, scan && scan.country].filter(Boolean).join(', ');
  if (place) {
    return 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(place);
  }
  return publicBase(req);
}

function notifyTimestamp(date) {
  try {
    return date.toLocaleString('es', { timeZone: process.env.NOTIFY_TIMEZONE || 'UTC' });
  } catch (err) {
    return date.toISOString();
  }
}

app.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    storage: isPostgres() ? 'postgres' : 'json',
    sms: {
      configured: Boolean(twilioClient && process.env.TWILIO_FROM_NUMBER),
      credentials: Boolean(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN),
      fromNumber: Boolean(process.env.TWILIO_FROM_NUMBER)
    }
  });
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
      'POST /api/scan',
      'GET /api/scans (PIN header x-form-pin)',
      'GET /api/scans/:tagId (PIN header x-form-pin)',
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

app.post('/api/scan', asyncHandler(async (req, res) => {
  const tagId = String(req.body.tagId || '').trim();
  if (!tagId) return res.status(400).json({ error: 'tagId is required' });
  if (!(await getRecord(tagId))) return res.status(404).json({ error: 'Record not found' });

  const ip = clientIp(req);
  const key = tagId + '|' + ip;
  const lastHit = scanHits.get(key) || 0;
  if (Date.now() - lastHit < SCAN_THROTTLE_MS) {
    return res.json({ status: 'throttled' });
  }
  scanHits.set(key, Date.now());
  if (scanHits.size > 2000) scanHits.clear();

  const geo = await lookupGeo(ip);
  const event = await saveScanEvent({
    tagId,
    ip,
    city: geo.city,
    region: geo.region,
    country: geo.country,
    latitude: geo.latitude,
    longitude: geo.longitude,
    userAgent: (req.get('user-agent') || '').slice(0, 500)
  });
  res.json({
    status: 'recorded',
    id: event.id,
    city: geo.city || '',
    country: geo.country || ''
  });
}));

app.get('/api/scans', asyncHandler(async (req, res) => {
  if (!pinValid(req.get('x-form-pin'))) return res.status(401).json({ error: 'Invalid PIN' });
  const tagId = req.query.tagId ? String(req.query.tagId) : null;
  const limit = Number(req.query.limit) || 200;
  const events = await listScanEvents({ tagId, limit });
  const [summary, alerts] = await Promise.all([scanSummary(), listAlertStates()]);
  res.json({ events, summary, alerts });
}));

app.get('/api/scans/:tagId', asyncHandler(async (req, res) => {
  if (!pinValid(req.get('x-form-pin'))) return res.status(401).json({ error: 'Invalid PIN' });
  const limit = Number(req.query.limit) || 100;
  const events = await listScanEvents({ tagId: req.params.tagId, limit });
  res.json({ tagId: req.params.tagId, events });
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
  const tagId = req.params.tagId;
  const record = await getRecord(tagId);
  if (!record) return res.status(404).json({ error: 'Record not found' });

  const lastNotified = await getLastNotifiedAt(tagId);
  if (lastNotified && Date.now() - new Date(lastNotified).getTime() < NOTIFY_COOLDOWN_MS) {
    return res.status(429).json({ error: 'Please wait before sending another alert' });
  }

  const phones = recordRecipientPhones(record);
  if (!phones.length) return res.status(400).json({ error: 'No emergency contacts with a phone number' });

  const dryRun = process.env.NOTIFY_DRY_RUN === 'true';
  if (!dryRun && (!twilioClient || !process.env.TWILIO_FROM_NUMBER)) {
    return res.status(503).json({ error: 'SMS is not configured' });
  }

  const [latestScan] = await listScanEvents({ tagId, limit: 1 });
  const location = latestScan
    ? [latestScan.city, latestScan.region, latestScan.country].filter(Boolean).join(', ')
    : '';
  const when = new Date();
  const body = [
    `NFC Emergencia: ${record.name} (${record.type === 'pet' ? 'mascota' : 'persona'}) fue escaneado.`,
    `Hora: ${notifyTimestamp(when)}`,
    location ? `Ubicacion aprox: ${location}` : 'Ubicacion: no disponible',
    `Mapa: ${mapLink(req, latestScan)}`
  ].join('\n');

  let delivered = 0;
  let failed = 0;
  if (dryRun) {
    delivered = phones.length;
    console.log('[notify dry-run]', tagId, phones.length, 'contacts:', body.replace(/\n/g, ' | '));
  } else {
    for (const to of phones) {
      try {
        await twilioClient.messages.create({ body, from: process.env.TWILIO_FROM_NUMBER, to });
        delivered += 1;
      } catch (err) {
        failed += 1;
        console.error('SMS to ...' + String(to).slice(-4), 'failed:', err.message);
      }
    }
  }

  if (!delivered) return res.status(502).json({ error: 'SMS delivery failed' });

  await setLastNotified(tagId, when);
  res.json({ status: 'sent', delivered, failed });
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
