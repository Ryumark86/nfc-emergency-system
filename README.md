# nfc-emergency-system

## Local
1. `cd backend`
2. Copy `.env.example` to `.env` and set `FORM_PIN`; optionally set Twilio values.
3. `npm install && npm start`

## Deploy to Render (free to start, upgrade later)
1. Open the Blueprint deploy link:
   `https://render.com/deploy?repo=https://github.com/Ryumark86/nfc-emergency-system`
2. Sign in with GitHub and approve the Blueprint.
3. Enter `FORM_PIN` when prompted. Twilio variables are optional; SMS returns `503` until configured.
4. After deploy, copy the Render URL (e.g. `https://nfc-emergency-backend.onrender.com`).

> Free plan uses ephemeral storage: records and uploads can be lost when the service restarts or redeploys. For real use, upgrade and attach a Persistent Disk:
> - Mount path: `/var/data`
> - `DATA_DIR=/var/data`
> - `UPLOAD_DIR=/var/data/uploads`

## QR codes
Each record has two QR codes:
- **Internal QR:** `/view.html?tagId=YOUR_TAG_ID` (record viewer with search and edit link).
- **Emergency QR:** `/emergency.html?tagId=YOUR_TAG_ID` (read-only single record, no search or edit).

## NFC
Write the emergency URL as an NDEF URI record to the tag:
`https://your-domain/emergency.html?tagId=YOUR_TAG_ID`
