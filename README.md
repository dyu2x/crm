# Introducing Mesina Farms CRM

**Package version: 2.11.5**

## 1. Overview

Mesina Farms CRM is a customer and operations management system built to
support the day-to-day activities of Mesina Farms. It brings farm and
contact records, orders, delivery activity, financial records, and
administrative controls into one application.

The system is designed for use by authorized team members, with
role-based access and a central database so records can be managed
consistently.

## 2. What the system supports

### Farm and contact management

-   Maintain farm records and the people associated with each farm.
-   Identify point persons and associate records with the responsible
    agent where applicable.

### Orders and opportunities

-   Record and track customer orders.
-   Support opportunity tracking for orders that have not yet been
    accepted.
-   Use order statuses to follow progress through the workflow.

### Deliveries

-   Track delivery activity and related order information.
-   Associate delivery records with the relevant farm and order.

### Financial and operational records

-   Manage disbursements, purchases, extra expenses, and deposit
    transactions.
-   Keep supporting attachments with applicable records.
-   Track market prices, including per-piece and per-kilo pricing where
    configured.

### History and audit trail

-   Provide a history of recorded changes to support operational review
    and accountability.
-   The audit trail is intended to help administrators and authorized
    users understand activity in the system.

### Administration and access control

-   Provide administrative settings for users, roles, restrictions, and
    company branding.
-   Allow access to features to be controlled by role, with
    administrator privileges.

## 3. Deployment and data

The CRM is a self-hosted application built around Docker and PostgreSQL.
Its deployment can be managed on an Ubuntu/Proxmox environment, with
network access controlled through the farm's chosen private-network or
tunnel setup.

The application's PostgreSQL database stores the system's operational
data. In the documented package, uploaded record attachments are stored
in the database as binary data. A full database backup therefore
includes those attachments; filtered exports from the application should
not be treated as full backups.

Operational deployment details---including hostnames, credentials,
network configuration, and backup locations---should be maintained
separately and shared only with authorized administrators.

## 4. Benefits

-   **Centralized records:** Farm, contact, order, delivery, and
    financial information is maintained in one system.
-   **Workflow visibility:** Teams can follow records through their
    operational stages.
-   **Accountability:** History and audit features provide a record of
    system activity.
-   **Controlled access:** Role-based restrictions help limit sensitive
    actions and data exports.
-   **Self-hosting:** The organization retains control over its
    application environment and database.

## 5. Recommended improvements for the next version

The following items are recommendations for planning. They should not be
interpreted as features already implemented.

### Priority 1 --- Reliability and data integrity

1.  **Automated regression tests:** Add tests for critical workflows,
    including creating and editing farms, orders, deliveries, expenses,
    and attachments.
2.  **Audit coverage review:** Verify that every important create,
    update, and delete action is recorded with the relevant record,
    actor, timestamp, and changed fields.
3.  **Database constraints and validation:** Add appropriate
    required-field checks, uniqueness rules, and relationship validation
    to prevent incomplete or inconsistent records.
4.  **Backup and restore verification:** Automate scheduled backups,
    retention, and integrity checks; regularly test restoring a backup
    to a separate environment.
5.  **Release checklist:** Require a clean build, automated tests,
    migration checks, and a documented manual smoke test before
    publishing each release.

### Priority 2 --- Reporting and everyday usability

1.  **Saved filters and views:** Let users save frequently used searches
    and table configurations.
2.  **Improved dashboards:** Add role-appropriate summaries for orders,
    deliveries, outstanding payments, expenses, and follow-up tasks.
3.  **Consistent exports:** Ensure CSV, PDF, and XLSX exports reflect
    the active filters and permissions, and include clear generation
    timestamps.
4.  **Workflow alerts:** Add configurable reminders for pending
    opportunities, upcoming deliveries, overdue follow-ups, and
    incomplete payment or receipt details.
5.  **Bulk operations:** Consider permission-controlled bulk updates for
    common administrative tasks, with confirmation and audit logging.

### Priority 3 --- Security and administration

1.  **Access review tools:** Provide administrators with a clear view of
    users, roles, permissions, and last activity.
2.  **Session controls:** Add configurable session expiry and a way to
    revoke active sessions when needed.
3.  **Security hardening:** Review authentication, password policy,
    secret handling, rate limiting, and administrative actions.
4.  **Audit retention and search:** Make audit records searchable and
    define a retention policy appropriate to business needs.
5.  **Operational monitoring:** Add structured logs, service health
    checks, and alerts for application or database failures.

### Priority 4 --- Integrations and future growth

1.  **Document generation:** Improve invoice, receipt, delivery, and
    other business-document templates.
