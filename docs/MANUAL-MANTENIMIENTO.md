# Manual de mantenimiento y operación

Guía práctica para operar, verificar, actualizar y recuperar el sistema NFC Emergency.

- Última revisión: 2026-12-07
- Producción: `https://nfc-emergency-backend.onrender.com`
- Documento técnico relacionado: [`PROGRAMACION.md`](PROGRAMACION.md)

## 1. Reglas de seguridad

Antes de cualquier cambio:

1. No editar ni subir `backend/.env` al repositorio.
2. No pegar PIN, tokens, contraseñas ni claves en chats, issues o capturas.
3. Tomar un backup antes de migrar, restaurar o borrar datos.
4. Probar primero en local o en una rama de Neon, no directamente en producción.
5. No borrar fotos ni registros sin confirmar que no se necesitan.
6. Mantener los tags de producción con IDs largos y aleatorios.

## 2. Accesos y referencias

| Recurso | Referencia |
| --- | --- |
| Repositorio | `https://github.com/Ryumark86/nfc-emergency-system` |
| Backend local | `C:\Users\Usuario\nfc-emergency-system\backend` |
| Producción | `https://nfc-emergency-backend.onrender.com` |
| Render | Servicio `nfc-emergency-backend` |
| Neon | Proyecto `summer-truth-95159587`, región `aws-us-east-2` |
| Bucket de fotos | `nfc-emergency-public` |
| Bucket de backups | `nfc-emergency-backups` |
| Formulario | `/form.html` |
| Visor interno | `/view.html` |
| Página pública | `/emergency.html?tagId=TAG_ID` |
| Health check | `/health` |

## 3. Rutina de mantenimiento

### 3.1 Diario

- Verificar que producción responde:
  ```powershell
  Invoke-RestMethod https://nfc-emergency-backend.onrender.com/health
  ```
  Debe devolver `storage: postgres`.
- Abrir un registro conocido y confirmar que carga.
- Revisar los logs de Render si hubo errores o reinicios.
- Confirmar que el cron de keep-alive está activo, si se usa.

### 3.2 Semanal

- Descargar un backup JSON y guardarlo fuera de Render/Neon.
- Verificar que una foto conocida responde `200`.
- Revisar el uso de Neon y Render.
- Revisar si hay despliegues fallidos o advertencias repetidas.

### 3.3 Mensual

- Probar una restauración en una rama de prueba de Neon.
- Revisar accesos al repositorio, Render y Neon.
- Revisar dependencias:
  ```powershell
  cd C:\Users\Usuario\nfc-emergency-system\backend
  npm outdated
  npm audit
  ```
- Confirmar que los backups antiguos se están rotando.
- Revisar si hay tags/IDs cortos pendientes de rotar.

### 3.4 Trimestral o por cambio de personal

- Rotar `FORM_PIN`.
- Rotar `BACKUP_TOKEN`.
- Rotar credenciales de Neon y Object Storage si hay sospecha de filtración.
- Revisar quién tiene acceso al dashboard de Render, Neon y GitHub.
- Revisar la política de privacidad de los datos de emergencia.

## 4. Verificación rápida de producción

```powershell
# Estado del backend
Invoke-RestMethod https://nfc-emergency-backend.onrender.com/health

# Registro público
Invoke-RestMethod https://nfc-emergency-backend.onrender.com/api/records/TAG_ID

# QR interno
Invoke-WebRequest https://nfc-emergency-backend.onrender.com/api/qr/TAG_ID -Method Head -UseBasicParsing

# QR de emergencia
Invoke-WebRequest https://nfc-emergency-backend.onrender.com/api/qr-public/TAG_ID -Method Head -UseBasicParsing

# Página pública
Invoke-WebRequest "https://nfc-emergency-backend.onrender.com/emergency.html?tagId=TAG_ID" -UseBasicParsing
```

Resultados esperados:

- `/health`: `200` y `storage: postgres`.
- Registro: `200` si existe, `404` si no existe.
- QR: `200 image/png`.
- Página pública: `200`.
- `/api/records` sin PIN: `401`.
- `/api/backup` sin token: `401`.

## 5. Desarrollo local

### 5.1 Instalación

```powershell
cd C:\Users\Usuario\nfc-emergency-system\backend
npm install
Copy-Item .env.example .env
```

Editar `backend/.env` y definir como mínimo:

```text
FORM_PIN=un-pin-local
PUBLIC_BASE_URL=http://localhost:3000
```

