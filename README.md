# Farm CRM v2.12.3

Single-document guide for fresh installation, configuration, operations, backup/restore, and the Android Payment Bridge.

## 1. Package contents

- `docker-compose.yml` — application and PostgreSQL services.
- `Dockerfile` — production image build.
- `.env.example` — fresh-install configuration template.
- `scripts/postgresql_crm.sql` — complete initial schema for a new, empty PostgreSQL data volume.
- `scripts/backup.sh` and `scripts/restore.sh` — database backup and restore utilities.
- `src/`, `server.mjs`, `package.json`, `index.html` — application source and build configuration.
- `tests/` — automated regression tests.
- `android-payment-bridge/` — Android companion source for selected GCash/Maya payment notifications.

The package intentionally contains no standalone migration bundle and no `install.sh`. Use Docker Compose as described below.

## 2. Requirements

- Linux server (Ubuntu recommended).
- Docker Engine and Docker Compose v2 plugin.
- A reverse proxy / private network route configured separately if the CRM is not accessed directly.
- ZITADEL OIDC application if using ZITADEL sign-in.

Check Docker Compose:

```bash
docker --version
docker compose version
```

## 3. Fresh installation

**Use this procedure only for a genuinely new installation with no existing CRM database.** The PostgreSQL initialization script runs automatically only when PostgreSQL initializes an empty data directory.

1. Extract this package and enter the project directory.
2. Create the environment file:

```bash
cp .env.example .env
chmod 600 .env
```

3. Edit `.env`. Replace every `CHANGE_ME` value with unique, strong values. Generate a JWT secret with:

```bash
openssl rand -hex 32
```

Set at minimum:
- `POSTGRES_PASSWORD` — strong database password.
- `ADMIN_INITIAL_PASSWORD` — initial local administrator password (at least 12 characters).
- `JWT_SECRET` — generated random secret (at least 32 characters).
- `ZITADEL_CLIENT_ID` and `ZITADEL_CLIENT_SECRET` — credentials for your ZITADEL OIDC application when using SSO.
- `ZITADEL_BOOTSTRAP_ADMIN_EMAIL` — optional verified ZITADEL email to promote to Super Admin at login.

Review `CRM_PUBLIC_URL`, ZITADEL issuer and redirect/logout URLs, and `TRUST_PROXY` for your actual deployment. Defaults use `Asia/Manila`, `en-PH`, PHP, and a 60-minute inactivity timeout.

4. Validate and start:

```bash
docker compose config --quiet
docker compose up -d --build
```

5. Check status and logs:

```bash
docker compose ps
docker compose logs --tail=100 db crm_app
curl -fsS http://127.0.0.1:3000/api/health
```

The default host port is `3000`; change `APP_PORT` if needed. PostgreSQL is bound to localhost on host port `5432`.

## 4. ZITADEL sign-in

Configure the ZITADEL OIDC application with the exact redirect URI:

```text
https://YOUR-CRM-DOMAIN/api/auth/callback/zitadel
```

Set the post-logout redirect URI to:

```text
https://YOUR-CRM-DOMAIN
```

Use matching values for `CRM_PUBLIC_URL`, `ZITADEL_ISSUER`, `ZITADEL_CLIENT_ID`, `ZITADEL_CLIENT_SECRET`, `ZITADEL_REDIRECT_URI`, and `ZITADEL_POST_LOGOUT_URI` in `.env`.

The email in `ZITADEL_BOOTSTRAP_ADMIN_EMAIL` must match the verified email of the intended initial Super Admin. Keep `.env` and OIDC secrets private.

## 5. Existing installation warning

This ZIP is organized as a clean deployment package, but **fresh installation is not an in-place database upgrade**.

For an existing CRM:
- Keep the existing `.env` and PostgreSQL data volume.
- Before replacing files or containers, take and verify a database backup.
- Confirm the exact volume mounted by the current database container:

```bash
docker inspect crm_postgres --format '{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql/data"}}{{.Type}} {{.Name}}{{end}}{{end}}'
```

- Ensure `CRM_POSTGRES_VOLUME` in `.env` matches that exact existing volume name.
- Do not run the fresh-install schema manually against a populated database.
- Do not use `docker compose down -v`, `docker volume rm`, or delete the PostgreSQL data directory.

For an ordinary application rebuild with the existing configuration and verified volume:

```bash
docker compose up -d --build
```

If the current production database needs a schema upgrade, use a separately reviewed upgrade procedure; do not treat the fresh-install SQL as a migration.

## 6. Backup and restore

The database contains CRM operational records and uploaded attachments. Back up the database before upgrades and on a regular schedule.

The helper scripts are in `scripts/`:

```bash
chmod +x scripts/backup.sh scripts/restore.sh
```

Review each script before use and supply the environment/arguments it expects. A backup is not proven until it can be restored successfully to a separate test database or environment. Store backup files outside the application directory and restrict access because they contain business and customer data.

Never delete the PostgreSQL volume as a backup or cleanup step.