2.  **Messaging integration:** Consider approved email or messaging
    notifications for customer and internal workflows.
3.  **Mobile-friendly workflows:** Optimize common tasks for phones and
    tablets, especially delivery and field updates.
4.  **API documentation:** Document stable endpoints and authentication
    for future integrations.
5.  **Data portability:** Provide a documented full backup/restore
    process and controlled exports for migration or reporting.

## 6. Suggested next-version sequence

A practical order of work is:

1.  Establish a repeatable test and release process.
2.  Verify audit coverage and database integrity across core workflows.
3.  Confirm backup restoration and attachment recovery.
4.  Improve the most-used reports, filters, and dashboards.
5.  Add carefully scoped reminders and mobile workflow improvements.
6.  Review security and integrations after the core workflows are
    stable.

## 7. Version and scope note

This introduction describes the CRM's intended purpose and the
capabilities documented for the current project. Exact features and
behavior can vary by installed package and configuration. The
improvement items above are proposals for future work, not commitments
or claims that they are already available.

Before distributing this document externally, review it for any internal
deployment details that should remain confidential.


## 8. v2.08.32 reliability work

## v2.08.34 fresh-install startup fix

- Fixed the runtime image to include `src/utils/auditDiff.mjs`, which is imported by `server.mjs` and was missing from the v2.08.32 Docker image. Without this file, the Node process exits during startup and the reverse proxy may return HTTP 502.
- Updated the health endpoint version to 2.08.34.

- Added field-level audit diff generation for core state-managed farm, contact, opportunity, order, follow-up, invoice, delivery, and revenue records.
- Added unit tests for audit create/update/delete diff behavior.
- This release does not claim complete workflow integration coverage, automated backup scheduling/retention, or a verified restore drill; those remain release gates for subsequent work.

## v2.08.34 — Opportunities sources and account username cleanup

- Agent usernames now use the full normalized email address. The username column supports 255 characters, and the Agents list displays the full email without clipping the `@` symbol.
- Added the PostgreSQL `opportunities_sources` lookup table, exposed as **Opportunities Sources** in Status & Lookups. Administrators can add, edit, and delete unused entries; sources already assigned to opportunities cannot be deleted.
- Opportunity create and edit forms now load their Source choices from `opportunities_sources` rather than hardcoded values.
- Removed the Online Inquiry and Online Inquiry Sources screens, permissions, API routes, and application state mappings. The old Online Inquiry screens and mappings were retired. v2.11.0 explicitly retains legacy inquiry tables on disk rather than dropping any historical data during startup.
- Existing opportunities retain their Phone / In-person source values and are linked to the new lookup table.
- Automated Node test suite: 7 tests passed. `node --check server.mjs` passed. Frontend build/typecheck could not be completed in this environment because dependency installation timed out.


## 9. v2.09.0 — Business Intelligence & Financial Management

- Added a Business Intelligence page with selectable 30-day, 90-day, 12-month and all-time reporting periods.
- Added collected revenue, outstanding invoice amount, active order value and opportunity conversion indicators.
- Added a six-month collected-revenue trend and financial snapshot.
- Added explicit definitions to distinguish collected revenue, invoice totals and receivables. Net profit is intentionally not estimated where costs cannot be reliably linked to the same reporting period.
- Added an About & Version History section for application information and release notes. Future releases should append their version, date, improvements, fixes and deployment notes to this section and the release-notes file.
- Updated package and health endpoint version to 2.09.0.

The Business Intelligence page reads existing CRM records and does not require a database schema change. This package is still a fresh-install bundle for an empty database, not an in-place upgrade.


## 10. v2.10.0 — Automation & Workflow Management

- Added configurable automation rules with Admin-only rule administration and per-rule enable/disable controls.
- Added scheduled in-app reminders for pending/negotiating opportunities, overdue invoices, and upcoming deliveries.
- Added notification center, execution history and error logging.
- Added approval request submission and Manager/Admin decisions.
- Added Deposit Transactions date-range filtering.
- Existing PostgreSQL data, Docker deployment, ZITADEL authentication, branding and role permissions are retained.

Automation reminders are delivered in the in-app notification center. This release does not send email/SMS or push notifications; task-assignment and escalation triggers are available as configurable rule types but require a future task entity integration before they can execute actions.


## 11. v2.10.01 — Super Admin and expense item lookup

See `V2.10.01-RELEASE-NOTES.md` for the security, role access, expense lookup, audit filter and interface updates.

## 12. v2.10.02 — Mesina Payment Bridge