Para usar solo JSON y fotos locales, dejar vacías las variables de Neon/S3.

### 5.2 Inicio

```powershell
cd C:\Users\Usuario\nfc-emergency-system\backend
npm run build
npm start
```

Abrir:

```text
http://localhost:3000/form.html
http://localhost:3000/view.html
http://localhost:3000/emergency.html?tagId=TAG_ID
```

### 5.3 Prueba local contra Neon

Para probar contra Neon sin afectar el puerto normal:

```powershell
cd C:\Users\Usuario\nfc-emergency-system\backend
$env:PORT=3100
npm start
```

Luego abrir `http://localhost:3100/...`.

No usar datos reales en pruebas destructivas. Si se prueba contra producción, usar un `tagId` temporal y limpiar el registro y la foto al terminar.

## 6. Variables de entorno

### 6.1 Variables críticas

| Variable | Ejemplo / valor | Notas |
| --- | --- | --- |
| `FORM_PIN` | PIN privado | No documentar el valor real |
| `PUBLIC_BASE_URL` | `https://nfc-emergency-backend.onrender.com` | Se usa dentro de los QR |
| `BACKUP_TOKEN` | Token largo | Alternativa al PIN para backups |
| `DATABASE_URL` | `postgresql://...` | Cadena completa de Neon |
| `DATABASE_SSL` | `true` | No cambiar salvo necesidad |
| `AWS_ENDPOINT_URL_S3` | `https://...neon.tech` | Endpoint de Object Storage |
| `AWS_REGION` | `us-east-2` | Región |
| `AWS_ACCESS_KEY_ID` | Clave S3 | Secreta |
| `AWS_SECRET_ACCESS_KEY` | Secreto S3 | Secreto |
| `S3_BUCKET_PUBLIC` | `nfc-emergency-public` | Fotos |
| `S3_BUCKET_BACKUPS` | `nfc-emergency-backups` | Backups privados |

### 6.2 Variables opcionales

| Variable | Uso |
| --- | --- |
| `PHOTO_PUBLIC_BASE_URL` | CDN o URL pública alternativa |
| `DATA_DIR` | Fallback JSON local |
| `UPLOAD_DIR` | Fallback de fotos local |

### 6.3 Reglas

- No definir `PORT` en Render; Render lo asigna.
- `PUBLIC_BASE_URL` nunca debe quedar en `http://localhost:3000` en producción.
- Si se cambia `PUBLIC_BASE_URL`, los QR nuevos apuntarán al nuevo dominio.
- Si se cambia el bucket o el endpoint, las URLs de fotos ya guardadas no se actualizan automáticamente.

## 7. Cambio de PIN

1. Generar un PIN nuevo:
   ```powershell
   node -e "console.log(require('crypto').randomBytes(8).toString('hex'))"
   ```
2. Actualizar `FORM_PIN` en `backend/.env` si se usa localmente.
3. Actualizar `FORM_PIN` en Render → Environment.
4. Guardar con **Save Changes**.
5. Hacer **Manual Deploy → Deploy latest commit**.
6. Verificar:
   ```powershell
   $body = @{ pin = 'NUEVO_PIN' } | ConvertTo-Json
   Invoke-RestMethod https://nfc-emergency-backend.onrender.com/api/verify-pin `
     -Method Post -ContentType 'application/json' -Body $body
   ```
7. Comunicar el nuevo PIN a los administradores.
8. Cerrar sesiones abiertas de `view.html`; el PIN anterior queda en `sessionStorage` hasta cerrar la pestaña.

Nota: el PIN local y el de Render pueden ser distintos. Si se usan distintos, documentar cuál corresponde a cada entorno sin escribir el valor en el repositorio.

## 8. Cambio de `BACKUP_TOKEN`

1. Generar un token nuevo:
   ```powershell
   node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"
   ```
2. Actualizar `BACKUP_TOKEN` en Render.
3. Guardar y redeployar.
4. Verificar un backup:
   ```powershell
   curl.exe -H "x-backup-token: NUEVO_TOKEN" -o backup.json `
     https://nfc-emergency-backend.onrender.com/api/backup
   ```
5. Guardar el token en el gestor de secretos correspondiente.

No cambiar `BACKUP_TOKEN` y `FORM_PIN` al mismo tiempo sin probar ambos por separado.

## 9. Neon: operación y mantenimiento

### 9.1 Ver estado

En el dashboard de Neon revisar:

- Proyecto `summer-truth-95159587`.
- Rama `production`.
- Región `aws-us-east-2`.
- Uso de almacenamiento y horas de cómputo.
- Historial de restauración.
- Conexiones activas.

### 9.2 Consultas útiles

En el SQL Editor de Neon:

```sql
-- Total de registros
SELECT count(*) AS total FROM records;

-- Registros recientes
SELECT tag_id, type, name, updated_at
FROM records
ORDER BY updated_at DESC
LIMIT 20;

-- Tamaño de la tabla
SELECT pg_size_pretty(pg_total_relation_size('records')) AS table_size;

-- Registros sin contacto principal
SELECT tag_id, name
FROM records
WHERE emergency_contact IS NULL OR emergency_contact = '';
```

No ejecutar `DELETE`, `UPDATE` o `ALTER` en producción sin backup y sin una razón documentada.

### 9.3 Migración local a Neon

Requisitos:

- `backend/.env` con `DATABASE_URL` y variables S3 correctas.
- `backend/data/records.json` con los datos locales.
- `backend/public/uploads/` con las fotos locales.

Procedimiento:

1. Descargar un backup actual de producción.
2. Confirmar que se está apuntando a la base correcta.
3. Ejecutar:
   ```powershell
   cd C:\Users\Usuario\nfc-emergency-system\backend
   npm run build
   npm run migrate:neon
   ```
4. Revisar la salida:
   - Registros importados.
   - Fotos subidas.
   - Errores de imágenes no soportadas.
5. Verificar en producción un registro y una foto.
6. Guardar el log de la migración.

La migración es idempotente para los registros porque usa upsert. Las fotos locales se suben una vez y el registro queda con la URL nueva.

### 9.4 Restauración de backup

1. Descargar el backup JSON desde `view.html` o con:
   ```powershell
   curl.exe -H "x-backup-token: TOKEN" -o backup.json `
     https://nfc-emergency-backend.onrender.com/api/backup
   ```
2. Validar que el archivo sea JSON y que contenga registros.
3. Guardar una copia del estado actual antes de restaurar.
4. Ejecutar:
   ```powershell
   cd C:\Users\Usuario\nfc-emergency-system\backend
   npm run restore:neon -- C:\ruta\backup.json
   ```
5. Verificar:
   - Cantidad de registros.
   - Un registro con foto.
   - Un registro de emergencia.
6. Recordar:
   - La restauración hace upsert.
   - No elimina registros que no estén en el backup.
   - No vuelve a subir fotos; usa las URLs guardadas.
   - Si el bucket cambió, las URLs antiguas pueden quedar rotas.

### 9.5 Snapshots

- Se escriben en `nfc-emergency-backups/backups/records-YYYY-MM-DD.json`.
- El snapshot del día se sobrescribe con cada guardado.
- Se eliminan snapshots de más de 30 días.
- Neon Free incluye historial de restauración y snapshots manuales; revisar límites actuales en el dashboard.

## 10. Object Storage: operación y mantenimiento

### 10.1 Fotos

- Bucket: `nfc-emergency-public`.
- Ruta: `photos/<uuid>.jpg`.
- Lectura pública.
- Si una foto devuelve `404`:
  - Verificar que el objeto exista.
  - Verificar `AWS_ENDPOINT_URL_S3`, `S3_BUCKET_PUBLIC` y credenciales.
  - Verificar que la URL guardada en `details.photoUrl` sea la correcta.

Prueba:

```powershell
Invoke-WebRequest "URL_DE_LA_FOTO" -Method Head -UseBasicParsing
```

Esperado: `200 image/jpeg`.

### 10.2 Backups

- Bucket: `nfc-emergency-backups`.
- No es público.
- No cambiar su acceso a público.
- Descargar copias periódicas y guardarlas fuera de Neon.
- Los backups contienen datos personales; almacenarlos de forma segura.

### 10.3 Borrado manual de una foto

Solo hacerlo si se eliminó el registro asociado o si se confirmó que la foto no se necesita.

Pasos:

1. Tomar backup.
2. Identificar la URL exacta de la foto.
3. Eliminar el objeto del bucket público con la herramienta S3/Neon correspondiente.
4. Verificar que la URL devuelva `404`.
5. Regenerar el snapshot de backup si se eliminó un registro.

## 11. Render: despliegue y operación

### 11.1 Variables

En Render → Environment deben existir las variables indicadas en la sección 6.

Después de editar variables:

1. **Save Changes**.
2. **Manual Deploy → Deploy latest commit** si no se redeploya automáticamente.
3. Verificar `/health`.
4. Verificar un registro y una foto.

### 11.2 Logs

En Render → Logs revisar:

- `Backend listening on ... (postgres)`.
- Errores de conexión a Postgres.
- Errores de S3.
- Reinicios inesperados.

### 11.3 Rollback

Si un despliegue rompe producción:

1. En Render, abrir **Deploys**.
2. Elegir el despliegue anterior estable.
3. Usar **Rollback** o redeployar el commit anterior.
4. Verificar `/health`, un registro y una foto.
5. Investigar el fallo en local antes de volver a desplegar.

### 11.4 Auto-Deploy

Verificar en Render si **Auto-Deploy** está activo.

- Si está activo, cada push a `main` puede desplegar producción.
- Si está desactivado, hay que usar **Manual Deploy**.
- Antes de hacer push, confirmar que las variables de Render están completas.

### 11.5 Keep-alive

Render Free duerme tras unos 15 minutos de inactividad.

Opciones:

- Cron externo cada 10 minutos a `/health`.
- UptimeRobot u otro monitor.
- Plan pago de Render para evitar el sueño.

No usar un endpoint que consulte Neon; `/health` no consulta la base de datos.

## 12. Backups recomendados

### 12.1 Backup manual

```powershell
$envPath = 'C:\Users\Usuario\nfc-emergency-system\backend\.env'
$token = (Get-Content -LiteralPath $envPath | Where-Object { $_ -match '^BACKUP_TOKEN=' }) -replace '^BACKUP_TOKEN=', ''
New-Item -ItemType Directory -Force -Path 'C:\backups\nfc' | Out-Null
curl.exe -s -H "x-backup-token: $token" `
  -o "C:\backups\nfc\nfc-records-$(Get-Date -Format yyyy-MM-dd).json" `
  https://nfc-emergency-backend.onrender.com/api/backup
