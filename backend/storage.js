const fs = require('fs');
const path = require('path');

const dataDir = process.env.DATA_DIR || path.join(__dirname, 'data');
const recordsPath = path.join(dataDir, 'records.json');
const scansPath = path.join(dataDir, 'scans.json');
const alertsPath = path.join(dataDir, 'alerts.json');
const databaseUrl = process.env.DATABASE_URL;
const SCAN_RETENTION_DAYS = 90;
let pool = null;
let jsonRecords = null;
let jsonScans = [];
let jsonAlerts = {};

function isPostgres() {
  return Boolean(pool);
}

function rowToRecord(row) {
  return {
    type: row.type,
    name: row.name,
    details: row.details || {},
    emergencyContact: row.emergency_contact,
    emergencyContacts: row.emergency_contacts || []
  };
}

function toIso(value) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function rowToScan(row) {
  return {
    id: Number(row.id),
    tagId: row.tag_id,
    scannedAt: toIso(row.scanned_at),
    ip: row.ip || '',
    city: row.city || '',
    region: row.region || '',
    country: row.country || '',
    latitude: row.latitude === null || row.latitude === undefined ? null : Number(row.latitude),
    longitude: row.longitude === null || row.longitude === undefined ? null : Number(row.longitude),
    userAgent: row.user_agent || ''
  };
}

function persistJsonScans() {
  fs.writeFileSync(scansPath, JSON.stringify(jsonScans || [], null, 2));
}

function persistJsonAlerts() {
  fs.writeFileSync(alertsPath, JSON.stringify(jsonAlerts || {}, null, 2));
}