This release adds the filtered incoming GCash/Maya notification bridge. See `PAYMENT-BRIDGE-SETUP.md` for the NetBird deployment, device provisioning, Android setup, security controls and known notification-format limitations. Existing production data is preserved through additive, idempotent schema creation. Back up the database before updating.


## 13. v2.11.0 — Philippine locale, themes, responsiveness and secure Payment Bridge credentials

See `V2.11.0-RELEASE-NOTES.md` for the new `Asia/Manila` time handling, PHP currency formatting, account-level Light/Dark theme preferences, mobile layout refinement, HttpOnly-cookie-only CRM browser authentication, interaction-based inactivity timeout and independent Samsung device passwords.

For deployment and updates, use Docker Compose directly as documented in `INSTALL.md`. On an existing server, set `CRM_POSTGRES_VOLUME` to the exact named volume already mounted by `crm_postgres` before running `docker compose up -d --build`; keep your existing `.env` and take a PostgreSQL backup first. No `install.sh` is included. For GCash/Maya notification matching and Samsung setup, follow `PAYMENT-BRIDGE-SETUP.md`.


## 14. v2.11.1 — PostgreSQL startup recovery and installer cleanup

- Fixed the restart loop caused when an existing PostgreSQL database did not contain the `histories` table. Startup now creates the missing table with the expected schema before running additive column migrations; existing rows and tables are not dropped or replaced.
- Removed a duplicate `CREATE TABLE agent_preferences` statement that could abort fresh-database initialization.
- Updated the application, backup-export, health-endpoint and package version identifiers to `2.11.1`.
- Excluded documentation, tests, Android companion sources and host-side SQL/scripts from the Docker build context; these remain in the installer archive where they are needed.
- Removed the obsolete v2.10.01 direct-compose fresh-install guide. Use `INSTALL.md` and Docker Compose for current deployments.

For updates, retain the original `.env`, identify the exact volume mounted by `crm_postgres`, set `CRM_POSTGRES_VOLUME` to that name, take a PostgreSQL backup, then run `docker compose up -d --build`.

## 15. v2.11.2 — Docker network startup fix

- Pinned the Compose project name to `crm` and changed the CRM service network from external `crm_network` to a Compose-managed bridge network (`crm_crm_net`).
- Docker Compose now creates the network automatically when `docker compose up -d` runs, including when the command is invoked directly without the installer.
- Removed the normal installer dependency on `crm_network`; it is restored only as a temporary compatibility step if an old stopped database container needs it to start for backup.
- Kept the database volume at a stable explicit name so production records remain persistent across package-directory changes.
- Updated the application, health endpoint, backup-export, UI and package version identifiers to `2.11.3`.



## 16. v2.11.3 — Persistent PostgreSQL volume startup fix

- PostgreSQL data volume is now Compose-managed with the stable default name `crm_postgres_data`; a direct `docker compose up -d --build` creates it when absent.
- The installer detects the named volume mounted at `/var/lib/postgresql/data` in an existing `crm_postgres` container and persists that exact name in `.env` as `CRM_POSTGRES_VOLUME`.
- The installer refuses to continue if it detects a non-volume database mount or a mismatch between the detected existing volume and `.env`, rather than silently initializing an empty database.
- No `down -v`, volume deletion, or database reinitialization is performed by the installer.


## 17. v2.11.4 — Direct Docker Compose deployment

- Removed `install.sh`; the supported deployment and update workflow is Docker Compose only.
- Updated application, health endpoint, package metadata and About screen to v2.11.4.
- Documented explicit detection and configuration of the existing PostgreSQL data volume before running Compose.
- Compose continues to manage the bridge network and named volume automatically. Existing production deployments must set `CRM_POSTGRES_VOLUME` to the exact volume mounted by the existing `crm_postgres` container; do not assume a volume name or allow an empty volume to be selected.
- Start and update with `docker compose up -d --build`.

## 18. v2.11.5 — Transparent company logo background

- Removed the explicit black background from the sidebar company-logo frame. Transparent pixels now show the white page background instead of black.
- Kept the uploaded logo image unchanged; the fix is in the UI container styling and requires no database migration or branding re-upload.
- Kept deployment Compose-only. Start and update with `docker compose up -d` (or `docker compose up -d --build` after source changes).


## v2.11.6 discount authorization

Discounts in new orders require a single-use code generated by a role granted `Generate discount codes` in Role Restrictions. Authorized employees set a separate Discount Authorization password from Orders → Discount Authorization; it is stored as a bcrypt hash and is independent of Zitadel SSO. Codes expire 10 minutes after creation. The order creator enters the code and the authorized discount is applied automatically. `View discount audit records` controls access to the discount audit view.
