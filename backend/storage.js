const fs = require('fs');
const path = require('path');

const dataDir = process.env.DATA_DIR || path.join(__dirname, 'data');
const recordsPath = path.join(dataDir, 'records.json');
const databaseUrl = process.env.DATABASE_URL;
let pool = null;
let jsonRecords = null;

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
    return;
  }

  fs.mkdirSync(dataDir, { recursive: true });
  if (!fs.existsSync(recordsPath)) {
    fs.writeFileSync(recordsPath, JSON.stringify({}, null, 2));
  }
  jsonRecords = JSON.parse(fs.readFileSync(recordsPath, 'utf8') || '{}');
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
  closeStorage,
  isPostgres
};
