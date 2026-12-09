# Programación y arquitectura del sistema

Documento técnico de referencia para desarrolladores y administradores del sistema NFC Emergency.

- Última revisión: 2026-12-07
- Repositorio: `https://github.com/Ryumark86/nfc-emergency-system`
- Producción: `https://nfc-emergency-backend.onrender.com`

## 1. Propósito

El sistema permite guardar información de emergencia asociada a una etiqueta NFC:

- Personas: datos médicos, contactos y foto.
- Mascotas: datos del animal, veterinario, dueño y foto.
- Dos códigos QR por registro:
  - QR interno: abre el visor protegido por PIN.
  - QR de emergencia: abre una página pública de solo lectura para esa etiqueta.

La app Android lee el ID de la etiqueta NFC y consulta el registro público en el backend.

## 2. Vista general

```text
Etiqueta NFC
    |
    v
Android app  ----------------------+
    |                              |
    | GET /api/records/:tagId      |
    v                              |
Backend Express  <-----------------+
    |
    +--> Neon Postgres (registros)
    |
    +--> Neon Object Storage (fotos y backups)
    |
    +--> Twilio (SMS opcional)

Navegador
    |
    +--> form.html  -> PIN -> /api/records, /api/upload
    +--> view.html  -> PIN -> /api/records, /api/backup, /api/scans
    +--> emergency.html -> /api/records/:tagId (público)
                       -> POST /api/scan (registro de escaneo)
                       -> POST /api/notify/:tagId (aviso SMS a contactos)
```

## 3. Estructura del repositorio

```text
nfc-emergency-system/
├── README.md
├── render.yaml
├── docs/
│   ├── PROGRAMACION.md
│   └── MANUAL-MANTENIMIENTO.md
├── backend/
│   ├── server.js
│   ├── storage.js
│   ├── object-storage.js
│   ├── neon.ts
│   ├── package.json
│   ├── .env.example
│   ├── data/                  # fallback JSON local, ignorado por Git
│   ├── public/
│   │   ├── form.html
│   │   ├── view.html
│   │   ├── emergency.html
│   │   └── uploads/           # fotos locales, ignorado por Git
│   └── scripts/
│       ├── migrate-to-neon.js
│       └── restore-backup.js
└── android/
    ├── build.gradle
    ├── settings.gradle
    └── app/
        ├── build.gradle
        └── src/main/
            ├── AndroidManifest.xml
            └── java/com/example/nfcemergency/MainActivity.kt
```

## 4. Componentes

### 4.1 Backend Express

Archivo principal: `backend/server.js`.

Responsabilidades:

- Servir los archivos estáticos de `backend/public`.
- Validar el PIN de administrador.
- Listar, guardar y consultar registros.
- Subir y comprimir fotos.
- Generar códigos QR.
- Exportar backups JSON.
- Crear snapshots diarios en el bucket privado.
- Registrar escaneos con IP, dispositivo y ubicación aproximada.
- Avisar por SMS a los contactos de emergencia si el que escanea lo confirma.
- Enviar SMS con Twilio si está configurado.

Dependencias principales:

| Dependencia | Uso |
| --- | --- |
| `express` | Servidor HTTP y rutas |
| `pg` | Conexión a Neon Postgres |
| `@aws-sdk/client-s3` | Fotos y backups en Object Storage |
| `sharp` | Compresión y normalización de imágenes |
| `multer` | Subida multipart de fotos |
| `qrcode` | Generación de QR PNG |
| `twilio` | SMS opcional |
| `dotenv` | Lectura de `.env` en local |

### 4.2 Almacenamiento de registros

Archivo: `backend/storage.js`.

Modos:

1. **Postgres**: se usa si `DATABASE_URL` tiene valor.
2. **JSON local**: se usa si `DATABASE_URL` está vacío.

En Postgres, la tabla se crea automáticamente al iniciar:

```sql
CREATE TABLE IF NOT EXISTS records (
  tag_id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  name TEXT NOT NULL,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  emergency_contact TEXT NOT NULL,
  emergency_contacts JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

`saveRecord` hace `INSERT ... ON CONFLICT (tag_id) DO UPDATE`, por lo que guardar un registro existente lo actualiza.

En modo JSON, los registros se guardan en `backend/data/records.json`.

Además, al iniciar se crean las tablas de seguimiento de escaneos:

```sql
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
);

