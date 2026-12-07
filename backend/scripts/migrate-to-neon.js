const path = require('path');
const fs = require('fs/promises');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const {
  initStorage,
  listRecords,
  saveRecord,
  closeStorage
} = require('../storage');
const {
  uploadPhoto,
  isObjectStorageConfigured
} = require('../object-storage');

async function main() {
  if (!process.env.DATABASE_URL) {
    console.error('DATABASE_URL is not set. Configure Neon in backend/.env first.');
    process.exit(1);
  }
  if (!isObjectStorageConfigured()) {
    console.warn('Object storage is not configured. Photos will stay on local disk and will not persist on Render.');
  }

  const dataDir = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
  const uploadDir = process.env.UPLOAD_DIR || path.join(__dirname, '..', 'public', 'uploads');
  const recordsPath = path.join(dataDir, 'records.json');
  const raw = await fs.readFile(recordsPath, 'utf8');
  const records = JSON.parse(raw || '{}');
  const entries = Object.entries(records);
  if (!entries.length) {
    console.log('No local records found. Nothing to migrate.');
    return;
  }

  await initStorage();
  let imported = 0;
  let photos = 0;

  for (const [tagId, record] of entries) {
    const details = { ...(record.details || {}) };
    const photoUrl = details.photoUrl;
    if (photoUrl && photoUrl.startsWith('/uploads/')) {
      const filename = path.basename(photoUrl);
      const localPath = path.join(uploadDir, filename);
      try {
        const buffer = await fs.readFile(localPath);
        details.photoUrl = await uploadPhoto(
          { buffer, originalname: filename, mimetype: 'image/jpeg' },
          uploadDir
        );
        photos += 1;
        console.log(`Photo uploaded: ${filename} -> ${details.photoUrl}`);
      } catch (err) {
        details.photoUrl = '';
        console.warn(`Could not migrate photo ${filename}: ${err.message}`);
      }
    }

    await saveRecord({
      tagId,
      type: record.type,
      name: record.name,
      details,
      emergencyContact: record.emergencyContact,
      emergencyContacts: record.emergencyContacts || []
    });
    imported += 1;
  }

  const all = await listRecords();
  console.log(`Imported ${imported} records (${photos} photos). Neon now has ${Object.keys(all).length} records.`);
  await closeStorage();
}

main().catch(async (err) => {
  console.error('Migration failed:', err);
  try {
    await closeStorage();
  } catch (_) {}
  process.exit(1);
});
