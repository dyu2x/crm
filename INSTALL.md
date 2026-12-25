# Mesina Farms CRM v2.11.4 — Docker Compose deployment

This release intentionally has **no `install.sh`**. Deploy and update with Docker Compose commands. Docker Engine and the Compose v2 plugin must already be installed on the host.

## Existing production installation — preserve your database

1. Back up your current `.env` and database before updating. Keep the original PostgreSQL credentials.
2. Copy the complete existing `.env` into this package directory. Do not use `.env.example` as a replacement for production settings.
3. Confirm the exact named volume mounted by the existing PostgreSQL container:

```bash
docker inspect crm_postgres --format '{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql/data"}}{{.Type}} {{.Name}}{{end}}{{end}}'
```

The output must be `volume` followed by the actual volume name. Set that exact name in `.env` as `CRM_POSTGRES_VOLUME`. For example, if the command reports `volume crm_crm_postgres_data`, set:

```env
CRM_POSTGRES_VOLUME=crm_crm_postgres_data
```

Do not assume the volume is named `crm_postgres_data`. Do not continue if the inspect command returns an empty result or `bind`; stop and inspect the current database mount first. This avoids silently attaching a new empty volume.

4. From this package directory, validate the Compose file and start the stack:

```bash
docker compose config --quiet
docker compose up -d --build
```

5. Verify containers and application health:

```bash
docker compose ps
docker compose logs --tail=100 db crm_app
curl -fsS http://127.0.0.1:3000/api/health
```

Compose automatically creates the bridge network and creates the configured named volume only if it does not already exist. The volume name in `.env` must match the production volume discovered above.

**Never run `docker compose down -v`, `docker volume rm`, or delete the PostgreSQL data directory.** Do not manually run `scripts/postgresql_crm.sql` against an existing production database.

## Fresh installation

1. Copy `.env.example` to `.env` and set secure unique values for `POSTGRES_PASSWORD`, `JWT_SECRET`, and `ADMIN_INITIAL_PASSWORD`.
2. Configure the ZITADEL issuer, client ID, client secret, public CRM URL, redirect URI, and verified bootstrap admin email as described below.
3. Set `CRM_POSTGRES_VOLUME=crm_postgres_data` (or another deliberate new volume name).
4. Start the services:

```bash
cp .env.example .env
chmod 600 .env
# Edit .env and replace every CHANGE_ME value before continuing.
docker compose config --quiet
docker compose up -d --build
```

Do not use the fresh-install procedure on a server that already has CRM data.

## ZITADEL configuration

The CRM uses ZITADEL OIDC for browser sign-in. In the ZITADEL application configuration, ensure the allowed redirect URI exactly matches:

```text
https://YOUR-CRM-DOMAIN/api/auth/callback/zitadel
```

The post-logout redirect URI should be:

```text
https://YOUR-CRM-DOMAIN
```

Set the matching values in `.env`:

```env
CRM_PUBLIC_URL=https://YOUR-CRM-DOMAIN
ZITADEL_ISSUER=https://YOUR-ZITADEL-DOMAIN
ZITADEL_CLIENT_ID=YOUR_CLIENT_ID
ZITADEL_CLIENT_SECRET=YOUR_CLIENT_SECRET
ZITADEL_REDIRECT_URI=https://YOUR-CRM-DOMAIN/api/auth/callback/zitadel
ZITADEL_POST_LOGOUT_URI=https://YOUR-CRM-DOMAIN
ZITADEL_BOOTSTRAP_ADMIN_EMAIL=admin@example.com
```

The bootstrap admin email must be the verified ZITADEL email of the initial Super Admin identity. Use the exact verified email. Keep the client secret private. If you change `.env`, restart the stack:

```bash
docker compose up -d
```

## Philippine regional settings

The package sets:

```env
APP_TIMEZONE=Asia/Manila
APP_LOCALE=en-PH
APP_CURRENCY=PHP
SESSION_IDLE_TIMEOUT_MINUTES=60
```

Server-side Node and PostgreSQL sessions use `Asia/Manila`; UI dates and times are formatted explicitly in Philippine time; currency output uses PHP/₱ formatting. Date-only values are kept as calendar dates to avoid an off-by-one-day conversion. The one-hour session timeout is measured from user interaction, not from background polling requests.

## Light / Dark theme

The CRM header has a Sun/Moon control. Each user's preference is stored in the CRM database and follows that user when they sign in on another browser. A local browser preference is retained only as a short-lived display fallback; it is not an authentication credential. New accounts default to Light.

## Post-install validation

```bash
docker compose ps
docker compose logs --tail=100 crm_app
curl -fsS https://YOUR-CRM-DOMAIN/api/health
```

Then sign in through ZITADEL and validate:

- existing customer, order, invoice, delivery, expense and deposit records remain present;
- a date/time display is in Philippine time;
- financial figures show ₱ / PHP;
- Light/Dark theme survives sign-out and sign-in;
- the CRM works at a narrow mobile viewport;
- browser Developer Tools → Application / Storage → Cookies shows `crm_session` as HttpOnly;
- browser localStorage does **not** contain `mesina_crm_token`;
- the Payment Bridge device registration screen can register and revoke a test device.

## Backups and restore

A manual SQL backup can be created with:

```bash
./scripts/backup.sh
```

Restore is destructive to the target database contents. Only restore to a deliberate maintenance target after verifying the backup and stopping application writes:

```bash
./scripts/restore.sh ./backups/your-backup.sql
```

Keep backups off-host as well. A Docker volume is not a backup.

## Important deployment notes

- Do not expose PostgreSQL on a public interface. The compose file binds port 5432 to `127.0.0.1` only.
- Keep the app behind your trusted HTTPS reverse proxy / Cloudflare Tunnel configuration.
- Keep the Samsung Payment Bridge endpoint reachable only over the private NetBird network. Follow `PAYMENT-BRIDGE-SETUP.md`.
- Do not share `.env`, `JWT_SECRET`, PostgreSQL password, ZITADEL client secret or Samsung device password.


### v2.11.6 first-use discount setup

1. Sign in as Super Admin and open Role Restrictions.
2. Select each role that may authorize discounts and enable **Generate discount codes**.
3. Enable **View discount audit records** for roles that should inspect the audit.
4. Each authorized employee opens Orders → Discount Authorization and saves a separate password (minimum 8 characters).
5. To authorize a discount, the employee generates a percentage or fixed-PHP code. The code expires in 10 minutes and can be redeemed once by the order creator.

The migration is additive and runs automatically on application startup. Existing CRM records are retained.
