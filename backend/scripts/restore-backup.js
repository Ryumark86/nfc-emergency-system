const path = require('path');
const fs = require('fs/promises');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const {
  initStorage,
  saveRecord,
  listRecords,
  closeStorage
} = require('../storage');

async function main() {
  const backupPath = process.argv[2];
  if (!backupPath) {
    console.error('Usage: npm run restore:neon -- path/to/backup.json');
    process.exit(1);
  }
  if (!process.env.DATABASE_URL) {
    console.error('DATABASE_URL is not set. Configure Neon in backend/.env first.');
    process.exit(1);
  }

  const raw = await fs.readFile(backupPath, 'utf8');
  const records = JSON.parse(raw || '{}');
  const entries = Object.entries(records);
  if (!entries.length) {
    console.log('Backup is empty. Nothing to restore.');
    return;
  }

  await initStorage();
  for (const [tagId, record] of entries) {
    await saveRecord({
      tagId,
      type: record.type,
      name: record.name,
      details: record.details || {},
      emergencyContact: record.emergencyContact,
      emergencyContacts: record.emergencyContacts || []
    });
    console.log(`Restored ${tagId}`);
  }
  const all = await listRecords();
  console.log(`Restored ${entries.length} records. Neon now has ${Object.keys(all).length} records.`);
  await closeStorage();
}

main().catch(async (err) => {
  console.error('Restore failed:', err);
  try {
    await closeStorage();
  } catch (_) {}
  process.exit(1);
});
