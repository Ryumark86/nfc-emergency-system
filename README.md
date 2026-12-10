# nfc-emergency-system

NFC emergency records with two QR codes per record:
- **Internal QR:** `/view.html?tagId=YOUR_TAG_ID` (PIN-protected viewer).
- **Emergency QR:** `/emergency.html?tagId=YOUR_TAG_ID` (public read-only single record).

The self-service form calculates and displays **Age** from the date of birth (also shown in the viewer and emergency page); age is not stored in the database.

## Documentación

- [Programación y arquitectura](docs/PROGRAMACION.md)
- [Manual de mantenimiento y operación](docs/MANUAL-MANTENIMIENTO.md)

## Local
1. `cd backend`
2. Copy `.env.example` to `.env` and set `FORM_PIN`.
3. `npm install && npm start`
4. Open `http://localhost:3000/form.html`.

Without `DATABASE_URL`, records use `backend/data/records.json`. Without S3 variables, photos use `backend/public/uploads/`.

## Production free setup (Render + Neon)
Run the Neon CLI from `backend/`:
```bash
cd backend
npx neon@latest login
npx neon@latest skills -s neon -s neon-object-storage -s neon-postgres --agent opencode -y
npx neon@latest init -y --no-agent-setup \
  --org-id org-sweet-mode-06269413 \
  --project-id summer-truth-95159587 \
  --branch production \
  --services postgres,object-storage \
  --package-manager npm
npx neon@latest config plan
npx neon@latest deploy -y
```
- Project region: `aws-us-east-2`.
- `backend/neon.ts` declares:
  - `nfc-emergency-public` with `public_read` access (photos).
  - `nfc-emergency-backups` private (JSON backups).
- `neon deploy` merges `DATABASE_URL`, `DATABASE_URL_UNPOOLED`, and `AWS_*` into `backend/.env`.
- Bucket names and the public photo URL default in `object-storage.js`; no separate bucket URL is required.

In Render, set:
- `DATABASE_URL`, `DATABASE_SSL=true`
- `AWS_ENDPOINT_URL_S3`, `AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`
- `FORM_PIN`, `BACKUP_TOKEN`
- `PUBLIC_BASE_URL=https://nfc-emergency-backend.onrender.com`

`render.yaml` uses `plan: free`, runs `npm run build`, and checks `healthCheckPath: /health`.

Keep Render awake with a free cron service (cron-job.org or UptimeRobot):
- URL: `https://nfc-emergency-backend.onrender.com/health`
- Every 10 minutes.
- Do not ping the database; `/health` does not query Neon.

Migrate local data and photos:
- Confirm Neon/S3 variables are in `backend/.env`.
- Run `npm run migrate:neon`.
- This imports `backend/data/records.json` and uploads local photos to the public bucket.

> Render Free has ephemeral local storage. Records and photos are only safe after `DATABASE_URL` and the S3 variables are configured.

## Backups
- `GET /api/backup` downloads all records as JSON.
- Send `x-backup-token: YOUR_TOKEN` or `x-form-pin: YOUR_PIN`.
- A daily snapshot is written to the private backups bucket on each save.
- Restore a JSON backup with:
  `npm run restore:neon -- path/to/backup.json`
- Neon Free also includes 6-hour restore history and 1 manual snapshot.

## Security
- `GET /api/records` and `view.html` require the admin PIN.
- `GET /api/records/:tagId` is public only for the emergency page.
- The emergency page is `noindex`, read-only, and has no search/edit links.
- Use long random tag IDs in production, not short IDs like `A001`.
- Never commit `.env`; it is ignored.

## Paid migration
No code rewrite is needed:
- Upgrade Neon to **Launch** (pay-as-you-go; same database and storage).
- Upgrade Render to **Starter** ($7/month) to remove sleep, or keep Free + keep-alive.
- Optionally add a CDN in front of the public photo bucket.
- Typical target: ~$7–25/month depending on usage.

## NFC
Write the emergency URL as an NDEF URI record to the tag:
`https://nfc-emergency-backend.onrender.com/emergency.html?tagId=YOUR_TAG_ID`