## 7. Android Payment Bridge

The `android-payment-bridge/` folder contains the Android companion source. It forwards only selected GCash/Maya notifications containing a visible payment message beginning with `mfp` (case-insensitive). It is intended for a personally controlled Android phone and a private HTTPS connection to the CRM, preferably over NetBird.

### Configure the CRM device

1. In CRM, open **CRM → Sales → Payment Notification Center**.
2. Register the Samsung device.
3. Record the generated device ID and one-time device password securely. The password is not a CRM login password or JWT secret; the CRM stores only its SHA-256 hash.
4. Revoke and re-register the device if the password is lost or exposed.

### Build and configure Android app

Open `android-payment-bridge/` in Android Studio with Android Gradle Plugin 8.7.3 support. Allow Gradle sync, then select **Build → Build Bundle(s) / APK(s) → Build APK(s)**. The debug APK is normally generated under `app/build/outputs/apk/debug/`.

Configure:
- Private CRM HTTPS base URL reachable from the phone.
- Numeric device ID and device password from CRM registration.
- Installed package IDs for GCash and Maya.
- Android Notification Access for Payment Bridge.

Android 8.0 (API 26) or newer is required. Do not enter wallet passwords or OTPs. The companion reads eligible notification content only; it cannot initiate payments or access wallet inbox/history. Notification formats vary, so verify behavior with a legitimate low-value transaction and continue manual wallet-side verification. Do not expose the bridge through a public route.

## 8. Tests and development

Install dependencies and run the included tests:

```bash
npm install
npm test
npm run lint
npm run build
```

The production deployment uses the Dockerfile and Docker Compose; do not run the development server as the production service.

## 9. Security and operational notes

- Restrict CRM access to authorized users and the intended private network/reverse proxy.
- Use HTTPS for browser and Android bridge traffic.
- Keep `.env`, database backups, OIDC credentials, and device passwords private.
- The CRM uses `Asia/Manila`, `en-PH`, and PHP currency defaults.
- User inactivity timeout defaults to 60 minutes and can be configured with `SESSION_IDLE_TIMEOUT_MINUTES`.
- Role permissions are enforced by the server; hiding a control in the interface is not the security boundary.

## 10. Base release — v2.11.8

- Moved each user's separate Discount Authorization password setup to **My Profile**.
- Shows the password section only to users permitted to generate discount codes, plus Super Admin; the server independently checks permission.
- Stores the separate password as a bcrypt hash, independent of CRM/ZITADEL sign-in credentials.
- Added password confirmation and 8–128 character validation.
- Added a redacted audit-history entry when the password changes.
- Orders exposes **Generate Discount Code** only to permitted roles.
- Discount code generation still requires the generator's own Employee ID and Discount Authorization password.
- Updated About/version information and package metadata for v2.11.8.

Earlier release history remains represented in the CRM's in-app About/version history where implemented. This README is the package's single Markdown documentation file.


## 11. Previous release — v2.11.9

- Renamed the payment review page to **Payment Notification Center** and moved it into **CRM → Sales**.
- Separated Android device registration, device status and revocation into **Payment Device Administration**.
- Device administration is visible only to Admin and Super Admin accounts and is independently enforced by the server.
- Payment notifications and review actions require the `payment_bridge` permission. Sales Agent receives this permission by default; other roles can be granted it by an administrator.
- Removed visible company/product-name references from application chrome, login copy, invoice fallback, exports, Android companion labels and release documentation. Existing technical identifiers and integration contracts are retained for compatibility.


## 12. Previous release — v2.12.0

- Reorganized navigation into expandable Management, Sales, Operations, People, Payroll, Administration and Expenses Reports groups.
- Overview and Business Intelligence are grouped under Management.
- Payment Device Administration, Generate Discount Code and Discount Audit are grouped under Administration; existing discount permissions remain enforced.
- Expenses Reports sections now appear below the CRM groups in the same sidebar; the separate CRM / Expenses Reports switcher is removed.
- Preserved per-section icon customization, color branding and hover animation.
- Record detail windows can be resized and use a larger responsive viewport with independently scrollable content.
- Updated About/version history and package metadata to v2.12.0.

This remains a fresh-install package. Do not use its initialization SQL against an existing populated database.


## Current release — v2.12.3

- Navigation groups open compact floating submenu panels to the right of the sidebar, following the interaction pattern shown in the supplied ChatGPT screenshot. Click the group again, click outside, or press Escape to close the panel.
- Fixed Expenses Reports > Petty Cash so it opens the petty cash balance view rather than the Employees table.
- Added dedicated Administration > Generate Discount Code and Administration > Discount Audit pages. Generated codes remain visible after generation; audit records load directly in the audit page.
- Organized People into Customer Records (Farm Registries and Contact People) and Company Employees (Employees and Attendance).
- Restored compact sidebar and submenu typography while preserving role-based visibility, custom icon colors, hover animation and company branding.

This is a fresh-install package. Back up existing CRM data before deployment. Do not run its initialization SQL against an existing populated production database.
