# nfc-emergency-system

## Local
1. `cd backend`
2. Copy `.env.example` to `.env` and set `TWILIO_*`, `FORM_PIN`, `PUBLIC_BASE_URL`.
3. `npm install && npm start`

## Deploy to Render (cheap, upgrade later)
1. Push this repo to GitHub.
2. In Render, create a Web Service from the repo.
3. Root directory: `backend`
4. Build command: `npm install`
5. Start command: `npm start`
6. Add env vars from `.env.example`.
7. For persistent data (recommended before real use), add a Persistent Disk:
   - Mount path: `/var/data`
   - `DATA_DIR=/var/data`
   - `UPLOAD_DIR=/var/data/uploads`
8. Set `PUBLIC_BASE_URL` to your Render URL, e.g. `https://nfc-emergency.onrender.com`.

## NFC
Write an NDEF URI record to the tag:
`https://your-domain/view.html?tagId=YOUR_TAG_ID`