async function initStorage() {
  if (databaseUrl) {
    const { Pool } = require('pg');
    pool = new Pool({
      connectionString: databaseUrl,
      max: 3,
      ssl: process.env.DATABASE_SSL === 'false' ? false : { rejectUnauthorized: false }
    });
    pool.on('error', (err) => console.error('Postgres pool error:', err.message));
    await pool.query(`
      CREATE TABLE IF NOT EXISTS records (
        tag_id TEXT PRIMARY KEY,
        type TEXT NOT NULL,
        name TEXT NOT NULL,
        details JSONB NOT NULL DEFAULT '{}'::jsonb,
        emergency_contact TEXT NOT NULL,
        emergency_contacts JSONB NOT NULL DEFAULT '[]'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS scan_events (
        id BIGSERIAL PRIMARY KEY,
        tag_id TEXT NOT NULL,
        scanned_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        ip TEXT,
        city TEXT,
        region TEXT,
        country TEXT,
        latitude DOUBLE PRECISION,
        longitude DOUBLE PRECISION,
        user_agent TEXT
      )
    `);
    await pool.query(`
      CREATE INDEX IF NOT EXISTS scan_events_tag_time_idx
      ON scan_events (tag_id, scanned_at DESC)
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS alert_state (
        tag_id TEXT PRIMARY KEY,
        last_notified_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);
    await pool.query(
      `DELETE FROM scan_events WHERE scanned_at < now() - ($1 || ' days')::interval`,
      [String(SCAN_RETENTION_DAYS)]
    );
    return;
  }

  fs.mkdirSync(dataDir, { recursive: true });
  if (!fs.existsSync(recordsPath)) {
    fs.writeFileSync(recordsPath, JSON.stringify({}, null, 2));
  }
  if (!fs.existsSync(scansPath)) {
    fs.writeFileSync(scansPath, JSON.stringify([], null, 2));
  }
  if (!fs.existsSync(alertsPath)) {
    fs.writeFileSync(alertsPath, JSON.stringify({}, null, 2));
  }
  jsonRecords = JSON.parse(fs.readFileSync(recordsPath, 'utf8') || '{}');
  jsonScans = JSON.parse(fs.readFileSync(scansPath, 'utf8') || '[]');
  jsonAlerts = JSON.parse(fs.readFileSync(alertsPath, 'utf8') || '{}');
  if (!Array.isArray(jsonScans)) jsonScans = [];
  if (!jsonAlerts || typeof jsonAlerts !== 'object') jsonAlerts = {};

  const cutoff = Date.now() - SCAN_RETENTION_DAYS * 24 * 60 * 60 * 1000;
  const recent = jsonScans.filter((scan) => {
    const time = new Date(scan.scannedAt).getTime();
    return Number.isNaN(time) || time >= cutoff;
  });
  if (recent.length !== jsonScans.length) {
    jsonScans = recent;
    persistJsonScans();
  }
}

async function listRecords() {
  if (pool) {
    const { rows } = await pool.query('SELECT * FROM records ORDER BY tag_id');
    const records = {};
    for (const row of rows) records[row.tag_id] = rowToRecord(row);
    return records;
  }
  return JSON.parse(JSON.stringify(jsonRecords || {}));
}

async function getRecord(tagId) {
  if (pool) {
    const { rows } = await pool.query('SELECT * FROM records WHERE tag_id = $1', [tagId]);
    return rows[0] ? rowToRecord(rows[0]) : null;
  }
  return (jsonRecords && jsonRecords[tagId]) || null;
}

async function getTagIds() {
  if (pool) {
    const { rows } = await pool.query('SELECT tag_id FROM records ORDER BY tag_id');
    return rows.map((row) => row.tag_id);
  }
  return Object.keys(jsonRecords || {});
}

async function saveRecord(record) {
  const {
    tagId,
    type,
    name,
    details,
    emergencyContact,
    emergencyContacts
  } = record;

  if (pool) {
    await pool.query(
      `INSERT INTO records (tag_id, type, name, details, emergency_contact, emergency_contacts)
       VALUES ($1, $2, $3, $4::jsonb, $5, $6::jsonb)
       ON CONFLICT (tag_id) DO UPDATE SET
         type = EXCLUDED.type,
         name = EXCLUDED.name,
         details = EXCLUDED.details,
         emergency_contact = EXCLUDED.emergency_contact,
         emergency_contacts = EXCLUDED.emergency_contacts,
         updated_at = now()`,
      [
        tagId,
        type,
        name,
        JSON.stringify(details || {}),
        emergencyContact,
        JSON.stringify(emergencyContacts || [])
      ]
    );
    return;
  }

  jsonRecords = jsonRecords || {};
  jsonRecords[tagId] = {
    type,
    name,
    details: details || {},
    emergencyContact,
    emergencyContacts: emergencyContacts || []
  };
  fs.writeFileSync(recordsPath, JSON.stringify(jsonRecords, null, 2));
}

async function saveScanEvent(event) {
  const {
    tagId,
    ip,
    city,
    region,
    country,
    latitude,
    longitude,
    userAgent
  } = event;

  if (pool) {
    const { rows } = await pool.query(
      `INSERT INTO scan_events (tag_id, ip, city, region, country, latitude, longitude, user_agent)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING *`,
      [
        tagId,
        ip || '',
        city || '',
        region || '',
        country || '',
        latitude === undefined ? null : latitude,
        longitude === undefined ? null : longitude,
        userAgent || ''
      ]
    );
    return rowToScan(rows[0]);
  }

  jsonScans = jsonScans || [];
  const id = jsonScans.reduce((max, scan) => Math.max(max, Number(scan.id) || 0), 0) + 1;
  const scan = {
    id,
    tagId,
    scannedAt: new Date().toISOString(),
    ip: ip || '',
    city: city || '',
    region: region || '',
    country: country || '',
    latitude: latitude === undefined ? null : latitude,
    longitude: longitude === undefined ? null : longitude,
    userAgent: userAgent || ''
  };
  jsonScans.push(scan);
  persistJsonScans();
  return scan;
}

async function listScanEvents(options = {}) {
  const tagId = options.tagId || null;
  const limit = Math.min(Math.max(Number(options.limit) || 100, 1), 500);

  if (pool) {
    const params = [];
    let where = '';
    if (tagId) {
      params.push(tagId);
      where = `WHERE tag_id = $${params.length}`;
    }
    params.push(limit);
    const { rows } = await pool.query(
      `SELECT * FROM scan_events ${where} ORDER BY scanned_at DESC LIMIT $${params.length}`,
      params
    );
    return rows.map(rowToScan);
  }

  const events = (jsonScans || [])
    .filter((scan) => !tagId || scan.tagId === tagId)
    .slice()
    .sort((a, b) => new Date(b.scannedAt) - new Date(a.scannedAt));
  return events.slice(0, limit);
}

async function scanSummary() {
  if (pool) {
    const { rows } = await pool.query(
      `SELECT tag_id, COUNT(*)::int AS count, MAX(scanned_at) AS last_scanned_at
       FROM scan_events GROUP BY tag_id`
    );
    const summary = {};
    for (const row of rows) {
      summary[row.tag_id] = {
        count: row.count,
        lastScannedAt: toIso(row.last_scanned_at)
      };
    }
    return summary;
  }

  const summary = {};
  for (const scan of jsonScans || []) {
    const entry = summary[scan.tagId] || { count: 0, lastScannedAt: null };
    entry.count += 1;
    if (!entry.lastScannedAt || new Date(scan.scannedAt) > new Date(entry.lastScannedAt)) {
      entry.lastScannedAt = scan.scannedAt;
    }
    summary[scan.tagId] = entry;
  }
  return summary;
}

async function getLastNotifiedAt(tagId) {
  if (pool) {
    const { rows } = await pool.query(
      'SELECT last_notified_at FROM alert_state WHERE tag_id = $1',
      [tagId]
    );
    return rows[0] ? toIso(rows[0].last_notified_at) : null;
  }
  return (jsonAlerts && jsonAlerts[tagId]) || null;
}

async function setLastNotified(tagId, when = new Date()) {
  if (pool) {
    await pool.query(
      `INSERT INTO alert_state (tag_id, last_notified_at)
       VALUES ($1, $2)
       ON CONFLICT (tag_id) DO UPDATE SET last_notified_at = EXCLUDED.last_notified_at`,
      [tagId, when]
    );
    return;
  }
  jsonAlerts = jsonAlerts || {};
  jsonAlerts[tagId] = (when instanceof Date ? when : new Date(when)).toISOString();
  persistJsonAlerts();
}

async function listAlertStates() {
  if (pool) {
    const { rows } = await pool.query('SELECT tag_id, last_notified_at FROM alert_state');
    const states = {};
    for (const row of rows) states[row.tag_id] = toIso(row.last_notified_at);
    return states;
  }
  return { ...(jsonAlerts || {}) };
}

async function closeStorage() {
  if (pool) {
    await pool.end();
    pool = null;
  }
}

module.exports = {
  initStorage,
  listRecords,
  getRecord,
  getTagIds,
  saveRecord,
  saveScanEvent,
  listScanEvents,
  scanSummary,
  getLastNotifiedAt,
  setLastNotified,
  listAlertStates,
  closeStorage,
  isPostgres
};
