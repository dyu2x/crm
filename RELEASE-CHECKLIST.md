# Mesina Farms CRM release checklist

Complete each applicable item before publishing a release. Record skipped or failed checks; do not mark them verified.

## Automated checks
- [ ] `node --check server.mjs` passes.
- [ ] `npm test` passes.
- [ ] `npm run lint` passes.
- [ ] `npm run build` passes.
- [ ] Fresh-install SQL executes against a disposable PostgreSQL 16 database.
- [ ] Upgrade/migration checks pass against a copy of the previous-release database.

## Data integrity and security
- [ ] Create, edit, and delete representative farm/contact, order, delivery, expense, and attachment records.
- [ ] Confirm audit records include record identity, actor, timestamp, action, and changed fields.
- [ ] Confirm role restrictions still apply to CRUD, attachment access, and exports.
- [ ] Create a full SQL backup, verify its checksum, and restore it into a separate disposable database.
- [ ] Verify login, key record counts, sample records, and attachment retrieval after restore.

## Deployment and smoke test
- [ ] Validate a fresh deployment using Docker Compose and a disposable named volume.
- [ ] Validate an update against a copy of an existing deployment with its original `.env` and named volume.
- [ ] Verify a database backup before replacing containers.
- [ ] Confirm `/api/health` reports the package version and the app remains healthy.
- [ ] Login as Admin and a restricted role; verify critical screens and workflows.
- [ ] Record package hash, test outputs, tester, date, known issues, and rollback plan.

## v2.11.1 startup-recovery checks
- [ ] Verify startup creates `histories` when absent and preserves a populated `histories` table when present.
- [ ] Verify fresh-install SQL contains exactly one `CREATE TABLE agent_preferences` statement.
- [ ] Execute fresh-install SQL on an empty PostgreSQL 16 database.
- [ ] Test update against a copy of a previous database missing `histories`; verify all other table/record counts remain unchanged.
- [ ] Confirm the v2.11.1 health endpoint reported `2.11.1` and `crm_app` did not enter a restart loop.

## v2.11.3 network checks
- [ ] Validate `docker compose config --quiet` without requiring an existing `crm_network`.
- [ ] On a host with no CRM bridge network, run `docker compose up -d` and confirm Compose creates the service network automatically.
- [ ] Repeat with the normal direct Compose workflow and confirm the Compose-managed network is created automatically.
- [ ] Confirm Compose reuses the selected `CRM_POSTGRES_VOLUME` and never deletes it during update.


## v2.11.3 PostgreSQL volume checks
- [ ] With no volume present, direct `docker compose up -d` creates `crm_postgres_data`.
- [ ] With an existing `crm_postgres` container, verify `.env` selects the exact named volume mounted at `/var/lib/postgresql/data`.
- [ ] Stop and investigate any bind mount, missing mount, or `.env`/container volume mismatch before startup.
- [ ] No `docker compose down -v` or `docker volume rm` is used.


## v2.11.4 direct Compose checks

- [ ] Confirm deployment is Compose-only and `install.sh` is absent.
- [ ] Confirm `docker compose config --quiet` succeeds with a configured `.env`.
- [ ] On an existing installation, inspect `crm_postgres` and set `CRM_POSTGRES_VOLUME` to its exact named data volume before startup.
- [ ] Take and verify a PostgreSQL backup before updating.
- [ ] Run `docker compose up -d --build`; verify database health, app health and logs.
- [ ] Confirm no `down -v` or volume deletion was run.

## v2.11.5 logo transparency check

- [ ] In the sidebar header, confirm a transparent PNG logo shows the page background and no black square.
- [ ] Confirm a logo with an opaque background still renders without cropping or distortion.
- [ ] Confirm changing the logo is not required for the CSS fix to take effect.