```

Verificar que el archivo no esté vacío y que sea JSON válido.

### 12.2 Frecuencia

- Backup manual semanal como mínimo.
- Backup antes de cada migración o restauración.
- Copia mensual fuera de Neon/Render.
- Probar una restauración al menos una vez al mes en una rama de prueba.

### 12.3 Qué contiene el backup

- Todos los registros.
- Contactos.
- Detalles médicos.
- URLs de fotos.

No contiene los archivos de imagen en sí. Las fotos viven en el bucket público.

## 13. Alta de una etiqueta NFC y sus QR

1. Crear o actualizar el registro en `form.html`.
2. Guardar.
3. Descargar el **QR de emergencia**.
4. Imprimir el QR si se usará en una tarjeta.
5. Programar la etiqueta NFC con la URL:
   ```text
   https://nfc-emergency-backend.onrender.com/emergency.html?tagId=TAG_ID
   ```
6. Probar con un teléfono que la página abra sin PIN.
7. Verificar que el contacto se pueda llamar.
8. Guardar una copia del QR y del `tagId` en el inventario.

El QR interno no debe grabarse en la etiqueta NFC de emergencia; ese QR es para administradores.

### 13.1 Datos de mascota (especie, sexo y vacunas)

- Especie: elegir Perro, Gato, Pájaro u Otro. Si es Otro, escribir la especie en "Especificar".
- Sexo: Masculino o Femenino.
- Vacunas:
  1. Elegir primero la especie; la lista de vacunas cambia (perro/gato).
  2. Seleccionar la vacuna y la fecha en que fue aplicada.
  3. Pulsar Agregar; repetir por cada vacuna.
  4. Para una vacuna que no esté en la lista, elegir "Otra (especificar)" y escribir el nombre.
  5. Usar la "×" para quitar una fila.
- Se guarda como `vaccinations: [{ name, date }]` y se muestra en `emergency.html`/`view.html` como "Vacuna: fecha".
- La mascota ya no pide propietario, teléfono del propietario ni contacto alterno; el contacto de emergencia sigue en su propia sección.
- Fecha de nacimiento (persona y mascota): el formulario muestra la **Edad** calculada automáticamente (años/meses). Si no hay fecha, muestra `—`. `view.html` y `emergency.html` muestran la edad debajo de la fecha.

### 13.2 Escaneos y aviso desde el teléfono

- Cada apertura de `emergency.html` registra un escaneo con fecha, IP, dispositivo y ciudad/país aproximado (por IP).
- En `view.html`, cada tarjeta muestra: último escaneo, total de escaneos, ubicación aproximada y link de mapa.
- El botón **"Avisar al dueño"** de `emergency.html` NO envía SMS desde el servidor. Prepara el mensaje en el navegador de quien escanea y abre la app de Mensajes de su propio teléfono.
- Antes de abrir la app, la página pide confirmación e informa que el SMS puede tener costo según el operador y que el contacto verá el número de quien envía.
- Si la persona acepta, se solicita ubicación GPS del dispositivo; si la autoriza, el mensaje incluye coordenadas y un link de Google Maps. Si la niega o falla, puede enviar sin coordenadas.
- Se genera **un botón por contacto** (Contacto 1 y Contacto 2), para evitar problemas con múltiples destinatarios en iOS/Android.
- El mensaje va en español e incluye nombre/tag, ubicación (si hay), hora y pedido de contacto.
- Los teléfonos se normalizan en el navegador (ej. `3174465247` -> `+573174465247` cuando aplica); el formulario no exige código de país.
- No se guardan coordenadas GPS en el servidor ni en `scan_events`; solo se guarda la ubicación aproximada por IP del escaneo.
- Los escaneos se conservan **90 días** y luego se eliminan al iniciar el backend.

## 14. Rotación de IDs cortos

Los IDs como `A001` son fáciles de adivinar. Para tags reales usar IDs largos en hexadecimal.

Procedimiento recomendado, sin romper los tags actuales:

1. Tomar backup.
2. Generar un ID nuevo:
   ```powershell
   node -e "console.log(require('crypto').randomBytes(16).toString('hex'))"
   ```
3. Crear un registro nuevo con el ID largo y los mismos datos/foto.
4. Generar y probar los QR nuevos.
5. Programar la etiqueta NFC nueva.
6. Verificar la página de emergencia.
7. Retirar el tag viejo.
8. Documentar el cambio.

No cambiar el `tagId` de un registro existente sin actualizar la etiqueta física y los QR. La API solo acepta IDs hexadecimales.

## 15. Diagnóstico de problemas

| Síntoma | Causa probable | Acción |
| --- | --- | --- |
| `/health` devuelve `404` | Render ejecuta una versión anterior | Manual Deploy del commit correcto |
| `/health` devuelve `storage: json` | `DATABASE_URL` ausente o vacío en Render | Agregar/corregir `DATABASE_URL` y redeployar |
| `ENOTFOUND base` o `ENOTFOUND ...` | `DATABASE_URL` mal copiada | Reemplazar por la cadena completa de Neon |
| `password authentication failed` | Credenciales de Neon rotadas o incorrectas | Actualizar `DATABASE_URL` |
| `too many connections` | Límite de conexiones o URL incorrecta | Usar la URL pooled; revisar `max: 3` |
| `GET /api/records` devuelve `401` | PIN incorrecto en el header | Verificar `FORM_PIN` en Render y el valor ingresado |
| `POST /api/upload` devuelve `401` | PIN incorrecto en el formulario | Verificar PIN |
| "Avisar al dueño" no abre la app de SMS | El dispositivo no tiene app de SMS o el navegador bloqueó el enlace | Usar "Copiar mensaje" y pegarlo manualmente; probar en un teléfono real |
| El SMS no incluye coordenadas | La persona negó el permiso de ubicación o el GPS falló | Pulsar "Reintentar ubicación" o enviar sin coordenadas |
| No aparece la edad | El registro no tiene fecha de nacimiento o el navegador tiene el formulario en caché | Revisar que `dateOfBirth` tenga fecha; recargar con `Ctrl+F5` |
| `view.html` no muestra escaneos | `POST /api/scan` falló o no hay escaneos aún | Revisar logs y abrir `emergency.html` del tag |
| `Only image files are allowed` | Archivo no es imagen | Usar JPG/PNG/WebP |
| `File too large` | Foto mayor a 5 MB | Comprimir antes de subir |
| `Input buffer contains unsupported image format` | `sharp` no puede leer la imagen | Convertir a JPG/PNG estándar |
| Foto `404` | Objeto borrado, bucket o endpoint incorrecto | Revisar S3 y `details.photoUrl` |
| QR apunta a `localhost` | `PUBLIC_BASE_URL` mal configurada | Corregir en Render y regenerar QR |
| La app Android dice `Error: ...` | URL de backend o red | Verificar `backendUrl` y conexión |
| El servicio tarda en responder | Render Free estaba dormido | Esperar o configurar keep-alive |
| Aviso `upgrade to node >=22` | SDK de AWS en Node 20 | Es advertencia; opcional actualizar a Node 22 |
| `Cannot find module` | Dependencias no instaladas | Ejecutar `npm install` |
| Build falla en Render | Error de sintaxis o dependencia | Ejecutar `npm run build` en local |

## 16. Actualización de dependencias

1. Crear una rama de trabajo.
2. Ejecutar:
   ```powershell
   cd C:\Users\Usuario\nfc-emergency-system\backend
   npm outdated
   npm audit
   ```
3. Actualizar de forma controlada. Evitar `npm audit fix --force` sin revisar.
4. Ejecutar:
   ```powershell
   npm install
   npm run build
   npm start
   ```
5. Probar:
   - Login con PIN.
   - Alta/edición de registro.
   - Subida de foto.
   - QR interno y de emergencia.
   - Backup.
   - Página pública.
6. Hacer commit y push.
7. Desplegar en Render.
8. Verificar producción.

## 17. Seguridad periódica

- Revisar que `.env` no esté en Git:
  ```powershell
  cd C:\Users\Usuario\nfc-emergency-system
  & 'C:\Program Files\Git\cmd\git.exe' status --short
  ```
- Si una credencial se filtró:
   1. Rotarla en Neon/Render.
  2. Actualizar `.env` local y Render.
  3. Redeployar.
  4. Revisar logs y accesos.
- Revisar que el bucket de backups siga privado.
- Revisar que el bucket de fotos solo tenga fotos necesarias.
- Revisar que los tags reales usen IDs largos.
- Evaluar rate limiting para PIN y SMS.
- Mantener HTTPS y evitar volver a HTTP.
- Revisar permisos de GitHub, Render y Neon cuando cambie el equipo.

## 18. Límites y costos

Revisar siempre los precios actuales en las páginas oficiales.

Referencia al momento de esta documentación:

- Neon Free: límites de almacenamiento, egress y horas de cómputo.
- Render Free: 750 horas/mes y suspensión por inactividad.
- `ipwho.is`: geolocalización aproximada por IP con límite gratuito; se usa caché por IP para reducir consultas.
- Dominio/CDN: costo aparte si se agrega.

Si se supera el uso gratuito, actualizar el plan antes de que el servicio se degrade.

## 19. Registro de cambios

Usar una tabla simple en el repositorio o en el gestor de cambios:

| Fecha | Cambio | Responsable | Verificación |
| --- | --- | --- | --- |
| 2026-12-07 | Migración a Neon Postgres y Object Storage | Administrador | `/health`, registro, foto y backup verificados |
| 2026-12-08 | Formulario: fecha con calendario, especie, sexo y vacunas por mascota; vistas muestran vacunas | Administrador | Commit `e4ae384`, producción con `/form.html` 77,676 B |
| 2026-12-10 | Aviso por SMS desde el teléfono de quien escanea (sin Twilio): confirmación de costo, GPS opcional y un SMS por contacto; se retiró `/api/notify` y la tabla `alert_state` | Administrador | Build local OK, `/health` sin `sms`, tabla `alert_state` eliminada |
| 2026-12-10 | Edad calculada desde la fecha de nacimiento: campo **Edad** en el formulario y fila de edad en `view.html`/`emergency.html` | Administrador | Commits `aa0445d` y `080f179`, cálculo y DOM verificados en local |

## 20. Lista de verificación antes de cerrar un cambio

- [ ] Backup descargado.
- [ ] Cambios probados en local.
- [ ] `npm run build` pasa.
- [ ] Variables de Render completas.
- [ ] `PUBLIC_BASE_URL` correcta.
- [ ] Deploy realizado.
- [ ] `/health` devuelve `storage: postgres`.
- [ ] Registro conocido carga.
- [ ] Foto conocida responde `200`.
- [ ] Un escaneo aparece en `view.html` con hora y ubicación aproximada.
- [ ] "Avisar al dueño" muestra confirmación, pide ubicación y abre la app de SMS (un botón por contacto).
- [ ] El formulario muestra la **Edad** y `view.html`/`emergency.html` muestran la edad calculada.
- [ ] QR interno y de emergencia funcionan.
- [ ] Backup responde con token.
- [ ] Logs sin errores nuevos.
- [ ] Cambio documentado.
