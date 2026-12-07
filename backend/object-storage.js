const crypto = require('crypto');
const fs = require('fs/promises');
const path = require('path');
const sharp = require('sharp');
const {
  S3Client,
  PutObjectCommand,
  ListObjectsV2Command,
  DeleteObjectCommand
} = require('@aws-sdk/client-s3');

function normalizeEndpoint(value) {
  const raw = (value || '').trim().replace(/\/+$/, '');
  if (!raw) return '';
  return /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
}

const endpoint = normalizeEndpoint(process.env.AWS_ENDPOINT_URL_S3);
const region = process.env.AWS_REGION || 'us-east-2';
const accessKeyId = process.env.AWS_ACCESS_KEY_ID;
const secretAccessKey = process.env.AWS_SECRET_ACCESS_KEY;
const publicBucket = process.env.S3_BUCKET_PUBLIC || 'nfc-emergency-public';
const backupBucket = process.env.S3_BUCKET_BACKUPS || 'nfc-emergency-backups';
const publicBase = (
  process.env.PHOTO_PUBLIC_BASE_URL || (endpoint ? `${endpoint}/${publicBucket}` : '')
).replace(/\/+$/, '');

const client = endpoint && accessKeyId && secretAccessKey
  ? new S3Client({
      region,
      endpoint,
      forcePathStyle: true,
      credentials: { accessKeyId, secretAccessKey },
      requestChecksumCalculation: 'WHEN_REQUIRED'
    })
  : null;

function isObjectStorageConfigured() {
  return Boolean(client && publicBucket && publicBase);
}

function isBackupConfigured() {
  return Boolean(client && backupBucket);
}

async function compressImage(buffer) {
  return sharp(buffer)
    .rotate()
    .resize({ width: 1200, height: 1200, fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#ffffff' })
    .jpeg({ quality: 80, mozjpeg: true })
    .toBuffer();
}

async function uploadPhoto(file, uploadDir) {
  if (!file || !file.buffer) throw new Error('No photo data received');
  const compressed = await compressImage(file.buffer);

  if (isObjectStorageConfigured()) {
    const key = `photos/${crypto.randomUUID()}.jpg`;
    await client.send(new PutObjectCommand({
      Bucket: publicBucket,
      Key: key,
      Body: compressed,
      ContentType: 'image/jpeg',
      CacheControl: 'public, max-age=31536000, immutable'
    }));
    return `${publicBase}/${key}`;
  }

  await fs.mkdir(uploadDir, { recursive: true });
  const filename = `${crypto.randomUUID()}.jpg`;
  await fs.writeFile(path.join(uploadDir, filename), compressed);
  return `/uploads/${filename}`;
}

async function pruneBackups() {
  if (!isBackupConfigured()) return;
  const listed = await client.send(new ListObjectsV2Command({
    Bucket: backupBucket,
    Prefix: 'backups/records-'
  }));
  const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
  for (const object of listed.Contents || []) {
    const match = /records-(\d{4}-\d{2}-\d{2})\.json$/.exec(object.Key || '');
    if (!match) continue;
    const created = Date.parse(`${match[1]}T00:00:00Z`);
    if (created && created < cutoff) {
      await client.send(new DeleteObjectCommand({ Bucket: backupBucket, Key: object.Key }));
    }
  }
}

async function saveBackupSnapshot(records) {
  if (!isBackupConfigured()) return null;
  const date = new Date().toISOString().slice(0, 10);
  const key = `backups/records-${date}.json`;
  await client.send(new PutObjectCommand({
    Bucket: backupBucket,
    Key: key,
    Body: JSON.stringify(records, null, 2),
    ContentType: 'application/json',
    CacheControl: 'no-store'
  }));
  try {
    await pruneBackups();
  } catch (err) {
    console.error('Backup prune failed:', err.message);
  }
  return key;
}

module.exports = {
  uploadPhoto,
  saveBackupSnapshot,
  isObjectStorageConfigured,
  isBackupConfigured
};