CREATE TABLE IF NOT EXISTS alert_state (
  tag_id TEXT PRIMARY KEY,
  last_notified_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

- `scan_events` guarda cada escaneo (IP, ciudad/país, lat/long y user-agent).
- `alert_state` guarda la última vez que se envió SMS por tag; el cooldown de 10 minutos sobrevive a reinicios.
- Al iniciar se eliminan escaneos con más de 90 días.
- En modo JSON se usan `backend/data/scans.json` y `backend/data/alerts.json`.

### 4.3 Object Storage

Archivo: `backend/object-storage.js`.

Buckets:

| Bucket | Acceso | Contenido |
| --- | --- | --- |
| `nfc-emergency-public` | Lectura pública | Fotos `photos/<uuid>.jpg` |
| `nfc-emergency-backups` | Privado | Backups `backups/records-YYYY-MM-DD.json` |

Variables usadas:

- `AWS_ENDPOINT_URL_S3`
- `AWS_REGION`
- `AWS_ACCESS_KEY_ID`
- `AWS_SECRET_ACCESS_KEY`
- `S3_BUCKET_PUBLIC`
- `S3_BUCKET_BACKUPS`
- `PHOTO_PUBLIC_BASE_URL` (opcional)

La URL pública de una foto se deriva así si `PHOTO_PUBLIC_BASE_URL` no está definida:

```text
${AWS_ENDPOINT_URL_S3}/${S3_BUCKET_PUBLIC}/photos/<uuid>.jpg
```

Comportamiento de las fotos:

- Se aceptan imágenes de hasta 5 MB.
- `sharp` las rota, redimensiona a un máximo de 1200 x 1200 y las convierte a JPEG calidad 80.
- Se guardan como `photos/<uuid>.jpg`.
- Se sirven con caché pública de un año.

Comportamiento de los backups:

- En cada guardado se escribe `backups/records-YYYY-MM-DD.json`.
- El snapshot del mismo día se sobrescribe.
- Se eliminan snapshots con más de 30 días.
- Si Object Storage no está configurado, no se crean snapshots.

### 4.4 Frontend

Archivos: `backend/public/form.html`, `view.html`, `emergency.html`.

#### `form.html`

- Formulario de autoservicio para crear o editar registros.
- Requiere PIN de administrador.
- Guarda el PIN en memoria mientras la página está abierta.
- Sube la foto mediante `/api/upload` (input o arrastrar y soltar).
- Genera y muestra los dos QR después de guardar.
- Incluye textos en inglés y español.
- Persona y mascota usan `<input type="date">` para la fecha de nacimiento; se guarda como `DD-MM-YYYY`.
- Mascota:
  - Especie como lista: `Dog`, `Cat`, `Bird` u `Other`; si es `Other` se guarda el texto libre de "Especificar".
  - Sexo como lista: `Male` o `Female`.
  - Vacunas: lista dinámica de vacunas comunes según la especie, con fecha de aplicación; permite agregar una vacuna personalizada. Se guarda como `vaccinations: [{ name, date }]`.
  - Ya no incluye propietario, teléfono del propietario ni contacto alterno.
- Valida:
  - `tagId` hexadecimal.
  - Teléfonos de 7 a 15 dígitos, con `+` opcional.
  - Fecha de nacimiento válida (el navegador la entrega en `YYYY-MM-DD` y se convierte a `DD-MM-YYYY` al guardar).

#### `view.html`

- Visor de registros con búsqueda y filtro por tipo.
- Requiere PIN.
- Guarda el PIN en `sessionStorage` para no pedirlo en cada recarga.
- Permite descargar un backup JSON.
- Permite abrir un registro para edición.
- Muestra los QR de cada registro.
- Muestra `vaccinations` como `Vacuna: fecha` y traduce `Dog`/`Cat`/`Bird`/`Other` en el campo `species`.

#### `emergency.html`

- Página pública de emergencia.
- No requiere PIN.
- Lee `tagId` desde la URL.
- Consulta `GET /api/records/:tagId`.
- No incluye búsqueda, edición ni enlaces internos.
- Tiene `meta robots noindex`.
- Muestra contactos con enlaces `tel:`.
- Muestra `vaccinations` como `Vacuna: fecha` y traduce `Dog`/`Cat`/`Bird`/`Other` en el campo `species`.

### 4.5 App Android

Archivo: `android/app/src/main/java/com/example/nfcemergency/MainActivity.kt`.

Flujo:

1. La app lee el ID hexadecimal de la etiqueta NFC.
2. Consulta `GET /api/records/:tagId` en el backend configurado.
3. Muestra nombre, tipo y detalles.
4. Ofrece enviar un SMS mediante `POST /api/notify/:tagId`.

Configuración actual:

```kotlin
private val backendUrl = "https://nfc-emergency-backend.onrender.com"
```

Notas:

- `minSdk 21`, `targetSdk 35`.
- No hay Gradle Wrapper en el repositorio; para compilar se necesita Android Studio o Gradle instalado.
- El manifest mantiene `usesCleartextTraffic="true"` por compatibilidad con pruebas locales, aunque producción usa HTTPS.

## 5. Modelo de datos

### 5.1 Registro

```json
{
  "type": "person",
  "name": "Nombre",
  "details": {
    "dateOfBirth": "01-01-1990",
    "bloodType": "O+",
    "photoUrl": "https://..."
  },
  "emergencyContact": "+15551234567",
  "emergencyContacts": [
    { "name": "Contacto 1", "phone": "+15551234567" }
  ]
}
```

El `tagId` no forma parte del objeto del registro cuando se consulta uno solo; se usa como clave del mapa en `GET /api/records` o como parámetro de URL.

### 5.2 Campos de persona

`dateOfBirth`, `sex`, `primaryLanguage`, `bloodType`, `allergies`, `medications`, `conditions`, `primaryDoctor`, `preferredHospital`, `insurer`, `policyNumber`, `advanceDirective`, `organDonor`, `backupContact`, `photoUrl`.

### 5.3 Campos de mascota

`dateOfBirth` (`DD-MM-YYYY`), `species` (`Dog`, `Cat`, `Bird` o texto libre si es `Other`), `breed`, `sexNeutered` (`Male` o `Female`), `microchipNumber`, `vetClinic`, `vetPhone`, `vaccinations` (`[{ name, date }]`, fechas en `DD-MM-YYYY`), `allergies`, `medications`, `conditions`, `diet`, `temperament`, `insurer`, `policyNumber`, `photoUrl`.

Cambios respecto a versiones anteriores:

- `vaccinations` reemplaza al campo de texto `rabiesVaccination`.
- Se eliminaron `owner`, `ownerPhone` y `backupContact` de la mascota.
- Registros viejos con `rabiesVaccination` siguen mostrándose; al abrirlos para editar se convierten a una fila de vacunas.

### 5.4 Ejemplo de mascota

```json
{
  "type": "pet",
  "name": "Pholl",
  "details": {
    "dateOfBirth": "22-07-2024",
    "species": "Dog",
    "breed": "Maltipoo",
    "sexNeutered": "Male",
    "vaccinations": [
      { "name": "Rabies", "date": "15-07-2026" }
    ],
    "allergies": "No",
    "photoUrl": "https://..."
  },
  "emergencyContact": "+15551234567",
  "emergencyContacts": [
    { "name": "Contacto 1", "phone": "+15551234567" }
  ]
}
```

## 6. API

### 6.1 Resumen de rutas

| Método | Ruta | Autenticación | Descripción |
| --- | --- | --- | --- |
| `GET` | `/health` | No | Estado del servicio y tipo de almacenamiento |
| `GET` | `/api` | No | Metadatos y lista de endpoints |
| `POST` | `/api/verify-pin` | PIN en body | Verifica el PIN |
| `GET` | `/api/records` | Header `x-form-pin` | Lista todos los registros |
| `POST` | `/api/records` | PIN en body | Crea o actualiza un registro |
| `GET` | `/api/records/:tagId` | No | Consulta pública de un registro |
| `POST` | `/api/upload` | PIN en multipart | Sube una foto |
| `GET` | `/api/qr/:tagId` | No | QR interno |
| `GET` | `/api/qr-public/:tagId` | No | QR de emergencia |
| `GET` | `/api/backup` | Token o PIN | Descarga todos los registros en JSON |
| `POST` | `/api/scan` | No | Registra un escaneo (beacon de la página de emergencia) |
| `GET` | `/api/scans` | Header `x-form-pin` | Historial y resumen de escaneos |
| `GET` | `/api/scans/:tagId` | Header `x-form-pin` | Historial de un tag |
| `POST` | `/api/notify/:tagId` | No | Envía SMS a Contacto 1 y 2 si Twilio está configurado |

### 6.2 `GET /health`

Respuesta:

```json
{
  "status": "ok",
  "storage": "postgres",
  "sms": {
    "configured": true,
    "credentials": true,
    "fromNumber": true
  }
}
```

`storage` puede ser `postgres` o `json`. No consulta la base de datos. Los campos de `sms` son booleanos de diagnóstico (no exponen credenciales): `configured` es `true` solo si hay credenciales y `TWILIO_FROM_NUMBER`; `credentials` indica SID + token; `fromNumber` indica que existe el remitente.

### 6.3 `POST /api/verify-pin`

Body:

```json
{ "pin": "PIN_ADMIN" }
```

Respuestas:

- `200`: `{ "status": "ok" }`
- `401`: `{ "error": "Invalid PIN" }`

### 6.4 `GET /api/records`

Header:

```text
x-form-pin: PIN_ADMIN
```

Respuesta:

```json
{
  "TAG_ID": {
    "type": "person",
    "name": "Nombre",
    "details": {},
    "emergencyContact": "+...",
    "emergencyContacts": []
  }
}
```

### 6.5 `POST /api/records`

Body:

```json
{
  "tagId": "04a1b2c3d4e5f6",
  "type": "person",
  "name": "Nombre",
  "details": {},
  "emergencyContact": "+15551234567",
  "emergencyContacts": [
    { "name": "Contacto", "phone": "+15551234567" }
  ],
  "pin": "PIN_ADMIN"
}
```

Reglas:

- `tagId`, `type`, `name` y `emergencyContact` son obligatorios.
- `tagId` debe ser hexadecimal.
- Guardar un `tagId` existente lo actualiza.
- Después de guardar se intenta crear el snapshot diario del backup.

### 6.6 `GET /api/records/:tagId`

- Público.
- Devuelve el registro o `404`.
- Es la ruta usada por `emergency.html` y por la app Android.

### 6.7 `POST /api/upload`

Formulario multipart:

- Campo `photo`: archivo de imagen.
- Campo `pin`: PIN de administrador.

Respuesta:

```json
{ "url": "https://.../photos/<uuid>.jpg" }
```

Errores:

- `400` si no hay foto, el formato no es válido o supera 5 MB.
- `401` si el PIN es incorrecto.

### 6.8 QR

- `GET /api/qr/:tagId` genera un QR que apunta a `/view.html?tagId=...`.
- `GET /api/qr-public/:tagId` genera un QR que apunta a `/emergency.html?tagId=...`.
- Ambos devuelven `404` si el registro no existe.
- Ambos son públicos y no piden PIN.
- El contenido del QR usa `PUBLIC_BASE_URL` si está definida.

### 6.9 `GET /api/backup`

Headers aceptados:

- `x-backup-token: TOKEN`
- `x-form-pin: PIN_ADMIN`

Respuesta: archivo JSON con todos los registros.

### 6.10 `POST /api/notify/:tagId`

- Lo llama el botón "Avisar al dueño" de `emergency.html`.
- Busca el registro; `404` si no existe.
- Si Twilio no está configurado, devuelve `503`.
- Envía un SMS a **Contacto 1 y Contacto 2** (deduplicado). Si no hay teléfonos, devuelve `400`.
- El mensaje incluye nombre, hora, ubicación aproximada del último escaneo y link de mapa.
- Cooldown persistente de 10 minutos por `tagId` (tabla `alert_state`), por lo que sobrevive a reinicios. Durante el cooldown responde `429`.
- No requiere autenticación.
- `NOTIFY_DRY_RUN=true` permite probar el flujo sin enviar SMS reales (uso local).

### 6.11 `POST /api/scan`

- Público. Lo llama `emergency.html` al cargar, mediante `navigator.sendBeacon`.
- Body: `{ "tagId": "..." }`.
- `404` si el registro no existe.
- Obtiene IP, user-agent y ubicación aproximada con `ipwho.is`.
- En Render la IP se toma de `CF-Connecting-IP` / `True-Client-IP` / `X-Forwarded-For` (Cloudflare + balanceador); `req.ip` solo puede contener la IP interna del proxy.
- Guarda en `scan_events` y aplica un throttle de 5 segundos por `tagId` + IP.
- Si la IP es privada/local, la ubicación queda vacía.

### 6.12 `GET /api/scans`

- Requiere header `x-form-pin`.
- Query opcional: `tagId`, `limit` (máximo 500).
- Respuesta:
  ```json
  {
    "events": [
      {
        "id": 1,
        "tagId": "04a1b2c3d4e5f6",
        "scannedAt": "2026-12-08T20:10:00.000Z",
        "city": "Ciudad",
        "region": "Región",
        "country": "País",
        "latitude": 0,
        "longitude": 0,
        "userAgent": "..."
      }
    ],
    "summary": { "04a1b2c3d4e5f6": { "count": 3, "lastScannedAt": "..." } },
    "alerts": { "04a1b2c3d4e5f6": "2026-12-08T20:12:00.000Z" }
  }
  ```
- `alerts` indica la última vez que se envió SMS por tag.

### 6.13 `GET /api/scans/:tagId`

- Requiere header `x-form-pin`.
- Devuelve `{ "tagId": "...", "events": [...] }` con los escaneos de ese tag.

## 7. Flujos principales

### 7.1 Guardar un registro

1. El administrador entra a `form.html`.
2. Ingresa el PIN y se valida con `/api/verify-pin`.
3. Si sube una foto, se envía a `/api/upload`.
4. La foto se comprime y se guarda en Object Storage.
5. El formulario envía el registro a `POST /api/records`.
6. El backend guarda o actualiza en Postgres.
7. Se crea el snapshot diario en el bucket privado.
8. El formulario muestra los dos QR.

### 7.2 Escaneo de emergencia

1. Se escanea el QR de emergencia o la etiqueta NFC.
2. Se abre `emergency.html?tagId=...` o la app Android consulta la API.
3. El backend lee el registro público.
4. Al cargar, la página registra el escaneo con `POST /api/scan`.
5. Se muestran contactos, foto y datos médicos.
6. El que escanea puede pulsar "Avisar al dueño" para enviar el SMS (Contacto 1 y 2).
7. La página no permite editar ni listar otros registros.

### 7.3 Backup y restauración

1. `GET /api/backup` descarga un JSON con todos los registros.
2. El snapshot diario queda en `nfc-emergency-backups`.
3. `npm run restore:neon -- ruta/al/backup.json` restaura los registros.
4. La restauración hace upsert; no elimina registros que no estén en el backup.
5. Las URLs de fotos del backup deben seguir siendo válidas en el bucket actual.

## 8. Configuración

### 8.1 Variables de entorno

| Variable | Obligatoria en producción | Uso |
| --- | --- | --- |
| `PORT` | No | Puerto local; Render lo asigna |
| `FORM_PIN` | Sí | PIN de administrador |
| `PUBLIC_BASE_URL` | Sí | URL usada dentro de los QR |
| `BACKUP_TOKEN` | Recomendada | Token para `/api/backup` |
| `DATABASE_URL` | Sí | Conexión a Neon Postgres |
| `DATABASE_SSL` | Sí | `true` salvo que se indique lo contrario |
| `AWS_ENDPOINT_URL_S3` | Sí | Endpoint S3 de Neon |
| `AWS_REGION` | Sí | Región de Object Storage |
| `AWS_ACCESS_KEY_ID` | Sí | Credencial S3 |
| `AWS_SECRET_ACCESS_KEY` | Sí | Credencial S3 |
| `S3_BUCKET_PUBLIC` | No | Default: `nfc-emergency-public` |
| `S3_BUCKET_BACKUPS` | No | Default: `nfc-emergency-backups` |
| `PHOTO_PUBLIC_BASE_URL` | No | Override de la URL pública de fotos |
| `TWILIO_ACCOUNT_SID` | No | SMS opcional |
| `TWILIO_AUTH_TOKEN` | No | SMS opcional |
| `TWILIO_FROM_NUMBER` | No | SMS opcional |
| `NOTIFY_TIMEZONE` | No | Zona horaria del SMS (default `UTC`) |
| `NOTIFY_DRY_RUN` | No | Solo local: simula el envío sin Twilio |
| `DATA_DIR` | No | Directorio del fallback JSON |
| `UPLOAD_DIR` | No | Directorio del fallback de fotos |

Nunca se deben subir `.env`, credenciales, PIN ni tokens al repositorio.

### 8.2 Fallback local

Si `DATABASE_URL` está vacío:

- Registros: `backend/data/records.json`.
- Fotos: `backend/public/uploads/`.

Este modo es útil para desarrollo, pero en Render Free el disco es efímero y los datos se pierden al reiniciar o redeployar.

## 9. Neon

Configuración actual:

- Proyecto: `summer-truth-95159587`
- Región: `aws-us-east-2`
- Rama de producción: `production`
- Postgres 18
- Buckets definidos en `backend/neon.ts`

`neon.ts` declara:

- `nfc-emergency-public` con `public_read`.
- `nfc-emergency-backups` privado.
- Ramas nuevas no-default con TTL de 7 días.

Flujo usado para aprovisionar:

```bash
cd backend
npx neon@latest login
npx neon@latest init -y --no-agent-setup \
  --org-id org-sweet-mode-06269413 \
  --project-id summer-truth-95159587 \
  --branch production \
  --services postgres,object-storage \
  --package-manager npm
npx neon@latest config plan
npx neon@latest deploy -y
```

`neon deploy` escribe variables `DATABASE_*` y `AWS_*` en `backend/.env`.

## 10. Render

Archivo: `render.yaml`.

- Servicio: `nfc-emergency-backend`
- Plan: `free`
- Root: `backend`
- Build: `npm install && npm run build`
- Start: `npm start`
- Health check: `/health`
- Node: `20` en `render.yaml`

Variables que deben existir en Render:

```text
DATABASE_URL
DATABASE_SSL=true
AWS_ENDPOINT_URL_S3
AWS_REGION=us-east-2
AWS_ACCESS_KEY_ID
AWS_SECRET_ACCESS_KEY
FORM_PIN
BACKUP_TOKEN
PUBLIC_BASE_URL=https://nfc-emergency-backend.onrender.com
S3_BUCKET_PUBLIC=nfc-emergency-public
S3_BUCKET_BACKUPS=nfc-emergency-backups
```

El servicio Free puede dormir tras 15 minutos de inactividad. Un cron externo puede consultar `/health` cada 10 minutos para mantenerlo despierto.

## 11. Seguridad

Controles actuales:

- PIN comparado con `crypto.timingSafeEqual`.
- `GET /api/records` requiere PIN.
- `form.html` y `view.html` requieren PIN.
- `GET /api/records/:tagId` es público para la página de emergencia.
- El bucket de fotos es de lectura pública.
- `.env`, datos locales y uploads están ignorados por Git.
- HTTPS en producción.
- El backup usa token o PIN.
- La página de emergencia es `noindex`.

Riesgos y limitaciones:

- No hay límite de intentos para adivinar el PIN.
- No hay autenticación de usuarios ni roles.
- `POST /api/notify/:tagId` no está autenticado; cualquiera que conozca el `tagId` puede intentar enviar SMS. Se mitiga con el cooldown de 10 minutos y el throttle de `/api/scan`, pero sigue existiendo costo potencial.
- Los IDs cortos (`A001`) son fáciles de adivinar.
- La foto y los datos de emergencia son accesibles a quien tenga la URL o el `tagId`.
- No hay endpoint para eliminar registros.
- El historial de escaneos hace de auditoría básica; no hay logs de acciones administrativas.
- La ubicación es aproximada (por IP) y depende de `ipwho.is`; no es GPS.
- No hay pruebas automatizadas ni lint.
- El PIN no tiene rate limiting.

## 12. Limitaciones conocidas

- La app Android no tiene Gradle Wrapper en el repositorio.
- El aviso de Node >= 22 del SDK de AWS es una advertencia, no un error fatal.
- El fallback JSON y los uploads locales no son persistentes en Render Free.
- `restore:neon` no borra registros ausentes del backup.
- Las fotos no se eliminan automáticamente al borrar un registro manualmente.
- Los snapshots de backup se sobrescriben por día.
- La migración omite imágenes que `sharp` no puede procesar.
- No se versiona el esquema de base de datos con migraciones formales.
- La ubicación del escaneo es aproximada (ciudad/país por IP), no coordenadas GPS.
- Los escaneos se conservan 90 días; después se eliminan al iniciar el backend.

## 13. Mejoras recomendadas

1. Usar IDs largos y aleatorios para todas las etiquetas reales.
2. Agregar rate limiting al PIN y a `/api/notify/:tagId`.
3. Agregar endpoint de eliminación con auditoría y borrado de foto.
4. Agregar pruebas automatizadas de API y flujos críticos.
5. Agregar un sistema de migraciones de esquema.
6. Evaluar fotos privadas con URLs firmadas.
7. Agregar monitoreo y alertas de errores.
8. Actualizar Node a 22 o superior.
9. Documentar y automatizar la rotación de credenciales.
10. Evaluar autenticación más fuerte para administradores.
11. Evaluar Telegram o email como alternativa gratuita a SMS.
12. Evaluar pedir GPS opcional al que escanea (requiere permiso del navegador).
