import express from 'express';
import pg from 'pg';
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import { isIP } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import { paginateRecords, buildFinancialReconciliation } from './src/utils/serverData.mjs';
import { diffRecords } from './src/utils/auditDiff.mjs';

const { Pool } = pg;
import { isPaymentNoteMessage } from './src/utils/paymentBridge.mjs';

const app = express();
const APP_TIME_ZONE = 'Asia/Manila';
process.env.TZ = APP_TIME_ZONE;
const configuredIdleMinutes = Number(process.env.SESSION_IDLE_TIMEOUT_MINUTES || 60);
const SESSION_IDLE_TIMEOUT_MINUTES = Number.isFinite(configuredIdleMinutes) ? Math.max(5, Math.min(480, configuredIdleMinutes)) : 60;
const port = Number(process.env.PORT || 3000);
// Trust forwarding headers only when the CRM origin is reachable exclusively
// through the configured reverse proxy (Cloudflare Tunnel / trusted proxy).
const TRUST_PROXY = process.env.TRUST_PROXY === '1';
app.set('trust proxy', TRUST_PROXY ? 1 : false);

function isPublicIPv4(value) {
  const ip = String(value || '').trim().replace(/^::ffff:/i, '');
  if (isIP(ip) !== 4) return false;
  const octets = ip.split('.').map(Number);
  const [a,b,c] = octets;
  // Exclude private, shared, loopback, link-local, documentation, benchmark,
  // multicast, reserved and other non-globally-routable IPv4 ranges.
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && (b === 168 || (b === 0 && c === 0) || (b === 0 && c === 2) || (b === 88 && c === 99) || (b === 0 && c === 0))) return false;
  if (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) return false;
  if (a === 203 && b === 0 && c === 113) return false;
  return true;
}
function publicIPv4FromHeader(value) {
  // X-Forwarded-For can contain multiple proxy hops. Select the first
  // globally-routable IPv4, not a Docker/LAN/private intermediate address.
  for (const item of String(value || '').split(',')) {
    const candidate = item.trim().replace(/^\[|\]$/g, '').replace(/^::ffff:/i, '');
    if (isPublicIPv4(candidate)) return candidate;
  }
  return null;
}
function isPublicIPv6(value) {
  const ip = String(value || '').trim().toLowerCase().split('%')[0];
  // Global unicast IPv6 is currently allocated from 2000::/3.
  if (isIP(ip) !== 6 || !/^[23]/.test(ip)) return false;
  if (ip.startsWith('2001:db8:')) return false; // documentation range
  return true;
}
function publicIPv6FromHeader(value) {
  for (const item of String(value || '').split(',')) {
    const candidate = item.trim().replace(/^\[|\]$/g, '').split('%')[0];
    if (isPublicIPv6(candidate)) return candidate;
  }
  return null;
}
function getClientIpInfo(req) {
  const candidates = TRUST_PROXY
    ? [
        ['cf-connecting-ip', req.get('cf-connecting-ip')],
        ['true-client-ip', req.get('true-client-ip')],
        ['x-real-ip', req.get('x-real-ip')],
        ['x-forwarded-for', req.get('x-forwarded-for')],
      ]
    : [['socket-remote-address', req.socket?.remoteAddress]];
  for (const [source, value] of candidates) {
    const ipv4 = publicIPv4FromHeader(value);
    const ipv6 = publicIPv6FromHeader(value);
    if (ipv4 || ipv6) return { ip: ipv4 || ipv6, ipv4_address: ipv4, ipv6_address: ipv6, source };
  }
  return { ip: null, ipv4_address: null, ipv6_address: null, source: 'no-public-ip-observed' };
}
function getClientPublicIp(req) {
  return getClientIpInfo(req).ip;
}
function classifyClientIp(ip) {
  return {
    ipv4_address: ip && isPublicIPv4(ip) ? ip : null,
    ipv6_address: ip && isPublicIPv6(ip) ? ip : null,
  };
}
function classifyClientIpPair(value, fallback) {
  const pair = value && typeof value === 'object' ? value : {};
  const fallbackInfo = fallback || {};
  const ipv4 = isPublicIPv4(pair.ipv4_address) ? pair.ipv4_address : fallbackInfo.ipv4_address;
  const ipv6 = isPublicIPv6(pair.ipv6_address) ? pair.ipv6_address : fallbackInfo.ipv6_address;
  return { ipv4_address: ipv4 || null, ipv6_address: ipv6 || null };
}
const pool = new Pool({
  host: process.env.PGHOST || 'db',
  port: Number(process.env.PGPORT || 5432),
  database: process.env.PGDATABASE || process.env.POSTGRES_DB || 'mesina_crm',
  user: process.env.PGUSER || process.env.POSTGRES_USER || 'crm_user',
  password: process.env.PGPASSWORD ?? process.env.POSTGRES_PASSWORD,
  max: 15,
  options: '-c timezone=Asia/Manila',
  ssl: process.env.PGSSL === 'true' ? { rejectUnauthorized: false } : undefined,
});
const secret = process.env.JWT_SECRET;
if (!secret || secret.length < 32 || secret.startsWith('CHANGE_ME')) throw new Error('Set a unique JWT_SECRET of at least 32 characters in .env.');
if (!process.env.POSTGRES_PASSWORD || process.env.POSTGRES_PASSWORD.startsWith('CHANGE_ME')) throw new Error('Set a unique POSTGRES_PASSWORD in .env before startup.');
app.disable('x-powered-by');
app.use((req,res,next)=>{ res.setHeader('X-Content-Type-Options','nosniff'); res.setHeader('X-Frame-Options','DENY'); res.setHeader('Referrer-Policy','strict-origin-when-cross-origin'); res.setHeader('Permissions-Policy','camera=(), microphone=(), geolocation=()'); res.setHeader('Content-Security-Policy', "default-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'; object-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' data:; connect-src 'self' https://api.ipify.org https://api6.ipify.org https://ipwho.is; upgrade-insecure-requests"); if (req.path.startsWith('/api/')) res.setHeader('Cache-Control','no-store, no-cache, must-revalidate, private'); next(); });
app.use(express.json({ limit: '25mb' }));
// Also create this on existing deployments; fresh-install SQL defines it directly.


const tableKeys = ['branding','agents','marketPrices','farmRegistries','contactPeople','opportunities','orders','followUpOrders','invoices','deliveries','revenues','histories','opportunityStatuses','followUpStatuses','followUpMethods','deliveryStatuses','paymentStatuses','paymentMethods','orderStatuses','rolePermissions','overviewVisibility','opportunitiesSources'];
const tabToState = { automation: null, dashboard: null, opportunities:'opportunities', orders:'orders', follow_up_orders:'followUpOrders', invoices:'invoices', deliveries:'deliveries', revenues:'revenues', farm_registries:'farmRegistries', contact_people:'contactPeople', agents:'agents', catalog:'marketPrices', histories:'histories', status_tables:['opportunityStatuses','opportunitiesSources','followUpStatuses','followUpMethods','deliveryStatuses','paymentStatuses','paymentMethods'], payment_bridge:null, payment_bridge_admin:null };
const defaultPermissions = {
  Admin: [...Object.keys(tabToState),'business_intelligence','expenses_overview','employees','attendance','weekly_attendance','salaries','disbursements','disbursements_list','purchases','purchases_list','extra_expenses','petty_cash','deposit_transactions','payment_method_list','expense_report_item_list','payment_bridge','payment_bridge_admin'],
  'Sales Agent':['dashboard','opportunities','orders','follow_up_orders','farm_registries','contact_people','catalog','payment_bridge'],
  Manager:['dashboard','agents'],
  'Booking Agent':['dashboard','opportunities','orders','follow_up_orders','farm_registries','contact_people','catalog'],
  'Delivery Agent':['dashboard','orders','deliveries','farm_registries','contact_people'],
};
async function init() {
  // Repair an incomplete legacy schema without touching any existing rows.
  // Some earlier installs reached this startup path without the histories table;
  // create the expected empty table before applying the additive IP-column migration.
  await pool.query(`CREATE TABLE IF NOT EXISTS histories (
    history_id SERIAL PRIMARY KEY,
    table_name VARCHAR(100) NOT NULL,
    modified_field VARCHAR(100) NOT NULL,
    old_value TEXT,
    new_value TEXT,
    action_type VARCHAR(50) NOT NULL,
    date_and_time TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    modifying_agent VARCHAR(255) NOT NULL,
    ip_address VARCHAR(100),
    ipv4_address VARCHAR(45),
    ipv6_address VARCHAR(45)
  )`);

  // Keep the history IP fields compatible with earlier v2.05 databases.
  await pool.query(`ALTER TABLE histories
    ADD COLUMN IF NOT EXISTS ip_address VARCHAR(100),
    ADD COLUMN IF NOT EXISTS ipv4_address VARCHAR(45),
    ADD COLUMN IF NOT EXISTS ipv6_address VARCHAR(45)`);
  // Classify legacy IP values without discarding the original compatibility field.
  await pool.query(`UPDATE histories SET ipv4_address = ip_address
    WHERE ipv4_address IS NULL AND ip_address IS NOT NULL AND position(':' in ip_address) = 0`);
  await pool.query(`UPDATE histories SET ipv6_address = ip_address
    WHERE ipv6_address IS NULL AND ip_address IS NOT NULL AND position(':' in ip_address) > 0`);
  await pool.query(`UPDATE crm_branding SET company_name='Farm Operations' WHERE company_name='Mesina Farms'`);
  await pool.query(`UPDATE crm_state SET state=jsonb_set(state,'{branding,company_name}','\"Farm Operations\"'::jsonb,true),updated_at=now() WHERE id=1 AND state#>>'{branding,company_name}'='Mesina Farms'`);
  await pool.query(`ALTER TABLE crm_branding ADD COLUMN IF NOT EXISTS login_heading varchar(255), ADD COLUMN IF NOT EXISTS login_description text, ADD COLUMN IF NOT EXISTS login_footer varchar(255), ADD COLUMN IF NOT EXISTS login_background_image text, ADD COLUMN IF NOT EXISTS table_icon_config jsonb NOT NULL DEFAULT '{}'::jsonb`);
  await pool.query(`ALTER TABLE agents ADD COLUMN IF NOT EXISTS zitadel_user_id TEXT UNIQUE`);
  await pool.query(`ALTER TABLE agents ADD COLUMN IF NOT EXISTS discount_pin_hash TEXT`);
  await pool.query(`CREATE TABLE IF NOT EXISTS discount_codes (id BIGSERIAL PRIMARY KEY, code VARCHAR(32) NOT NULL UNIQUE, generated_by BIGINT NOT NULL REFERENCES agents(agent_id), discount_type VARCHAR(12) NOT NULL CHECK(discount_type IN ('percent','fixed')), discount_value NUMERIC(14,2) NOT NULL CHECK(discount_value>0), created_at TIMESTAMPTZ NOT NULL DEFAULT now(), expires_at TIMESTAMPTZ NOT NULL, redeemed_at TIMESTAMPTZ, redeemed_by BIGINT REFERENCES agents(agent_id), order_id BIGINT, status VARCHAR(16) NOT NULL DEFAULT 'Generated' CHECK(status IN ('Generated','Applied','Expired','Revoked'))); CREATE INDEX IF NOT EXISTS idx_discount_codes_audit ON discount_codes(created_at DESC); CREATE INDEX IF NOT EXISTS idx_discount_codes_expiry ON discount_codes(expires_at,status);`);
  await pool.query(`ALTER TABLE agents ALTER COLUMN username TYPE VARCHAR(255)`);
  // New staff records must wait for explicit Admin approval. This changes only
  // the default for future rows; existing account statuses are not modified.
  await pool.query(`ALTER TABLE agents ALTER COLUMN status SET DEFAULT 'Inactive'`);
  await pool.query(`ALTER TABLE crm_sessions ADD COLUMN IF NOT EXISTS id_token TEXT, ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now()`);
  await pool.query(`CREATE TABLE IF NOT EXISTS agent_preferences (agent_id BIGINT PRIMARY KEY REFERENCES agents(agent_id) ON DELETE CASCADE, theme VARCHAR(10) NOT NULL DEFAULT 'light' CHECK(theme IN ('light','dark')), updated_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
  await pool.query(`CREATE TABLE IF NOT EXISTS uploads (id BIGSERIAL PRIMARY KEY, entity_type VARCHAR(40) NOT NULL CHECK (entity_type IN ('deliveries','disbursements','purchases','extra_expenses','deposit_transactions')), entity_id BIGINT NOT NULL, file_name TEXT NOT NULL, mime_type VARCHAR(255) NOT NULL DEFAULT 'application/octet-stream', file_size BIGINT NOT NULL CHECK (file_size >= 0), file_data BYTEA NOT NULL, uploaded_by VARCHAR(255), created_at TIMESTAMPTZ NOT NULL DEFAULT now()); CREATE INDEX IF NOT EXISTS idx_uploads_entity ON uploads(entity_type,entity_id,created_at DESC)`);
  await pool.query(`CREATE TABLE IF NOT EXISTS expense_report_item_list (id SERIAL PRIMARY KEY, name VARCHAR(255) NOT NULL UNIQUE, description TEXT)`);
  await pool.query(`INSERT INTO roles(name,description,is_system) VALUES('Super Admin','Unrestricted CRM superuser access',true) ON CONFLICT(name) DO NOTHING`);
  await pool.query(`UPDATE crm_state SET state=jsonb_set(jsonb_set(state,'{rolePermissions,Admin}',(SELECT COALESCE(jsonb_agg(DISTINCT value),'[]'::jsonb) FROM jsonb_array_elements_text(COALESCE(state#>'{rolePermissions,Admin}','[]'::jsonb) || '["business_intelligence","automation","petty_cash","deposit_transactions","payment_method_list","expense_report_item_list","payment_bridge","payment_bridge_admin"]'::jsonb) AS p(value)),true),'{rolePermissions,Sales Agent}',(SELECT COALESCE(jsonb_agg(DISTINCT value),'[]'::jsonb) FROM jsonb_array_elements_text(COALESCE(state#>'{rolePermissions,Sales Agent}','[]'::jsonb) || '["payment_bridge"]'::jsonb) AS p(value)),true),updated_at=now() WHERE id=1`);
  // Payment Bridge: additive, idempotent schema. Existing financial records are untouched.
  await pool.query(`CREATE TABLE IF NOT EXISTS payment_bridge_devices (
    id BIGSERIAL PRIMARY KEY, device_name VARCHAR(120) NOT NULL,
    token_hash CHAR(64) NOT NULL UNIQUE, status VARCHAR(20) NOT NULL DEFAULT 'Active' CHECK(status IN ('Active','Revoked')),
    created_by VARCHAR(255), created_at TIMESTAMPTZ NOT NULL DEFAULT now(), last_seen_at TIMESTAMPTZ,
    revoked_at TIMESTAMPTZ
  );
  CREATE TABLE IF NOT EXISTS wallet_incoming_notifications (
    id BIGSERIAL PRIMARY KEY, device_id BIGINT NOT NULL REFERENCES payment_bridge_devices(id),
    provider VARCHAR(20) NOT NULL CHECK(provider IN ('GCash','Maya')),
    provider_transaction_id VARCHAR(255), notification_hash CHAR(64) NOT NULL,
    sender_name VARCHAR(255), sender_mobile_masked VARCHAR(40), amount NUMERIC(14,2) NOT NULL CHECK(amount > 0),
    currency CHAR(3) NOT NULL DEFAULT 'PHP', payment_message TEXT NOT NULL,
    transaction_at TIMESTAMPTZ, captured_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    verification_status VARCHAR(30) NOT NULL DEFAULT 'Pending Verification' CHECK(verification_status IN ('Pending Verification','Confirmed','Rejected')),
    linked_deposit_id INTEGER REFERENCES deposit_transactions(id), verified_by INTEGER REFERENCES agents(agent_id),
    verified_at TIMESTAMPTZ, verification_note TEXT,
    UNIQUE(device_id, notification_hash)
  );
  CREATE INDEX IF NOT EXISTS idx_wallet_notifications_status_date ON wallet_incoming_notifications(verification_status,captured_at DESC);
  CREATE INDEX IF NOT EXISTS idx_wallet_notifications_provider_ref ON wallet_incoming_notifications(provider,provider_transaction_id);
  CREATE UNIQUE INDEX IF NOT EXISTS uq_wallet_notification_provider_reference ON wallet_incoming_notifications(provider,provider_transaction_id) WHERE provider_transaction_id IS NOT NULL;
  CREATE TABLE IF NOT EXISTS payment_bridge_audit (
    id BIGSERIAL PRIMARY KEY, notification_id BIGINT REFERENCES wallet_incoming_notifications(id),
    actor_agent_id INTEGER REFERENCES agents(agent_id), action VARCHAR(40) NOT NULL,
    details JSONB NOT NULL DEFAULT '{}'::jsonb, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  INSERT INTO payment_method_list(name,description) VALUES ('GCash','Incoming GCash wallet payment'),('Maya','Incoming Maya wallet payment') ON CONFLICT(name) DO NOTHING`);
  await pool.query(`CREATE TABLE IF NOT EXISTS automation_rules (id BIGSERIAL PRIMARY KEY, name VARCHAR(160) NOT NULL, trigger_type VARCHAR(50) NOT NULL CHECK (trigger_type IN ('opportunity_followup','invoice_overdue','delivery_upcoming','task_assignment','task_escalation','approval_required')), days_offset INTEGER NOT NULL DEFAULT 0, target_role VARCHAR(100), enabled BOOLEAN NOT NULL DEFAULT true, config JSONB NOT NULL DEFAULT '{}'::jsonb, created_by VARCHAR(255), updated_at TIMESTAMPTZ NOT NULL DEFAULT now()); CREATE TABLE IF NOT EXISTS automation_notifications (id BIGSERIAL PRIMARY KEY, recipient_agent_id INTEGER REFERENCES agents(agent_id) ON DELETE CASCADE, title VARCHAR(200) NOT NULL, message TEXT NOT NULL, category VARCHAR(50) NOT NULL, entity_type VARCHAR(50), entity_id BIGINT, dedupe_key TEXT UNIQUE, read_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT now()); CREATE TABLE IF NOT EXISTS automation_runs (id BIGSERIAL PRIMARY KEY, rule_id BIGINT REFERENCES automation_rules(id) ON DELETE SET NULL, rule_name TEXT NOT NULL, status VARCHAR(20) NOT NULL, message TEXT NOT NULL, executed_at TIMESTAMPTZ NOT NULL DEFAULT now()); CREATE TABLE IF NOT EXISTS approval_requests (id BIGSERIAL PRIMARY KEY, title VARCHAR(200) NOT NULL, details TEXT NOT NULL DEFAULT '', requested_by INTEGER REFERENCES agents(agent_id), assigned_role VARCHAR(100) NOT NULL DEFAULT 'Admin', status VARCHAR(20) NOT NULL DEFAULT 'Pending', decision_by INTEGER REFERENCES agents(agent_id), decision_note TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), decided_at TIMESTAMPTZ)`);
  await pool.query(`INSERT INTO automation_rules(name,trigger_type,days_offset,target_role,enabled) SELECT v.name,v.trigger_type,v.days_offset,v.target_role,true FROM (VALUES ('Opportunity follow-up reminder','opportunity_followup',2,'Sales Agent'),('Overdue invoice reminder','invoice_overdue',0,'Admin'),('Upcoming delivery notification','delivery_upcoming',1,'Delivery Agent')) v(name,trigger_type,days_offset,target_role) WHERE NOT EXISTS (SELECT 1 FROM automation_rules WHERE trigger_type=v.trigger_type)`);
  await pool.query(`SELECT 1 FROM crm_state, crm_state_records, crm_branding, roles, agents, crm_sessions, auth_login_attempts, crm_audit_events, market_price, opportunity_statuses, fu_orders_statuses, fu_orders_method, delivery_statuses, payment_statuses, paymemt_methods, farm_registries, contact_people, opportunities, orders, follow_up_orders, invoices, deliveries, revenues, histories, employees, attendance, disbursements_list, disbursements, purchases_list, purchases, extra_expenses, expense_report_item_list LIMIT 0`);
  // Legacy online-inquiry tables are intentionally retained. This release must not
  // delete historical production data, even for features no longer exposed in the UI.
  // Opportunity sources are now managed as a first-class lookup table.
  await pool.query(`CREATE TABLE IF NOT EXISTS opportunities_sources (id SERIAL PRIMARY KEY, name VARCHAR(100) NOT NULL UNIQUE, description TEXT NOT NULL DEFAULT '')`);
  await pool.query(`INSERT INTO opportunities_sources(name,description) VALUES ('Phone','Phone call'),('In-person/Walk-in','Walk-in or in-person inquiry') ON CONFLICT(name) DO NOTHING`);
  await pool.query(`ALTER TABLE opportunities DROP CONSTRAINT IF EXISTS opportunities_source_check`);
  await pool.query(`ALTER TABLE opportunities DROP CONSTRAINT IF EXISTS opportunities_source_fkey`);
  await pool.query(`ALTER TABLE opportunities ALTER COLUMN source TYPE VARCHAR(100)`);
  await pool.query(`ALTER TABLE opportunities ADD CONSTRAINT opportunities_source_fkey FOREIGN KEY (source) REFERENCES opportunities_sources(name) ON UPDATE CASCADE ON DELETE RESTRICT`);
  // Username is the verified email address, not a truncated/derived nickname.
  await pool.query(`UPDATE agents SET username=lower(trim(email)) WHERE email IS NOT NULL AND trim(email) <> '' AND position('@' in email) > 1 AND lower(trim(username)) <> lower(trim(email))`);
  // Add the percentage column safely for existing PostgreSQL installations. Fresh installs already include it in the single schema script.
  await pool.query(`ALTER TABLE orders ADD COLUMN IF NOT EXISTS discount_percent NUMERIC(5,2) NOT NULL DEFAULT 0.00 CHECK (discount_percent >= 0 AND discount_percent <= 100)`);
  await pool.query(`CREATE TABLE IF NOT EXISTS crm_backup_exports (export_id VARCHAR(36) PRIMARY KEY, admin_agent_id INTEGER NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), downloaded_at TIMESTAMPTZ, consumed_at TIMESTAMPTZ)`);
  await pool.query("DELETE FROM auth_login_attempts WHERE window_started_at < now()-interval '2 days'");
  const adminCheck = await pool.query("SELECT agent_id FROM agents WHERE lower(email)='admin@localhost'");
  if (!adminCheck.rowCount) {
    const initialPassword = String(process.env.ADMIN_INITIAL_PASSWORD || '');
    if (initialPassword.length < 12 || initialPassword.startsWith('CHANGE_ME')) throw new Error('Set ADMIN_INITIAL_PASSWORD to a unique password of at least 12 characters before first startup.');
    await pool.query(`INSERT INTO agents (name,email,status,role,username,password,date_started) VALUES ($1,$2,'Active','Admin','admin@localhost',$3,now())`, ['Administrator', 'admin@localhost', await bcrypt.hash(initialPassword, 12)]);
  }
  // Load the current CRM document; PostgreSQL master tables remain authoritative.
  const savedState = await pool.query('SELECT state FROM crm_state WHERE id=1');
  // One-time and ongoing reconciliation: migrate the currently saved CRM
  // document into real PostgreSQL tables on startup, including existing data.
  if (savedState.rows[0]?.state) {
    const syncClient = await pool.connect();
    try {
      await syncClient.query('BEGIN');
      await syncRelationalCollections(syncClient, savedState.rows[0].state);
      await syncClient.query('COMMIT');
    } catch (error) {
      await syncClient.query('ROLLBACK');
      throw error;
    } finally { syncClient.release(); }
  }
  // The roles table is authoritative. Do not recreate deleted role rows from stale
  // crm_state.rolePermissions keys during startup; the browser refreshes and prunes those keys.
  const savedAgents = savedState.rows[0]?.state?.agents;
  if (Array.isArray(savedAgents)) {
    for (const agent of savedAgents) {
      if (!agent.agent_id || !agent.username || !agent.name || !agent.role) continue;
      const existingAgent = await pool.query('SELECT agent_id,password FROM agents WHERE agent_id=$1 OR lower(username)=lower($2) LIMIT 1',[agent.agent_id,agent.username]);
      if (existingAgent.rowCount) {
        // Keep identity-provider-managed username/email out of the legacy state migration.
        await pool.query(`UPDATE agents SET name=$1,address=$2,phone=$3,status=$4,role=$5,
          password=CASE WHEN $6<>'' THEN $6 ELSE password END,date_started=$7,avatar_url=COALESCE($8,avatar_url)
          WHERE agent_id=$9`,[agent.name,agent.address||null,agent.phone||null,agent.status||'Active',agent.role,agent.password||'',agent.date_started||new Date().toISOString(),agent.avatar_url||null,existingAgent.rows[0].agent_id]);
      }
    }
    await pool.query(`SELECT setval(pg_get_serial_sequence('agents','agent_id')::regclass,
      GREATEST(COALESCE((SELECT MAX(agent_id) FROM agents WHERE agent_id < 1000000000000),1),1),true)`);
  }
}
async function signToken(agent, idToken = null) {
  const jti = crypto.randomUUID();
  const exp = Math.floor(Date.now()/1000)+60*60*12;
  const payload = Buffer.from(JSON.stringify({ sub: agent.agent_id, role: agent.role, jti, exp })).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  await pool.query('INSERT INTO crm_sessions(token_id,agent_id,expires_at,id_token,last_seen_at) VALUES($1,$2,to_timestamp($3),$4,now())',[jti,agent.agent_id,exp,idToken]);
  return `${payload}.${sig}`;
}
async function auth(req,res,next) {
  try {
    // Browser/API authentication is cookie-only. The signing secret and signed
    // session value are never placed in localStorage or exposed to JavaScript.
    const cookieToken = String(req.headers.cookie || '').split(';').map(v => v.trim()).find(v => v.startsWith('crm_session='))?.slice('crm_session='.length);
    if (!cookieToken) return res.status(401).json({error:'Authentication required'});
    const token = decodeURIComponent(cookieToken);
    const [payload,sig] = token.split('.');
    if (!payload || !sig) return res.status(401).json({error:'Invalid session'});
    const expected = crypto.createHmac('sha256',secret).update(payload).digest();
    const actual = Buffer.from(sig,'base64url');
    if (actual.length !== expected.length || !crypto.timingSafeEqual(actual,expected)) return res.status(401).json({error:'Invalid session'});
    const data = JSON.parse(Buffer.from(payload,'base64url').toString());
    if (data.exp < Date.now()/1000) return res.status(401).json({error:'Session expired'});
    const session = await pool.query(`SELECT token_id FROM crm_sessions
      WHERE token_id=$1 AND agent_id=$2 AND expires_at>now()
      AND last_seen_at > now() - ($3::int * interval '1 minute')`,[data.jti,data.sub,SESSION_IDLE_TIMEOUT_MINUTES]);
    if (!session.rowCount) return res.status(401).json({error:'Session expired or inactive. Please sign in again.'});
    const { rows } = await pool.query('SELECT agent_id,name,role,username,status,email,phone,address,date_started,avatar_url,zitadel_user_id FROM agents WHERE agent_id=$1 AND status=$2',[data.sub,'Active']);
    if (!rows[0]) return res.status(401).json({error:'Account unavailable'});
    req.user = { ...rows[0], auth_provider: rows[0].zitadel_user_id ? 'zitadel' : 'local' }; req.token = token; req.sessionId = data.jti; next();
  } catch { return res.status(401).json({error:'Invalid session'}); }
}
async function getState(client = pool) {
  const result = await client.query('SELECT state FROM crm_state WHERE id=1');
  const state = result.rows[0]?.state || null;
  if (!state) return null;

  // crm_branding is the normalized PostgreSQL source of truth for company
  // identity and visual settings. This also makes direct pgAdmin edits visible
  // without requiring a separate browser-state migration.
  const brandingResult = await client.query(
    `SELECT id, company_name, company_logo, tagline, subtitle,
            login_heading, login_description, login_footer,
            login_background_image, favicon, table_icon_config, updated_at
       FROM crm_branding
      WHERE id = 1
      LIMIT 1`
  );
  const brandingRow = brandingResult.rows[0];
  if (brandingRow) {
    state.branding = {
      ...(state.branding || {}),
      ...brandingRow,
      id: Number(brandingRow.id),
      table_icon_config: brandingRow.table_icon_config || {},
    };
  }
  // Histories are written directly by expense endpoints. Read the normalized
  // table here so the audit page sees those entries immediately, rather than
  // relying on the older JSON state snapshot.
  const historyResult = await client.query(`SELECT history_id, table_name, modified_field,
      old_value, new_value, action_type, date_and_time, modifying_agent,
      ip_address, ipv4_address, ipv6_address
    FROM histories ORDER BY history_id DESC`);
  state.histories = historyResult.rows.map(row => ({
    ...row,
    history_id: Number(row.history_id),
    entry_table: row.table_name,
    field_name: row.modified_field,
    modifiers_name: row.modifying_agent,
  }));
  const opportunitySourcesResult = await client.query('SELECT id,name,description FROM opportunities_sources ORDER BY name');
  state.opportunitiesSources = opportunitySourcesResult.rows.map(row => ({ id:Number(row.id), name:row.name, description:row.description || '' }));
  return state;
}
const mirroredCollections = ['agents','marketPrices','farmRegistries','contactPeople','opportunities','orders','followUpOrders','invoices','deliveries','revenues','histories','opportunityStatuses','opportunitiesSources','followUpStatuses','followUpMethods','deliveryStatuses','paymentStatuses','paymentMethods','orderStatuses'];
async function refreshStateRecordMirror(client, state) {
  await client.query('DELETE FROM crm_state_records');
  for (const key of mirroredCollections) {
    const rows = Array.isArray(state?.[key]) ? state[key] : [];
    for (let i=0; i<rows.length; i++) {
      const row = rows[i] || {};
      const idField = Object.keys(row).find(k => /(^id$|_id$)/i.test(k));
      const recordKey = String(idField && row[idField] != null ? row[idField] : i+1);
      await client.query('INSERT INTO crm_state_records(table_name,record_key,data) VALUES($1,$2,$3::jsonb)', [key,recordKey,JSON.stringify(row)]);
    }
  }
}


// Persist the JSON state snapshot into the normalized PostgreSQL tables as well.
// The CRM UI still uses its state document, but pgAdmin users can inspect and
// query the same records in the corresponding relational tables.
const relationalCollections = [
  { key:'branding', table:'crm_branding', pk:'id', object:true, fields:{ id:'id', company_name:'company_name', company_logo:'company_logo', tagline:'tagline', subtitle:'subtitle', login_heading:'login_heading', login_description:'login_description', login_footer:'login_footer', login_background_image:'login_background_image', favicon:'favicon', table_icon_config:'table_icon_config', updated_at:'updated_at' }, json:['table_icon_config'] },
  { key:'marketPrices', table:'market_price', pk:'market_price_id', id:'market_price_id', fields:{ market_price_id:'market_price_id', name:'name', description:'description', price:'price', unit:'unit', notes:'notes' } },
  { key:'farmRegistries', table:'farm_registries', pk:'farm_id', id:'farm_id', fields:{ farm_id:'farm_id', farm_name:'farm_name', farm_address:'farm_address', coordinates_lat_lng:'coordinates_lat_lng', designated_point_person:'designated_point_person', farm_phone:'farm_phone', farm_email:'farm_email', date_created:'date_created', assigned_agent:'assigned_agent' } },
  { key:'contactPeople', table:'contact_people', pk:'contact_id', id:'contact_id', fields:{ contact_id:'contact_id', contact_person_name:'contact_person_name', farm_name:'farm_name', is_point_person:'is_point_person', phone_number:'phone_number', email_address:'email_address', address:'address', is_active:'is_active', date_created:'date_created', assigned_agent:'assigned_agent' } },
  { key:'opportunitiesSources', table:'opportunities_sources', pk:'id', id:'id', fields:{ id:'id', name:'name', description:'description' } },
  { key:'opportunities', table:'opportunities', pk:'opportunity_id', id:'opportunity_id', fields:{ opportunity_id:'opportunity_id', contact_id:'contact_id', contact_person:'contact_person', phone:'phone', fish_category:'fish_category', quantity:'quantity', status:'status', contacted_by:'contacted_by', source:'source', date_created:'date_created', notes:'notes' } },
  { key:'orders', table:'orders', pk:'order_id', id:'order_id', fields:{ order_id:'order_id', opportunity_id:'opportunity_id', farm_name:'farm_name', contact_person:'contact_person', fish_category:'fish_category', quantity:'quantity', price:'price', price_unit:'price_unit', discount:'discount', discount_percent:'discount_percent', discount_enabled:'discount_enabled', total_price:'total_price', order_date:'order_date', delivery_date:'delivery_date', status:'status', booking_agent:'booking_agent', notes:'notes' } },
  { key:'followUpOrders', table:'follow_up_orders', pk:'follow_up_orders_id', id:'follow_up_orders_id', fields:{ follow_up_orders_id:'follow_up_orders_id', order_id:'order_id', opportunity_id:'opportunity_id', farm_name:'farm_name', contact_person_name:'contact_person_name', contact_number:'contact_number', contact_email:'contact_email', date_of_inquiry:'date_of_inquiry', fish_category:'fish_category', quantity:'quantity', status:'status', verified_up_by:'verified_up_by', delivery_date:'delivery_date', landmarks:'landmarks', notes:'notes' } },
  { key:'invoices', table:'invoices', pk:'invoice_id', id:'invoice_id', fields:{ invoice_id:'invoice_id', follow_up_orders_id:'follow_up_orders_id', order_id:'order_id', official_receipt_id:'official_receipt_id', farm_name:'farm_name', contact_person_name:'contact_person_name', fish_category:'fish_category', quantity:'quantity', item_price_per_piece:'item_price_per_piece', item_unit:'item_unit', subtotal:'subtotal', discount:'discount', discount_enabled:'discount_enabled', pricing_snapshot:'pricing_snapshot', total_price:'total_price', or_issued_by:'or_issued_by', payment_received_by:'payment_received_by', payment_method:'payment_method', payment_status:'payment_status', date_created:'date_created', delivery_date:'delivery_date', notes:'notes' }, json:['pricing_snapshot'] },
  { key:'deliveries', table:'deliveries', pk:'delivery_id', id:'delivery_id', fields:{ delivery_id:'delivery_id', invoice_id:'invoice_id', farm_name:'farm_name', farm_address:'farm_address', farm_phone:'farm_phone', farm_gps_coordinates:'farm_gps_coordinates', delivered_by:'delivered_by', status:'status', payment_collected_by:'payment_collected_by', payment_method:'payment_method', payment_status:'payment_status', fulfillment_accepted_by:'fulfillment_accepted_by', landmarks:'landmarks', delivery_notes:'delivery_notes', date_created:'date_created', delivery_date:'delivery_date', delivered_date:'delivered_date' } },
  { key:'revenues', table:'revenues', pk:'revenue_id', id:'revenue_id', fields:{ revenue_id:'revenue_id', invoice_id:'invoice_id', delivery_id:'delivery_id', delivery_status:'delivery_status', payment_collected_by:'payment_collected_by', revenue_amount:'revenue_amount', payment_method:'payment_method', delivered_date:'delivered_date' } },
  { key:'histories', table:'histories', pk:'history_id', id:'history_id', fields:{ history_id:'history_id', table_name:'table_name', modified_field:'modified_field', old_value:'old_value', new_value:'new_value', action_type:'action_type', date_and_time:'date_and_time', modifying_agent:'modifying_agent', ip_address:'ip_address', ipv4_address:'ipv4_address', ipv6_address:'ipv6_address' } },
  { key:'opportunityStatuses', table:'opportunity_statuses', pk:'opportunity_status_id', id:'id', fields:{ opportunity_status_id:'id', name:'name', description:'description' } },
  { key:'followUpStatuses', table:'fu_orders_statuses', pk:'fu_opportunities_status_id', id:'id', fields:{ fu_opportunities_status_id:'id', name:'name', description:'description' } },
  { key:'followUpMethods', table:'fu_orders_method', pk:'fu_orders_method_id', id:'id', fields:{ fu_orders_method_id:'id', name:'name', description:'description' } },
  { key:'deliveryStatuses', table:'delivery_statuses', pk:'delivery_status_id', id:'id', fields:{ delivery_status_id:'id', name:'name', description:'description' } },
  { key:'paymentStatuses', table:'payment_statuses', pk:'payment_status_id', id:'id', fields:{ payment_status_id:'id', name:'name', description:'description' } },
  { key:'paymentMethods', table:'paymemt_methods', pk:'payment_methods_id', id:'id', fields:{ payment_methods_id:'id', name:'name', description:'description' } },
  { key:'orderStatuses', table:'order_statuses', pk:'id', id:'id', fields:{ id:'id', name:'name', description:'description' } },
];
async function syncRelationalCollections(client, state) {
  // Parent/reference records are upserted first so FK-backed rows can follow.
  const priority = ['branding','marketPrices','opportunityStatuses','opportunitiesSources','followUpStatuses','followUpMethods','deliveryStatuses','paymentStatuses','paymentMethods','orderStatuses','farmRegistries','contactPeople','opportunities','orders','followUpOrders','invoices','deliveries','revenues','histories'];
  const syncOrder = [...relationalCollections].sort((a,b) => priority.indexOf(a.key) - priority.indexOf(b.key));
  for (const cfg of syncOrder) {
    if (!Object.hasOwn(state || {}, cfg.key)) continue;
    const source = cfg.object ? (state[cfg.key] ? [state[cfg.key]] : []) : (Array.isArray(state[cfg.key]) ? state[cfg.key] : []);
    for (const row of source) {
      if (!row || typeof row !== 'object') continue;
      const normalizedRow = cfg.key === 'histories' ? { ...row, table_name:row.table_name || row.entry_table, modified_field:row.modified_field || row.field_name, modifying_agent:row.modifying_agent || row.modifiers_name } : row;
      const entries = Object.entries(cfg.fields).filter(([column, sourceKey]) => normalizedRow[sourceKey] !== undefined);
      if (!entries.length) continue;
      const columns = entries.map(([column]) => column);
      const values = entries.map(([column, sourceKey]) => cfg.json?.includes(column) ? JSON.stringify(normalizedRow[sourceKey] ?? {}) : normalizedRow[sourceKey]);
      const placeholders = entries.map(([column], i) => `$${i+1}${cfg.json?.includes(column) ? '::jsonb' : ''}`);
      const updates = columns.filter(column => column !== cfg.pk).map(column => `${column}=EXCLUDED.${column}`);
      const sql = `INSERT INTO ${cfg.table} (${columns.join(',')}) VALUES (${placeholders.join(',')}) ON CONFLICT (${cfg.pk}) DO ${updates.length ? `UPDATE SET ${updates.join(',')}` : 'NOTHING'}`;
      await client.query(sql, values);
    }
  }
  // Remove rows deleted in the CRM, in reverse FK dependency order.
  // Histories are append-only: expense endpoints write audit rows directly, while
  // browser state snapshots can be stale. Never delete normalized audit rows just
  // because they were absent from a client's snapshot.
  for (const cfg of [...syncOrder].reverse()) {
    if (!Object.hasOwn(state || {}, cfg.key) || cfg.key === 'histories') continue;
    const source = cfg.object ? (state[cfg.key] ? [state[cfg.key]] : []) : (Array.isArray(state[cfg.key]) ? state[cfg.key] : []);
    const ids = source.map(row => Number(row?.[cfg.id || cfg.pk])).filter(Number.isSafeInteger);
    await client.query(`DELETE FROM ${cfg.table} WHERE NOT (${cfg.pk} = ANY($1::bigint[]))`, [ids]);
  }
  // Serial sequences must advance past IDs supplied by the browser state.
  for (const cfg of syncOrder) {
    if (!cfg.id || cfg.object) continue;
    const seq = await client.query('SELECT pg_get_serial_sequence($1,$2) AS seq', [cfg.table,cfg.pk]);
    if (seq.rows[0]?.seq) await client.query(`SELECT setval($1::regclass, GREATEST(COALESCE((SELECT MAX(${cfg.pk}) FROM ${cfg.table}),1),1), true)`, [seq.rows[0].seq]);
  }
}

async function writeAuditEvent(user, action, entity, changedKeys = [], recordCounts = {}) {
  await pool.query('INSERT INTO crm_audit_events(actor_agent_id,actor_name,action,entity,changed_keys,record_counts) VALUES($1,$2,$3,$4,$5::jsonb,$6::jsonb)', [user?.agent_id ?? null, user?.name || 'System', action, entity, JSON.stringify(changedKeys), JSON.stringify(recordCounts)]);
}
async function writeExpenseHistory(req, tableName, action, beforeRow, afterRow, fields) {
  const ip = getClientIpInfo(req);
  const actor = req.user?.name || req.user?.username || 'System';
  // Keep table/action labels aligned with the Histories page's filters.
  tableName = String(tableName || '').replace(/^expenses:/, '');
  const historyAction = action === 'CREATE' ? 'INSERT' : action;
  const keys = action === 'CREATE' ? fields : action === 'DELETE' ? Object.keys(beforeRow || {}).filter(k => k !== 'id') : fields;
  const recordId = afterRow?.id ?? beforeRow?.id ?? afterRow?.delivery_id ?? beforeRow?.delivery_id ?? afterRow?.attachment_id ?? beforeRow?.attachment_id ?? null;
  if (recordId !== null) {
    await pool.query(`INSERT INTO histories (table_name, modified_field, old_value, new_value, action_type, date_and_time, modifying_agent, ip_address, ipv4_address, ipv6_address) VALUES ($1,'record_id',$2,$3,$4,CURRENT_TIMESTAMP,$5,$6,$7,$8)`, [tableName, action === 'CREATE' ? null : String(recordId), action === 'DELETE' ? null : String(recordId), historyAction, actor, ip.ip, ip.ipv4_address, ip.ipv6_address]);
  }
  for (const field of keys) {
    const oldValue = action === 'CREATE' ? null : beforeRow?.[field];
    const newValue = action === 'DELETE' ? null : afterRow?.[field];
    if (action === 'UPDATE' && String(oldValue ?? '') === String(newValue ?? '')) continue;
    await pool.query(`INSERT INTO histories (table_name, modified_field, old_value, new_value, action_type, date_and_time, modifying_agent, ip_address, ipv4_address, ipv6_address) VALUES ($1,$2,$3,$4,$5,CURRENT_TIMESTAMP,$6,$7,$8,$9)`, [tableName, field, oldValue == null ? null : String(oldValue), newValue == null ? null : String(newValue), historyAction, actor, ip.ip, ip.ipv4_address, ip.ipv6_address]);
  }
  // Notify every connected browser that the shared state has changed. The
  // expense rows are written through dedicated endpoints, outside /api/state.
  await pool.query('UPDATE crm_state SET updated_at=CURRENT_TIMESTAMP WHERE id=1');
}
function normalizedRole(role) { return String(role || '').trim().toLowerCase(); }
function isSuperAdminUser(user) { return normalizedRole(user?.role) === 'super admin'; }
function isAdminUser(user) { return ['admin','super admin'].includes(normalizedRole(user?.role)); }
function isPrivilegedAgentRole(role) { return ['admin','manager'].includes(normalizedRole(role)); }
function isManagerUser(user) { return normalizedRole(user?.role) === 'manager'; }
function isAssignableRole(role,state) {
  if (isPrivilegedAgentRole(role) || normalizedRole(role)==='super admin') return false;
  const configured = configuredRoleEntry(role,state);
  return configured.found;
}
function configuredRoleEntry(role,state) {
  const permissions = state?.rolePermissions;
  if (!permissions || typeof permissions !== 'object' || Array.isArray(permissions)) return { found:false, value:undefined };
  const key = Object.keys(permissions).find(name => normalizedRole(name) === normalizedRole(role));
  return key === undefined ? { found:false, value:undefined } : { found:true, value:permissions[key] };
}
function allowedTabs(user,state) {
  if (isSuperAdminUser(user)) return Object.keys(tabToState);
  const configured = configuredRoleEntry(user?.role,state);
  if (configured.found) return Array.isArray(configured.value) ? configured.value.filter(value => typeof value === 'string') : [];
  const legacyKey = Object.keys(defaultPermissions).find(name => normalizedRole(name) === normalizedRole(user?.role));
  return legacyKey ? [...defaultPermissions[legacyKey]] : ['dashboard'];
}
const childStatusKeys = {
  opportunityStatuses:'status_tables:opportunityStatuses', opportunitiesSources:'status_tables:opportunitiesSources', followUpStatuses:'status_tables:followUpStatuses',
  followUpMethods:'status_tables:followUpMethods', deliveryStatuses:'status_tables:deliveryStatuses',
  paymentStatuses:'status_tables:paymentStatuses', paymentMethods:'status_tables:paymentMethods',
  orderStatuses:'status_tables:orderStatuses'
};
function canAccessKey(key,tabs,state,user,{write=false}={}) {
  if (isSuperAdminUser(user)) return true;
  if (key === 'rolePermissions') return isAdminUser(user);
  if (key === 'branding') return !write;
  if (key === 'overviewVisibility') return true;
  // Agent-account management is reserved for Admin and Manager, and still requires the Agents tab.
  if (key === 'agents' && write) return (isAdminUser(user) || isManagerUser(user)) && tabs.includes('agents');
  if (key in childStatusKeys) {
    const roleEntry = configuredRoleEntry(user?.role,state);
    const roleAccess = roleEntry.found && Array.isArray(roleEntry.value) ? roleEntry.value : tabs;
    const granular = roleAccess.some(value => value.startsWith('status_tables:'));
    return tabs.includes('status_tables') && (!granular || roleAccess.includes(childStatusKeys[key]));
  }
  const tab = Object.entries(tabToState).find(([,value]) => value === key)?.[0];
  // Fail closed: state keys without an explicit tab mapping are never exposed to non-admins.
  return Boolean(tab && tabs.includes(tab));
}
function requireTabPermission(tab) {
  return async (req,res,next) => {
    try {
      const state = await getState();
      const tabs = allowedTabs(req.user,state);
      if (!tabs.includes(tab)) return res.status(403).json({error:'You do not have permission to access this section.'});
      next();
    } catch (error) {
      console.error(`Permission check failed for ${tab}:`,error);
      res.status(500).json({error:'Unable to verify access permissions.'});
    }
  };
}

const expenseTables = {
  weekly_attendance: { table:'employees', fields:[] }, salaries: { table:'employees', fields:[] },
  employees: { table:'employees', fields:['name','address','birthdate','tin','work_location','role','is_active','hire_date','end_date','added_by_agent','hourly_rate'] },
  attendance: { table:'attendance', fields:['employee_id','time_in','time_out','notes','added_by_agent'] },
  disbursements_list: { table:'disbursements_list', fields:['name','description'] },
  disbursements: { table:'disbursements', fields:['name','cost','date','receipt','company','notes','status','is_credit_card','added_by_agent'] },
  purchases: { table:'purchases', fields:['name','cost','date','receipt','company','status','is_credit_card','notes','added_by_agent'] },
  purchases_list: { table:'purchases_list', fields:['name','description'] },
  extra_expenses: { table:'extra_expenses', fields:['name','cost','date','receipt','company','status','is_credit_card','description','added_by_agent'] },
  deposit_transactions: { table:'deposit_transactions', fields:['date','payment_method','transaction_id','amount','status'] },
  payment_method_list: { table:'payment_method_list', fields:['name','description'] },
  expense_report_item_list: { table:'expense_report_item_list', fields:['name','description'] },
};
async function requireExpensePermission(req,res,next) {
  try {
    if (isSuperAdminUser(req.user)) return next();
    const state = await getState();
    const tabs = allowedTabs(req.user, state);
    const lookupReadForExpense = req.params.kind === 'expense_report_item_list' && req.method === 'GET' && tabs.includes('extra_expenses');
    if (!tabs.includes(req.params.kind) && !lookupReadForExpense) return res.status(403).json({error:'You do not have permission to access this expenses table.'});
    next();
  } catch (e) { res.status(500).json({error:'Unable to verify expenses permissions'}); }
}
// Payment notification device API. Device credentials are provisioned by an Admin and
// stored only as SHA-256 hashes. The bridge API is intended to be reachable only
// over the private NetBird network; do not publish it through a public tunnel.
function hasPaymentBridgePermission(user, state) {
  return isSuperAdminUser(user) || isAdminUser(user) || allowedTabs(user, state).includes('payment_bridge');
}
async function paymentBridgeDeviceAuth(req,res,next) {
  try {
    const id=String(req.header('x-payment-device-id')||req.header('x-mesina-device-id')||'');
    const token=String(req.header('x-payment-device-password')||req.header('x-mesina-device-password')||req.header('x-mesina-device-token')||'');
    if (!/^\d+$/.test(id) || token.length < 32 || token.length > 256) return res.status(401).json({error:'Device authentication required'});
    const hash=crypto.createHash('sha256').update(token).digest('hex');
    const result=await pool.query("SELECT id,device_name FROM payment_bridge_devices WHERE id=$1 AND status='Active' AND token_hash=$2",[Number(id),hash]);
    if (!result.rowCount) return res.status(401).json({error:'Device is not authorized'});
    req.bridgeDevice=result.rows[0];
    await pool.query('UPDATE payment_bridge_devices SET last_seen_at=now() WHERE id=$1',[req.bridgeDevice.id]);
    next();
  } catch { res.status(401).json({error:'Device authentication failed'}); }
}
app.post('/api/payment-bridge/devices', auth, async (req,res)=>{
  if (!isAdminUser(req.user)) return res.status(403).json({error:'Only Admin can register payment bridge devices.'});
  const deviceName=String(req.body?.device_name||'').trim().slice(0,120);
  if (!deviceName) return res.status(400).json({error:'Device name is required.'});
  try {
    const suppliedPassword=String(req.body?.device_password||'');
    if (suppliedPassword && (suppliedPassword.length < 32 || suppliedPassword.length > 256)) return res.status(400).json({error:'Device password must contain 32 to 256 characters. Generate one with: openssl rand -base64 32'});
    const token=suppliedPassword || crypto.randomBytes(32).toString('base64url');
    const hash=crypto.createHash('sha256').update(token).digest('hex');
    const r=await pool.query('INSERT INTO payment_bridge_devices(device_name,token_hash,created_by) VALUES($1,$2,$3) RETURNING id,device_name,status,created_at',[deviceName,hash,req.user.name]);
    await writeAuditEvent(req.user,'CREATE','payment_bridge_devices',['device_name']);
    res.status(201).json({device:r.rows[0],device_password:token,warning:'Copy this device password now. It is stored only as a hash and cannot be retrieved again.'});
  } catch(e) { res.status(500).json({error:'Unable to register device.'}); }
});
app.get('/api/payment-bridge/devices', auth, async (req,res)=>{
  if (!isAdminUser(req.user)) return res.status(403).json({error:'Admin access required.'});
  const r=await pool.query('SELECT id,device_name,status,created_by,created_at,last_seen_at,revoked_at FROM payment_bridge_devices ORDER BY id DESC');
  res.json({rows:r.rows});
});
app.post('/api/payment-bridge/devices/:id/revoke', auth, async (req,res)=>{
  if (!isAdminUser(req.user)) return res.status(403).json({error:'Admin access required.'});
  const r=await pool.query("UPDATE payment_bridge_devices SET status='Revoked',revoked_at=now() WHERE id=$1 AND status='Active' RETURNING id",[Number(req.params.id)]);
  if (!r.rowCount) return res.status(404).json({error:'Active device not found.'});
  await writeAuditEvent(req.user,'REVOKE','payment_bridge_devices',['status']);
  res.json({success:true});
});
app.post('/api/payment-bridge/notifications', paymentBridgeDeviceAuth, async (req,res)=>{
  const b=req.body||{};
  const provider=String(b.provider||'');
  const message=typeof b.payment_message==='string' ? b.payment_message.normalize('NFKC').trim() : '';
  // Strict allowlist: only the payment-note field is checked, never the full notification.
  if (!['GCash','Maya'].includes(provider)) return res.status(400).json({error:'Unsupported provider.'});
  if (!isPaymentNoteMessage(message)) return res.status(422).json({error:'Payment message does not match the required mfp prefix.'});
  const amount=Number(b.amount);
  if (!Number.isFinite(amount) || amount<=0 || amount>100000000) return res.status(400).json({error:'A valid positive payment amount is required.'});
  const transactionId=String(b.provider_transaction_id||'').trim().slice(0,255)||null;
  const senderName=String(b.sender_name||'').trim().slice(0,255)||null;
  const senderMobile=String(b.sender_mobile_masked||'').trim().slice(0,40)||null;
  const txAt=b.transaction_at ? new Date(b.transaction_at) : null;
  if (txAt && Number.isNaN(txAt.getTime())) return res.status(400).json({error:'Invalid transaction timestamp.'});
  const hash=crypto.createHash('sha256').update([provider,transactionId||'',amount.toFixed(2),message.toLowerCase(),txAt?.toISOString()||''].join('|')).digest('hex');
  try {
    const r=await pool.query(`INSERT INTO wallet_incoming_notifications(device_id,provider,provider_transaction_id,notification_hash,sender_name,sender_mobile_masked,amount,payment_message,transaction_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING RETURNING id,verification_status,captured_at`,
      [req.bridgeDevice.id,provider,transactionId,hash,senderName,senderMobile,amount,message,txAt]);
    if (!r.rowCount) return res.status(200).json({accepted:true,duplicate:true});
    await pool.query("INSERT INTO payment_bridge_audit(notification_id,action,details) VALUES($1,'RECEIVED',$2::jsonb)",[r.rows[0].id,JSON.stringify({provider,device_id:req.bridgeDevice.id})]);
    res.status(201).json({accepted:true,duplicate:false,notification:r.rows[0]});
  } catch(e) { res.status(500).json({error:'Unable to save payment notification.'}); }
});
app.get('/api/payment-bridge/notifications', auth, async (req,res)=>{
  const state=await getState(); if (!hasPaymentBridgePermission(req.user,state)) return res.status(403).json({error:'Payment bridge access is not assigned to your role.'});
  const status=String(req.query.status||'');
  const valid=['Pending Verification','Confirmed','Rejected'];
  const r=await pool.query(`SELECT n.id,n.provider,n.provider_transaction_id,n.sender_name,n.sender_mobile_masked,n.amount,n.currency,n.payment_message,n.transaction_at,n.captured_at,n.verification_status,n.linked_deposit_id,n.verified_at,n.verification_note,d.device_name
    FROM wallet_incoming_notifications n JOIN payment_bridge_devices d ON d.id=n.device_id
    WHERE ($1='' OR n.verification_status=$1) ORDER BY n.captured_at DESC LIMIT 500`,[valid.includes(status)?status:'']);
  res.json({rows:r.rows});
});
app.post('/api/payment-bridge/notifications/:id/confirm', auth, async (req,res)=>{
  const state=await getState(); if (!hasPaymentBridgePermission(req.user,state)) return res.status(403).json({error:'Payment confirmation permission is required.'});
  const id=Number(req.params.id); if (!Number.isSafeInteger(id)||id<=0) return res.status(400).json({error:'Invalid notification ID.'});
  const client=await pool.connect();
  try {
    await client.query('BEGIN');
    const found=await client.query("SELECT * FROM wallet_incoming_notifications WHERE id=$1 FOR UPDATE",[id]);
    if (!found.rowCount) { await client.query('ROLLBACK'); return res.status(404).json({error:'Notification not found.'}); }
    const n=found.rows[0];
    if (n.verification_status!=='Pending Verification') { await client.query('ROLLBACK'); return res.status(409).json({error:'This notification has already been reviewed.'}); }
    const method=n.provider;
    await client.query('INSERT INTO payment_method_list(name,description) VALUES($1,$2) ON CONFLICT(name) DO NOTHING',[method,`Incoming ${method} wallet payment`]);
    const deposit=await client.query("INSERT INTO deposit_transactions(date,payment_method,transaction_id,amount,status) VALUES(COALESCE($1::timestamptz::date,CURRENT_DATE),$2,$3,$4,'completed') RETURNING id",[n.transaction_at,method,n.provider_transaction_id||`BRIDGE-${n.id}`,n.amount]);
    await client.query("UPDATE wallet_incoming_notifications SET verification_status='Confirmed',linked_deposit_id=$1,verified_by=$2,verified_at=now(),verification_note=$3 WHERE id=$4",[deposit.rows[0].id,req.user.agent_id,String(req.body?.note||'').slice(0,1000)||null,id]);
    await client.query("INSERT INTO payment_bridge_audit(notification_id,actor_agent_id,action,details) VALUES($1,$2,'CONFIRMED',$3::jsonb)",[id,req.user.agent_id,JSON.stringify({deposit_id:deposit.rows[0].id})]);
    await client.query('COMMIT');
    await writeAuditEvent(req.user,'CONFIRM','payment_bridge_notification',['verification_status','linked_deposit_id']);
    res.json({success:true,deposit_id:deposit.rows[0].id});
  } catch(e) { await client.query('ROLLBACK'); res.status(500).json({error:'Unable to confirm payment.'}); }
  finally { client.release(); }
});
app.post('/api/payment-bridge/notifications/:id/reject', auth, async (req,res)=>{
  const state=await getState(); if (!hasPaymentBridgePermission(req.user,state)) return res.status(403).json({error:'Payment bridge access is not assigned to your role.'});
  const r=await pool.query("UPDATE wallet_incoming_notifications SET verification_status='Rejected',verified_by=$1,verified_at=now(),verification_note=$2 WHERE id=$3 AND verification_status='Pending Verification' RETURNING id",[req.user.agent_id,String(req.body?.note||'').slice(0,1000)||null,Number(req.params.id)]);
  if (!r.rowCount) return res.status(409).json({error:'Pending notification not found or already reviewed.'});
  await pool.query("INSERT INTO payment_bridge_audit(notification_id,actor_agent_id,action,details) VALUES($1,$2,'REJECTED',$3::jsonb)",[r.rows[0].id,req.user.agent_id,JSON.stringify({note:String(req.body?.note||'').slice(0,1000)})]);
  res.json({success:true});
});

app.get('/api/expenses/petty-cash', auth, async (req,res) => {
  try {
    if (!isSuperAdminUser(req.user)) {
      const state = await getState();
      const tabs = allowedTabs(req.user, state);
      const canViewCash = tabs.some(tab => ['petty_cash','expenses_overview','deposit_transactions','disbursements','purchases','extra_expenses'].includes(tab));
      if (!canViewCash) return res.status(403).json({error:'You do not have permission to view petty cash.'});
    }
    const [deposits,disbursements,purchases,extra] = await Promise.all([
      pool.query(`SELECT COALESCE(SUM(amount),0) AS total FROM deposit_transactions WHERE lower(status) = 'completed'`),
      pool.query(`SELECT COALESCE(SUM(cost),0) AS total FROM disbursements WHERE lower(coalesce(is_credit_card,'no')) <> 'yes' AND lower(coalesce(status,'pending')) = 'paid'`),
      pool.query(`SELECT COALESCE(SUM(cost),0) AS total FROM purchases WHERE lower(coalesce(is_credit_card,'no')) <> 'yes' AND lower(coalesce(status,'pending')) = 'paid'`),
      pool.query(`SELECT COALESCE(SUM(cost),0) AS total FROM extra_expenses WHERE lower(coalesce(is_credit_card,'no')) <> 'yes' AND lower(coalesce(status,'pending')) = 'paid'`)
    ]);
    const deposited = Number(deposits.rows[0].total || 0);
    const disbursed = Number(disbursements.rows[0].total || 0);
    const purchased = Number(purchases.rows[0].total || 0);
    const extraExpenses = Number(extra.rows[0].total || 0);
    res.json({deposits:deposited,disbursements:disbursed,purchases:purchased,extraExpenses,
      expenses:disbursed+purchased+extraExpenses,pettyCash:deposited-disbursed-purchased-extraExpenses});
  } catch (e) { res.status(500).json({error:e.message || 'Unable to calculate petty cash'}); }
});
app.get('/api/expenses/:kind', auth, requireExpensePermission, async (req,res) => {
  const cfg=expenseTables[req.params.kind]; if(!cfg) return res.status(404).json({error:'Unknown expenses table'});
  try {
    const datePattern = /^\d{4}-\d{2}-\d{2}$/;
    const requestedStart = String(req.query.startDate || '');
    const requestedEnd = String(req.query.endDate || '');
    if ((requestedStart && !datePattern.test(requestedStart)) || (requestedEnd && !datePattern.test(requestedEnd))) return res.status(400).json({error:'Dates must use YYYY-MM-DD format'});
    if (requestedStart && requestedEnd && requestedStart > requestedEnd) return res.status(400).json({error:'Start date must be on or before end date'});
    if(req.params.kind==='attendance') {
      const r=await pool.query(`SELECT a.id,a.employee_id,e.name AS employee_name,a.time_in,a.time_out,a.notes,a.added_by_agent,
        CASE WHEN a.time_out IS NULL THEN 0 ELSE ROUND((EXTRACT(EPOCH FROM (a.time_out-a.time_in))/3600)::numeric,2) END AS work_hours
        FROM attendance a JOIN employees e ON e.id=a.employee_id ORDER BY a.time_in DESC`);
      return res.json({rows:r.rows});
    }
    if(req.params.kind==='employees') {
      const r=await pool.query('SELECT * FROM employees ORDER BY id DESC'); return res.json({rows:r.rows});
    }
    if(req.params.kind==='weekly_attendance' || req.params.kind==='salaries') {
      const start = requestedStart || null, end = requestedEnd || null;
      const range = `a.time_in >= COALESCE($1::date, date_trunc('week',CURRENT_DATE)::date)
        AND a.time_in < COALESCE($2::date + interval '1 day', date_trunc('week',CURRENT_DATE)::date + interval '1 week')`;
      const select = req.params.kind==='salaries'
        ? `SELECT e.id AS employee_id,e.name,e.hourly_rate AS rate,
            COALESCE(ROUND(SUM(EXTRACT(EPOCH FROM (a.time_out-a.time_in))/3600)::numeric,2),0) AS total_hours,
            COALESCE(ROUND(e.hourly_rate*SUM(EXTRACT(EPOCH FROM (a.time_out-a.time_in))/3600)::numeric,2),0) AS salary`
        : `SELECT e.id AS employee_id,e.name AS employee_name,
            COALESCE(ROUND(SUM(EXTRACT(EPOCH FROM (a.time_out-a.time_in))/3600)::numeric,2),0) AS total_work_hours`;
      const r=await pool.query(`${select}
        FROM employees e LEFT JOIN attendance a ON a.employee_id=e.id AND a.time_out IS NOT NULL AND ${range}
        GROUP BY e.id,e.name${req.params.kind==='salaries'?',e.hourly_rate':''} ORDER BY e.name`,[start,end]);
      return res.json({rows:r.rows,startDate:start,endDate:end});
    }
    const r=await pool.query(`SELECT * FROM ${cfg.table} ORDER BY id DESC`); res.json({rows:r.rows});
  } catch(e) { res.status(500).json({error:e.message}); }
});
app.post('/api/expenses/:kind', auth, requireExpensePermission, async(req,res)=>{
  const cfg=expenseTables[req.params.kind]; if(!cfg) return res.status(404).json({error:'Unknown expenses table'});
  if(['weekly_attendance','salaries'].includes(req.params.kind)) return res.status(405).json({error:'This report is calculated automatically.'});
  const body={...(req.body||{})}; if(req.params.kind==='purchases' && (body.name == null || !String(body.name).trim()) && body.purchase_item != null) body.name=body.purchase_item; if(req.params.kind==='purchases' && !String(body.name??'').trim()) return res.status(400).json({error:'Please select a Purchase item before saving.'}); const fields=cfg.fields.filter(k=>Object.hasOwn(body,k));
  if(!fields.length) return res.status(400).json({error:'No valid fields supplied'});
  try {
    const values=fields.map(k=>body[k]=== '' ? null : body[k]);
    const sql=`INSERT INTO ${cfg.table} (${fields.join(',')}) VALUES (${fields.map((_,i)=>'$'+(i+1)).join(',')}) RETURNING *`;
    const r=await pool.query(sql,values); await writeAuditEvent(req.user,'CREATE',`expenses:${req.params.kind}`,fields); await writeExpenseHistory(req,`expenses:${req.params.kind}`,'CREATE',null,r.rows[0],fields); res.status(201).json({row:r.rows[0]});
  } catch(e) { res.status(400).json({error:e.message}); }
});
app.put('/api/expenses/:kind/:id', auth, requireExpensePermission, async(req,res)=>{
  if (req.params.kind === 'deposit_transactions' && !isAdminUser(req.user)) return res.status(403).json({error:'Only Admin can edit deposit transactions.'});
  const cfg=expenseTables[req.params.kind]; if(!cfg) return res.status(404).json({error:'Unknown expenses table'});
  if(['weekly_attendance','salaries'].includes(req.params.kind)) return res.status(405).json({error:'This report is calculated automatically.'});
  const fields=cfg.fields.filter(k=>Object.hasOwn(req.body||{},k)); if(!fields.length) return res.status(400).json({error:'No valid fields supplied'});
  try { const before=await pool.query(`SELECT * FROM ${cfg.table} WHERE id=$1`,[Number(req.params.id)]); if(!before.rowCount) return res.status(404).json({error:'Record not found'}); const vals=fields.map(k=>req.body[k]===''?null:req.body[k]); vals.push(Number(req.params.id));
    const r=await pool.query(`UPDATE ${cfg.table} SET ${fields.map((k,i)=>k+'=$'+(i+1)).join(',')} WHERE id=$${vals.length} RETURNING *`,vals);
    await writeAuditEvent(req.user,'UPDATE',`expenses:${req.params.kind}`,fields); await writeExpenseHistory(req,`expenses:${req.params.kind}`,'UPDATE',before.rows[0],r.rows[0],fields); res.json({row:r.rows[0]});
  } catch(e) { res.status(400).json({error:e.message}); }
});
app.delete('/api/expenses/:kind/:id', auth, requireExpensePermission, async(req,res)=>{
  if (req.params.kind === 'deposit_transactions') return res.status(405).json({error:'Deposit transactions cannot be deleted.'});
  const cfg=expenseTables[req.params.kind]; if(!cfg) return res.status(404).json({error:'Unknown expenses table'});
  if(['weekly_attendance','salaries'].includes(req.params.kind)) return res.status(405).json({error:'This report is calculated automatically.'});
  try { const before=await pool.query(`SELECT * FROM ${cfg.table} WHERE id=$1`,[Number(req.params.id)]); if(!before.rowCount) return res.status(404).json({error:'Record not found'}); const r=await pool.query(`DELETE FROM ${cfg.table} WHERE id=$1`,[Number(req.params.id)]); await writeAuditEvent(req.user,'DELETE',`expenses:${req.params.kind}`,['id']); await writeExpenseHistory(req,`expenses:${req.params.kind}`,'DELETE',before.rows[0],null,Object.keys(before.rows[0])); res.json({success:true}); }
  catch(e) { res.status(400).json({error:e.message}); }
});
const uploadEntityConfig = {
 deliveries:{table:'deliveries',pk:'delivery_id',tab:'deliveries'},
 disbursements:{table:'disbursements',pk:'id',tab:'disbursements'},
 purchases:{table:'purchases',pk:'id',tab:'purchases'},
 extra_expenses:{table:'extra_expenses',pk:'id',tab:'extra_expenses'},
 deposit_transactions:{table:'deposit_transactions',pk:'id',tab:'deposit_transactions'}
};
async function checkUploadParent(type,id){
 const cfg=uploadEntityConfig[type]; if(!cfg) return false;
 const result=await pool.query(`SELECT 1 FROM ${cfg.table} WHERE ${cfg.pk}=$1`,[Number(id)]); return Boolean(result.rowCount);
}
app.get('/api/uploads',auth,async(req,res)=>{
 const type=String(req.query.entity_type||''), id=String(req.query.entity_id||''), cfg=uploadEntityConfig[type];
 if(!cfg||!/^\d+$/.test(id)) return res.status(400).json({error:'Valid entity_type and entity_id are required'});
 try { const state=await getState(); if(!isAdminUser(req.user)&&!allowedTabs(req.user,state).includes(cfg.tab)) return res.status(403).json({error:'You do not have permission to view these attachments'});
 const r=await pool.query('SELECT id,file_name,mime_type,file_size,uploaded_by,created_at FROM uploads WHERE entity_type=$1 AND entity_id=$2 ORDER BY created_at DESC',[type,Number(id)]);res.json({rows:r.rows}); }catch(e){res.status(500).json({error:'Unable to list attachments'});}
});
app.post('/api/uploads',auth,async(req,res)=>{
 const {entity_type:type,entity_id:id,file_name,mime_type,file_data}=req.body||{}; const cfg=uploadEntityConfig[type];
 if(!cfg||!/^\d+$/.test(String(id||''))||!file_name||typeof file_data!=='string') return res.status(400).json({error:'Attachment details are incomplete'});
 try { const state=await getState(); if(!isAdminUser(req.user)&&!allowedTabs(req.user,state).includes(cfg.tab)) return res.status(403).json({error:'You do not have permission to upload attachments'});
 if(!await checkUploadParent(type,id)) return res.status(404).json({error:'Parent record not found'});
 const bytes=Buffer.from(file_data,'base64'); if(!bytes.length||bytes.length>15*1024*1024) return res.status(413).json({error:'Files must be between 1 byte and 15 MB'});
 const r=await pool.query('INSERT INTO uploads(entity_type,entity_id,file_name,mime_type,file_size,file_data,uploaded_by) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id,file_name,mime_type,file_size,uploaded_by,created_at',[type,Number(id),String(file_name).slice(0,512),String(mime_type||'application/octet-stream').slice(0,255),bytes.length,bytes,req.user.name]);
 await writeAuditEvent(req.user,'UPLOAD',`uploads:${type}`,['file_name','entity_id']); await writeExpenseHistory(req,`expenses:${type}`,'CREATE',null,{attachment_id:r.rows[0].id,file_name:r.rows[0].file_name,entity_id:Number(id)},['attachment_id','file_name','entity_id']); res.status(201).json({row:r.rows[0]}); }catch(e){res.status(500).json({error:'Unable to save attachment'});}
});
app.delete('/api/uploads/:id',auth,async(req,res)=>{
 try {
  const result=await pool.query('SELECT id,entity_type,entity_id,file_name FROM uploads WHERE id=$1',[Number(req.params.id)]); const row=result.rows[0];
  if(!row)return res.status(404).json({error:'Attachment not found'});
  const state=await getState();
  if(!isAdminUser(req.user)&&!(allowedTabs(req.user,state)||[]).includes('attachments:edit'))return res.status(403).json({error:'You do not have permission to edit or remove existing attachments'});
  await pool.query('DELETE FROM uploads WHERE id=$1',[row.id]);
  await writeAuditEvent(req.user,'DELETE',`uploads:${row.entity_type}`,['file_name','entity_id']);
  await writeExpenseHistory(req,`expenses:${row.entity_type}`,'DELETE',{attachment_id:row.id,file_name:row.file_name,entity_id:row.entity_id},null,['attachment_id','file_name','entity_id']);
  res.json({ok:true});
 }catch(e){res.status(500).json({error:'Unable to delete attachment'});}
});
app.get('/api/uploads/:id/download',auth,async(req,res)=>{
 try { const r=await pool.query('SELECT * FROM uploads WHERE id=$1',[Number(req.params.id)]);const row=r.rows[0];if(!row)return res.status(404).json({error:'Attachment not found'});const cfg=uploadEntityConfig[row.entity_type];const state=await getState();if(!isAdminUser(req.user)&&(!cfg||!allowedTabs(req.user,state).includes(cfg.tab)))return res.status(403).json({error:'You do not have permission to access this attachment'});
 res.setHeader('Content-Type',row.mime_type);res.setHeader('Content-Disposition',`attachment; filename*=UTF-8''${encodeURIComponent(row.file_name)}`);res.setHeader('Content-Length',row.file_size);res.send(row.file_data); }catch(e){res.status(500).json({error:'Unable to download attachment'});}
});
// Automation and workflow management. All rule administration is Admin-only;
// notifications are scoped to the authenticated user (or broadcast Admin notices).
function requireAutomationAdmin(req,res,next){ if(!isAdminUser(req.user)) return res.status(403).json({error:'Only Admin can administer automation rules.'}); next(); }
app.get('/api/automation/rules',auth,requireAutomationAdmin,async(_req,res)=>{try{const r=await pool.query('SELECT * FROM automation_rules ORDER BY id');res.json({rows:r.rows});}catch(e){res.status(500).json({error:e.message});}});
app.post('/api/automation/rules',auth,requireAutomationAdmin,async(req,res)=>{const {name,trigger_type,days_offset=0,target_role=null,enabled=true,config={}}=req.body||{};if(!String(name||'').trim()||!['opportunity_followup','invoice_overdue','delivery_upcoming','task_assignment','task_escalation','approval_required'].includes(trigger_type))return res.status(400).json({error:'A rule name and valid trigger are required.'});try{const r=await pool.query('INSERT INTO automation_rules(name,trigger_type,days_offset,target_role,enabled,config,created_by) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *',[String(name).trim(),trigger_type,Number(days_offset)||0,target_role,Boolean(enabled),config,req.user.name]);res.status(201).json({row:r.rows[0]});}catch(e){res.status(400).json({error:e.message});}});
app.put('/api/automation/rules/:id',auth,requireAutomationAdmin,async(req,res)=>{const {name,trigger_type,days_offset=0,target_role=null,enabled=true,config={}}=req.body||{};try{const r=await pool.query('UPDATE automation_rules SET name=$1,trigger_type=$2,days_offset=$3,target_role=$4,enabled=$5,config=$6,updated_at=now() WHERE id=$7 RETURNING *',[name,trigger_type,Number(days_offset)||0,target_role,Boolean(enabled),config,Number(req.params.id)]);if(!r.rowCount)return res.status(404).json({error:'Rule not found'});res.json({row:r.rows[0]});}catch(e){res.status(400).json({error:e.message});}});
app.delete('/api/automation/rules/:id',auth,requireAutomationAdmin,async(req,res)=>{try{await pool.query('DELETE FROM automation_rules WHERE id=$1',[Number(req.params.id)]);res.json({success:true});}catch(e){res.status(400).json({error:e.message});}});
app.get('/api/automation/notifications',auth,async(req,res)=>{try{const r=await pool.query('SELECT * FROM automation_notifications WHERE recipient_agent_id=$1 OR recipient_agent_id IS NULL ORDER BY created_at DESC LIMIT 200',[req.user.agent_id]);res.json({rows:r.rows});}catch(e){res.status(500).json({error:e.message});}});
app.put('/api/automation/notifications/:id/read',auth,async(req,res)=>{try{await pool.query('UPDATE automation_notifications SET read_at=now() WHERE id=$1 AND (recipient_agent_id=$2 OR recipient_agent_id IS NULL)',[Number(req.params.id),req.user.agent_id]);res.json({success:true});}catch(e){res.status(400).json({error:e.message});}});
app.get('/api/automation/runs',auth,requireAutomationAdmin,async(_req,res)=>{try{const r=await pool.query('SELECT * FROM automation_runs ORDER BY executed_at DESC LIMIT 200');res.json({rows:r.rows});}catch(e){res.status(500).json({error:e.message});}});
app.get('/api/automation/approvals',auth,async(req,res)=>{try{const r=await pool.query("SELECT a.*,u.name AS requester_name FROM approval_requests a LEFT JOIN agents u ON u.agent_id=a.requested_by WHERE $1 OR a.requested_by=$2 OR lower($3)='admin' ORDER BY a.created_at DESC LIMIT 200",[isAdminUser(req.user),req.user.agent_id,req.user.role]);res.json({rows:r.rows});}catch(e){res.status(500).json({error:e.message});}});
app.post('/api/automation/approvals',auth,async(req,res)=>{const {title,details='',assigned_role='Admin'}=req.body||{};if(!String(title||'').trim())return res.status(400).json({error:'Approval title is required.'});try{const r=await pool.query('INSERT INTO approval_requests(title,details,requested_by,assigned_role) VALUES($1,$2,$3,$4) RETURNING *',[title,details,req.user.agent_id,assigned_role]);res.status(201).json({row:r.rows[0]});}catch(e){res.status(400).json({error:e.message});}});
app.put('/api/automation/approvals/:id',auth,async(req,res)=>{if(!isAdminUser(req.user)&&!isManagerUser(req.user))return res.status(403).json({error:'Manager or Admin approval is required.'});const {status,decision_note=''}=req.body||{};if(!['Approved','Rejected'].includes(status))return res.status(400).json({error:'Invalid decision.'});try{const r=await pool.query('UPDATE approval_requests SET status=$1,decision_by=$2,decision_note=$3,decided_at=now() WHERE id=$4 AND status=\'Pending\' RETURNING *',[status,req.user.agent_id,decision_note,Number(req.params.id)]);if(!r.rowCount)return res.status(404).json({error:'Pending approval not found.'});res.json({row:r.rows[0]});}catch(e){res.status(400).json({error:e.message});}});
async function runAutomations(){
 const rules=(await pool.query('SELECT * FROM automation_rules WHERE enabled=true')).rows;
 for(const rule of rules){try{let matches=[];const offset=Number(rule.days_offset)||0;
  if(rule.trigger_type==='opportunity_followup') matches=(await pool.query("SELECT opportunity_id AS id,contact_person AS label,date_created FROM opportunities WHERE status IN ('Pending/Undecided','Negotiating') AND date_created::date <= CURRENT_DATE-$1::int",[offset])).rows;
  if(rule.trigger_type==='invoice_overdue') matches=(await pool.query("SELECT invoice_id AS id,farm_name AS label,date_created FROM invoices WHERE lower(COALESCE(payment_status,'')) NOT IN ('paid','paid in full','completed') AND date_created::date < CURRENT_DATE-$1::int",[offset])).rows;
  if(rule.trigger_type==='delivery_upcoming') matches=(await pool.query("SELECT delivery_id AS id,farm_name AS label,delivery_date AS date_created FROM deliveries WHERE status IN ('Pending','Out for Delivery') AND delivery_date::date BETWEEN CURRENT_DATE AND CURRENT_DATE+$1::int",[Math.max(1,offset)])).rows;
  let created=0;for(const m of matches){const key=`${rule.id}:${rule.trigger_type}:${m.id}:${String(m.date_created||'').slice(0,10)}`;const msg=`${m.label||'CRM record'} — ${rule.name}. Please review record #${m.id}.`;const r=await pool.query('INSERT INTO automation_notifications(recipient_agent_id,title,message,category,entity_type,entity_id,dedupe_key) VALUES(NULL,$1,$2,$3,$4,$5,$6) ON CONFLICT(dedupe_key) DO NOTHING',[rule.name,msg,rule.trigger_type,rule.trigger_type==='invoice_overdue'?'invoice':rule.trigger_type==='delivery_upcoming'?'delivery':'opportunity',m.id,key]);if(r.rowCount)created++;}
  await pool.query("INSERT INTO automation_runs(rule_id,rule_name,status,message) VALUES($1,$2,'success',$3)",[rule.id,rule.name,`Checked ${matches.length} matching record(s); created ${created} notification(s).`]);
 }catch(e){await pool.query("INSERT INTO automation_runs(rule_id,rule_name,status,message) VALUES($1,$2,'error',$3)",[rule.id,rule.name,String(e.message||e)]).catch(()=>{});}}
}
// Discount authorization: PIN is independent of Zitadel/CRM SSO password.
app.post('/api/discount-auth/pin', auth, async (req,res) => {
  const pin=String(req.body?.pin||'');
  if (!/^.{8,128}$/.test(pin)) return res.status(400).json({error:'Discount Authorization password must be between 8 and 128 characters.'});
  try {
    const state=await getState();
    const permissions=state?.rolePermissions?.[req.user.role]||[];
    if (req.user.role!=='Super Admin' && !permissions.includes('discount:generate')) return res.status(403).json({error:'Your role is not permitted to manage Discount Authorization passwords.'});
    const hash=await bcrypt.hash(pin,12);
    await pool.query('UPDATE agents SET discount_pin_hash=$1 WHERE agent_id=$2',[hash,req.user.agent_id]);
    await pool.query(`INSERT INTO histories(table_name,modified_field,old_value,new_value,action_type,date_and_time,modifying_agent) VALUES('agents','discount_authorization_password','[REDACTED]','[UPDATED]','UPDATE',CURRENT_TIMESTAMP,$1)`,[req.user.name||req.user.username||'User']);
    res.json({success:true});
  } catch(e){console.error('Discount authorization password update failed',e);res.status(500).json({error:'Could not save discount authorization password.'});}
});
app.post('/api/discount-codes/generate', auth, async (req,res) => {
  const employeeId=String(req.body?.employee_id||'').trim(); const pin=String(req.body?.pin||'');
  const type=String(req.body?.discount_type||''); const value=Number(req.body?.discount_value);
  if (!employeeId || !pin || !['percent','fixed'].includes(type) || !Number.isFinite(value) || value<=0 || (type==='percent'&&value>100)) return res.status(400).json({error:'Enter valid employee credentials and discount details.'});
  try {
    const agentResult=await pool.query('SELECT agent_id,name,role,discount_pin_hash FROM agents WHERE agent_id::text=$1 AND status=$2 LIMIT 1',[employeeId,'Active']);
    const agent=agentResult.rows[0];
    if (!agent || Number(agent.agent_id)!==Number(req.user.agent_id) || !agent.discount_pin_hash || !(await bcrypt.compare(pin,agent.discount_pin_hash))) return res.status(401).json({error:'Employee ID or Discount Authorization password is incorrect.'});
    const state=await getState(); const permissions=state?.rolePermissions?.[agent.role]||[];
    if (!permissions.includes('discount:generate') && !['Super Admin'].includes(agent.role)) return res.status(403).json({error:'Your role is not permitted to generate discount codes.'});
    const code='MF-'+crypto.randomBytes(6).toString('hex').toUpperCase();
    const r=await pool.query(`INSERT INTO discount_codes(code,generated_by,discount_type,discount_value,expires_at) VALUES($1,$2,$3,$4,now()+interval '10 minutes') RETURNING id,code,discount_type,discount_value,created_at,expires_at`,[code,agent.agent_id,type,value]);
    res.status(201).json({discount:r.rows[0],generated_by:agent.name});
  } catch(e){console.error('Discount code generation failed',e);res.status(500).json({error:'Could not generate discount code.'});}
});
app.post('/api/discount-codes/redeem', auth, async (req,res) => {
  const code=String(req.body?.code||'').trim().toUpperCase(); if(!code)return res.status(400).json({error:'Enter a discount code.'});
  const client=await pool.connect();
  try {
    await client.query('BEGIN');
    const r=await client.query(`UPDATE discount_codes SET status='Applied',redeemed_at=now(),redeemed_by=$2 WHERE code=$1 AND status='Generated' AND expires_at>now() RETURNING id,discount_type,discount_value,generated_by,created_at,expires_at`,[code,req.user.agent_id]);
    if(!r.rowCount){await client.query(`UPDATE discount_codes SET status='Expired' WHERE code=$1 AND status='Generated' AND expires_at<=now()`,[code]);await client.query('COMMIT');return res.status(400).json({error:'Code is invalid, expired, revoked, or already used.'});}
    await client.query('COMMIT');res.json({discount:r.rows[0]});
  } catch(e){await client.query('ROLLBACK');res.status(500).json({error:'Could not redeem discount code.'});} finally{client.release();}
});
app.post('/api/discount-codes/:id/link-order', auth, async(req,res)=>{try{const r=await pool.query("UPDATE discount_codes SET order_id=$1 WHERE id=$2 AND redeemed_by=$3 AND status='Applied' AND order_id IS NULL RETURNING id",[Number(req.body?.order_id),Number(req.params.id),req.user.agent_id]);if(!r.rowCount)return res.status(409).json({error:'Discount audit record could not be linked to this order.'});res.json({success:true});}catch(e){res.status(400).json({error:'Invalid order reference.'});}});
app.get('/api/discount-codes/audit', auth, async (req,res)=>{
  if(!isAdminUser(req.user) && !(await getState())?.rolePermissions?.[req.user.role]?.includes('discount:view-audit')) return res.status(403).json({error:'Not authorized to view discount audits.'});
  try {await pool.query("UPDATE discount_codes SET status='Expired' WHERE status='Generated' AND expires_at<=now()");const r=await pool.query(`SELECT d.id,d.code,d.discount_type,d.discount_value,d.created_at,d.expires_at,d.redeemed_at,d.status,g.name AS generated_by,g.agent_id AS generated_by_id,u.name AS redeemed_by,u.agent_id AS redeemed_by_id,d.order_id FROM discount_codes d JOIN agents g ON g.agent_id=d.generated_by LEFT JOIN agents u ON u.agent_id=d.redeemed_by ORDER BY d.created_at DESC LIMIT 1000`);res.json({rows:r.rows});}catch(e){res.status(500).json({error:'Could not load discount audit.'});}
});

app.get('/api/health', async (_req,res) => { try { await pool.query('SELECT 1'); res.json({status:'ok',version:'2.12.2',database:'connected'}); } catch { res.status(503).json({status:'error',database:'unavailable'}); } });
app.get('/api/backup.sql', auth, async (req,res) => {
  if (!isAdminUser(req.user)) return res.status(403).json({error:'Administrator access required'});
  try {
    const state = await getState();
    if (!state) return res.status(404).json({error:'No CRM data is available to export'});
    const encoded = Buffer.from(JSON.stringify(state), 'utf8').toString('base64');
    const sqlLiteral = value => `'${String(value).replace(/'/g, "''")}'`;
    const mirrorSql = [];
    for (const key of mirroredCollections) {
      const rows = Array.isArray(state?.[key]) ? state[key] : [];
      rows.forEach((row, index) => {
        const idField = Object.keys(row || {}).find(k => /(^id$|_id$)/i.test(k));
        const recordKey = String(idField && row[idField] != null ? row[idField] : index+1);
        const rowBase64 = Buffer.from(JSON.stringify(row || {}), 'utf8').toString('base64');
        mirrorSql.push(`INSERT INTO crm_state_records(table_name,record_key,data) VALUES (${sqlLiteral(key)},${sqlLiteral(recordKey)},convert_from(decode('${rowBase64}','base64'),'UTF8')::jsonb);`);
      });
    }
    const expenseItemRows = (await pool.query('SELECT name,description FROM expense_report_item_list ORDER BY name')).rows;
    const expenseItemSql = expenseItemRows.map(row => `INSERT INTO expense_report_item_list(name,description) VALUES (${sqlLiteral(row.name)},${row.description == null ? 'NULL' : sqlLiteral(row.description)}) ON CONFLICT(name) DO UPDATE SET description=EXCLUDED.description;`).join('\n');
    const sql = `-- Farm CRM PostgreSQL data backup\n-- Import with pgAdmin Query Tool or the CRM Admin backup importer.\n-- MESINA_CRM_STATE_BASE64:${encoded}\nBEGIN;\nCREATE TABLE IF NOT EXISTS crm_state_records (table_name varchar(80) NOT NULL, record_key text NOT NULL, data jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(table_name,record_key));\nCREATE TABLE IF NOT EXISTS expense_report_item_list (id SERIAL PRIMARY KEY, name VARCHAR(255) NOT NULL UNIQUE, description TEXT);\nINSERT INTO crm_state(id,state,updated_at) VALUES (1, convert_from(decode('${encoded}','base64'),'UTF8')::jsonb, now()) ON CONFLICT(id) DO UPDATE SET state=EXCLUDED.state, updated_at=now();\nDELETE FROM crm_state_records;\n${mirrorSql.join('\n')}\n${expenseItemSql}\nCOMMIT;\n`;
    const exportId = crypto.randomUUID();
    // Only the most recent completed export may authorize one truncate operation.
    await pool.query('UPDATE crm_backup_exports SET consumed_at=now() WHERE admin_agent_id=$1 AND consumed_at IS NULL',[req.user.agent_id]);
    await pool.query('INSERT INTO crm_backup_exports(export_id,admin_agent_id) VALUES($1,$2)',[exportId,req.user.agent_id]);
    res.setHeader('X-CRM-Backup-Export-Id',exportId);
    res.setHeader('Access-Control-Expose-Headers','X-CRM-Backup-Export-Id');
    res.setHeader('Content-Type','application/sql; charset=utf-8');
    res.setHeader('Content-Disposition',`attachment; filename=farm_crm_backup_${new Date().toISOString().slice(0,10)}.sql`);
    res.send(sql);
  } catch (error) { console.error('SQL export failed:',error); res.status(500).json({error:'Unable to create SQL backup'}); }
});

// Server-side pagination/search API for gradually moving large tables away from full-state downloads.
const resourceToStateKey = {
  opportunities:'opportunities', orders:'orders', follow_up_orders:'followUpOrders', invoices:'invoices',
  deliveries:'deliveries', revenues:'revenues', farm_registries:'farmRegistries', contact_people:'contactPeople',
  agents:'agents', catalog:'marketPrices', histories:'histories'
};
app.get('/api/records/:resource', auth, async (req,res) => {
  const key = resourceToStateKey[req.params.resource];
  if (!key) return res.status(404).json({error:'Unknown CRM resource'});
  try {
    const state = await getState();
    const tabs = allowedTabs(req.user,state);
    if (!canAccessKey(key,tabs,state,req.user)) return res.status(403).json({error:'You do not have permission to access this resource.'});
    let records = Array.isArray(state?.[key]) ? state[key] : [];
    if (key === 'agents' && !isAdminUser(req.user)) records = records.filter(row => !isPrivilegedAgentRole(row.role));
    const result = paginateRecords(records, req.query);
    if (key === 'agents') result.items = result.items.map(({password,...row}) => ({...row,password:''}));
    res.json(result);
  } catch (error) { console.error('Paginated records failed:',error); res.status(500).json({error:'Unable to retrieve records.'}); }
});

app.get('/api/reports/financial-reconciliation', auth, async (req,res) => {
  try {
    const state = await getState();
    const tabs = allowedTabs(req.user,state);
    if (!isSuperAdminUser(req.user) && !(tabs.includes('invoices') && tabs.includes('revenues'))) return res.status(403).json({error:'Invoice and revenue permissions are required.'});
    res.json(buildFinancialReconciliation(state));
  } catch (error) { console.error('Financial reconciliation failed:',error); res.status(500).json({error:'Unable to generate financial reconciliation.'}); }
});

app.get('/api/admin/audit-events', auth, async (req,res) => {
  if (!isAdminUser(req.user)) return res.status(403).json({error:'Administrator access required.'});
  const page = Math.max(1, Math.min(1000000, Number.parseInt(req.query.page || '1',10) || 1));
  const perPage = Math.max(1, Math.min(100, Number.parseInt(req.query.perPage || '50',10) || 50));
  try {
    const count = await pool.query('SELECT COUNT(*)::int AS total FROM crm_audit_events');
    const rows = await pool.query('SELECT event_id,actor_agent_id,actor_name,action,entity,changed_keys,record_counts,created_at FROM crm_audit_events ORDER BY event_id DESC LIMIT $1 OFFSET $2',[perPage,(page-1)*perPage]);
    const total = count.rows[0].total;
    res.json({items:rows.rows,pagination:{page,perPage,total,totalPages:Math.max(1,Math.ceil(total/perPage))}});
  } catch (error) { console.error('Audit events failed:',error); res.status(500).json({error:'Unable to retrieve audit events.'}); }
});

// ZITADEL OIDC: server-side Authorization Code + PKCE. Credentials and tokens never enter
// the browser URL; a short-lived HttpOnly cookie bridges the callback to the existing CRM client.
let oidcMetadataCache = null;
let oidcMetadataFetchedAt = 0;
async function getOidcMetadata() {
  const issuer = String(process.env.ZITADEL_ISSUER || '').replace(/\/+$/, '');
  if (!issuer || !process.env.ZITADEL_CLIENT_ID || !process.env.ZITADEL_CLIENT_SECRET) {
    throw new Error('ZITADEL is not configured. Set ZITADEL_ISSUER, ZITADEL_CLIENT_ID and ZITADEL_CLIENT_SECRET.');
  }
  if (oidcMetadataCache && Date.now() - oidcMetadataFetchedAt < 5 * 60 * 1000) return oidcMetadataCache;
  const response = await fetch(`${issuer}/.well-known/openid-configuration`, { headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error(`Unable to load ZITADEL discovery metadata (${response.status}).`);
  const metadata = await response.json();
  if (metadata.issuer !== issuer || !metadata.authorization_endpoint || !metadata.token_endpoint || !metadata.jwks_uri) {
    throw new Error('ZITADEL discovery metadata is invalid or the issuer does not match.');
  }
  oidcMetadataCache = metadata;
  oidcMetadataFetchedAt = Date.now();
  return metadata;
}
function cookieOptions(maxAge) {
  return `Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}
function readCookie(req, name) {
  const item = String(req.headers.cookie || '').split(';').map(v => v.trim()).find(v => v.startsWith(`${name}=`));
  return item ? decodeURIComponent(item.slice(name.length + 1)) : '';
}
function base64url(value) { return Buffer.from(value).toString('base64url'); }
function randomVerifier() { return crypto.randomBytes(48).toString('base64url'); }
async function verifyZitadelIdToken(idToken, metadata, expectedNonce) {
  const parts = String(idToken || '').split('.');
  if (parts.length !== 3) throw new Error('ZITADEL returned an invalid ID token.');
  const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
  const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  if (!['RS256','RS384','RS512'].includes(header.alg) || !header.kid) throw new Error('Unsupported ZITADEL ID token signing algorithm.');
  const jwksResponse = await fetch(metadata.jwks_uri, { headers: { Accept: 'application/json' } });
  if (!jwksResponse.ok) throw new Error('Unable to retrieve ZITADEL signing keys.');
  const jwks = await jwksResponse.json();
  const jwk = (jwks.keys || []).find(key => key.kid === header.kid && key.use !== 'enc');
  if (!jwk) throw new Error('ZITADEL signing key was not found.');
  const publicKey = crypto.createPublicKey({ key: jwk, format: 'jwk' });
  const algorithms = { RS256: 'RSA-SHA256', RS384: 'RSA-SHA384', RS512: 'RSA-SHA512' };
  const verifier = crypto.createVerify(algorithms[header.alg]);
  verifier.update(`${parts[0]}.${parts[1]}`);
  verifier.end();
  if (!verifier.verify(publicKey, Buffer.from(parts[2], 'base64url'))) throw new Error('ZITADEL ID token signature is invalid.');
  const now = Math.floor(Date.now() / 1000);
  const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (claims.iss !== metadata.issuer || !audience.includes(process.env.ZITADEL_CLIENT_ID) ||
      (audience.length > 1 && claims.azp !== process.env.ZITADEL_CLIENT_ID) ||
      !claims.sub || !claims.exp || claims.exp <= now || (claims.nbf && claims.nbf > now) ||
      claims.nonce !== expectedNonce) throw new Error('ZITADEL ID token claims failed validation.');
  return claims;
}
function safeUsernameFromEmail(email) {
  const base = String(email).split('@')[0].toLowerCase().replace(/[^a-z0-9._-]/g, '').slice(0, 70) || 'zitadel-user';
  return base;
}
function safeUsernameFromClaims(claims, email) {
  const preferred = String(claims?.preferred_username || claims?.nickname || '').trim().toLowerCase();
  const normalized = preferred.replace(/[^a-z0-9._-]/g, '').slice(0, 70);
  return normalized || safeUsernameFromEmail(email);
}
async function syncProvisionedAgentToState(user) {
  const currentState = await getState();
  if (!currentState) return;
  const safeAgent = { ...user, password: '' };
  currentState.agents = [...(Array.isArray(currentState.agents) ? currentState.agents : []).filter(row => Number(row.agent_id) !== Number(user.agent_id)), safeAgent];
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('UPDATE crm_state SET state=$1::jsonb,updated_at=now() WHERE id=1', [JSON.stringify(currentState)]);
    await refreshStateRecordMirror(client, currentState);
    await client.query('COMMIT');
  } catch (error) { await client.query('ROLLBACK'); throw error; }
  finally { client.release(); }
}
async function provisionZitadelAgent(claims) {
  const subject = String(claims.sub);
  const email = String(claims.email || '').trim().toLowerCase();
  if (!email || claims.email_verified !== true) throw new Error('A verified email address is required in your ZITADEL account. Ask your ZITADEL administrator to verify the email and include the email scope.');
  const firstLastName = [claims.given_name, claims.family_name].filter(Boolean).join(' ').trim();
  const fallbackName = String(claims.name || '').trim();
  const displayName = String(firstLastName || (fallbackName && !/^administrator by default$/i.test(fallbackName) ? fallbackName : email.split('@')[0])).trim().slice(0, 255);
  const bootstrapAdminEmail = String(process.env.ZITADEL_BOOTSTRAP_ADMIN_EMAIL || '').trim().toLowerCase();
  const isBootstrapSuperAdmin = Boolean(bootstrapAdminEmail && email === bootstrapAdminEmail);
  // OIDC's standard `picture` claim is supplied by ZITADEL's UserInfo endpoint
  // when the profile scope and a profile image are available. Only accept HTTPS URLs.
  let zitadelPicture = null;
  if (typeof claims.picture === 'string' && claims.picture.trim()) {
    try {
      const pictureUrl = new URL(claims.picture.trim());
      if (pictureUrl.protocol === 'https:' && pictureUrl.href.length <= 2048) zitadelPicture = pictureUrl.href;
    } catch { /* Ignore malformed identity-provider picture claims. */ }
  }
  const existing = await pool.query(`SELECT agent_id,name,role,username,status,email,phone,address,date_started,avatar_url
    FROM agents WHERE zitadel_user_id=$1`, [subject]);
  if (existing.rowCount) {
    const user = existing.rows[0];
    if (user.status !== 'Active' && !isBootstrapSuperAdmin) throw new Error('Your CRM staff account is inactive. Contact a CRM administrator.');
    // ZITADEL is authoritative for identity fields. CRM contact details and role remain local.
    const identityUsername = email;
    const usernameOwner = await pool.query('SELECT agent_id FROM agents WHERE lower(username)=lower($1) AND agent_id<>$2 LIMIT 1', [identityUsername, user.agent_id]);
    if (usernameOwner.rowCount) throw new Error('Your ZITADEL username is already assigned to another CRM account. Contact a CRM administrator.');
    const updated = await pool.query(`UPDATE agents SET email=$1,username=$2,avatar_url=COALESCE($3,avatar_url),role=CASE WHEN $5 THEN 'Super Admin' ELSE role END,name=CASE WHEN $5 AND $6<>'' THEN $6 ELSE name END,status=CASE WHEN $5 THEN 'Active' ELSE status END
      WHERE agent_id=$4 RETURNING agent_id,name,role,username,status,email,phone,address,date_started,avatar_url`,
      [email, identityUsername, zitadelPicture, user.agent_id, isBootstrapSuperAdmin, displayName]);
    await syncProvisionedAgentToState(updated.rows[0]);
    return updated.rows[0];
  }
  // First-login administrator bootstrap: explicitly configured email can claim the existing
  // seeded Admin row once. This is never inferred from a ZITADEL role or unverified email.
  if (isBootstrapSuperAdmin) {
    const admin = await pool.query(`SELECT agent_id,name,role,username,status,email,phone,address,date_started,avatar_url,zitadel_user_id
      FROM agents WHERE role IN ('Admin','Super Admin') AND zitadel_user_id IS NULL ORDER BY agent_id LIMIT 1`);
    if (admin.rowCount) {
      const row = admin.rows[0];
      const identityUsername = email;
      const usernameOwner = await pool.query('SELECT agent_id FROM agents WHERE lower(username)=lower($1) AND agent_id<>$2 LIMIT 1', [identityUsername, row.agent_id]);
      if (usernameOwner.rowCount) throw new Error('Your ZITADEL username is already assigned to another CRM account. Contact a CRM administrator.');
      const linkedAdmin = await pool.query(`UPDATE agents SET zitadel_user_id=$1,email=$2,username=$3,avatar_url=COALESCE($4,avatar_url),role='Super Admin',name=CASE WHEN $6<>'' THEN $6 ELSE name END,status='Active' WHERE agent_id=$5
        RETURNING agent_id,name,role,username,status,email,phone,address,date_started,avatar_url`, [subject,email,identityUsername,zitadelPicture,row.agent_id,displayName]);
      await syncProvisionedAgentToState(linkedAdmin.rows[0]);
      return linkedAdmin.rows[0];
    }
  }
  // Link an existing staff record only by a verified, exact email match and only if it is not
  // already linked to another ZITADEL identity. This preserves pre-existing CRM roles.
  const byEmail = await pool.query(`SELECT agent_id,name,role,username,status,email,phone,address,date_started,avatar_url,zitadel_user_id
    FROM agents WHERE lower(email)=lower($1) LIMIT 1`, [email]);
  if (byEmail.rowCount) {
    const user = byEmail.rows[0];
    if (user.status !== 'Active' && !isBootstrapSuperAdmin) throw new Error('Your CRM staff account is inactive. Contact a CRM administrator.');
    if (user.zitadel_user_id && user.zitadel_user_id !== subject) throw new Error('This email is already linked to another ZITADEL identity. Contact a CRM administrator.');
    const identityUsername = email;
    const usernameOwner = await pool.query('SELECT agent_id FROM agents WHERE lower(username)=lower($1) AND agent_id<>$2 LIMIT 1', [identityUsername, user.agent_id]);
    if (usernameOwner.rowCount) throw new Error('Your ZITADEL username is already assigned to another CRM account. Contact a CRM administrator.');
    const linked = await pool.query(`UPDATE agents SET zitadel_user_id=$1,email=$2,username=$3,avatar_url=COALESCE($4,avatar_url),role=CASE WHEN $6 THEN 'Super Admin' ELSE role END,name=CASE WHEN $6 AND $7<>'' THEN $7 ELSE name END,status=CASE WHEN $6 THEN 'Active' ELSE status END WHERE agent_id=$5
      RETURNING agent_id,name,role,username,status,email,phone,address,date_started,avatar_url`, [subject,email,identityUsername,zitadelPicture,user.agent_id,isBootstrapSuperAdmin,displayName]);
    await syncProvisionedAgentToState(linked.rows[0]);
    return linked.rows[0];
  }
  // New identities are deliberately least-privileged. CRM administrators can change role/access
  // after the staff record is provisioned. A random unusable password preserves legacy schema.
  const role = String(process.env.ZITADEL_DEFAULT_CRM_ROLE || 'Sales Agent').trim();
  const roleExists = await pool.query('SELECT 1 FROM roles WHERE name=$1', [role]);
  if (!roleExists.rowCount || ['Admin','Manager'].includes(role)) throw new Error('The configured ZITADEL default CRM role must be an existing non-privileged role.');
  const usernameBase = email;
  let username = usernameBase;
  for (let suffix = 1; ; suffix++) {
    const collision = await pool.query('SELECT 1 FROM agents WHERE lower(username)=lower($1)', [username]);
    if (!collision.rowCount) break;
    username = `${usernameBase.slice(0, 85)}-${suffix}`;
  }
  const unusablePassword = await bcrypt.hash(crypto.randomBytes(48).toString('hex'), 12);
  const inserted = await pool.query(`INSERT INTO agents(name,email,status,role,username,password,date_started,zitadel_user_id,avatar_url)
    VALUES($1,$2,'Inactive',$3,$4,$5,now(),$6,$7)
    RETURNING agent_id,name,role,username,status,email,phone,address,date_started,avatar_url`,
    [displayName,email,role,username,unusablePassword,subject,zitadelPicture]);
  const provisioned = inserted.rows[0];
  await syncProvisionedAgentToState(provisioned);
  // Do not create a CRM session for a newly provisioned identity. An Admin must
  // explicitly activate the account in Agents before its next ZITADEL login.
  throw new Error('Your CRM account has been created and is awaiting administrator approval. Please contact a CRM administrator.');
}
app.get('/api/auth/zitadel', async (req,res) => {
  try {
    const metadata = await getOidcMetadata();
    const state = crypto.randomBytes(32).toString('base64url');
    const nonce = crypto.randomBytes(32).toString('base64url');
    const verifier = randomVerifier();
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
    res.setHeader('Set-Cookie', [
      `crm_oidc_state=${encodeURIComponent(state)}; ${cookieOptions(600)}`,
      `crm_oidc_nonce=${encodeURIComponent(nonce)}; ${cookieOptions(600)}`,
      `crm_oidc_verifier=${encodeURIComponent(verifier)}; ${cookieOptions(600)}`
    ]);
    const redirectUri = process.env.ZITADEL_REDIRECT_URI || `${process.env.CRM_PUBLIC_URL || 'https://crm.mesina.farm'}/api/auth/callback/zitadel`;
    const url = new URL(metadata.authorization_endpoint);
    url.search = new URLSearchParams({
      client_id: process.env.ZITADEL_CLIENT_ID,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'openid profile email',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state, nonce
    }).toString();
    res.redirect(url.toString());
  } catch (error) {
    console.error('ZITADEL login initialization failed:', error.message);
    res.status(503).send('ZITADEL login is not configured or is temporarily unavailable. Contact your administrator.');
  }
});
app.get('/api/auth/callback/zitadel', async (req,res) => {
  try {
    const expectedState = readCookie(req, 'crm_oidc_state');
    const expectedNonce = readCookie(req, 'crm_oidc_nonce');
    const verifier = readCookie(req, 'crm_oidc_verifier');
    res.setHeader('Set-Cookie', [
      `crm_oidc_state=; ${cookieOptions(0)}`,
      `crm_oidc_nonce=; ${cookieOptions(0)}`,
      `crm_oidc_verifier=; ${cookieOptions(0)}`
    ]);
    if (req.query.error) throw new Error(String(req.query.error_description || req.query.error));
    if (!expectedState || !expectedNonce || !verifier || req.query.state !== expectedState || !req.query.code) throw new Error('The ZITADEL login response could not be verified. Please try again.');
    const metadata = await getOidcMetadata();
    const redirectUri = process.env.ZITADEL_REDIRECT_URI || `${process.env.CRM_PUBLIC_URL || 'https://crm.mesina.farm'}/api/auth/callback/zitadel`;
    const tokenResponse = await fetch(metadata.token_endpoint, {
      method: 'POST',
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: String(req.query.code),
        redirect_uri: redirectUri,
        code_verifier: verifier
      }),
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
        Authorization: `Basic ${Buffer.from(`${process.env.ZITADEL_CLIENT_ID}:${process.env.ZITADEL_CLIENT_SECRET}`).toString('base64')}`
      }
    });
    const tokens = await tokenResponse.json().catch(() => ({}));
    if (!tokenResponse.ok || !tokens.id_token) throw new Error(tokens.error_description || 'ZITADEL token exchange failed.');
    const claims = await verifyZitadelIdToken(tokens.id_token, metadata, expectedNonce);
    let identityClaims = claims;
    // ZITADEL may omit profile/email claims from the ID token when an access token is issued.
    // Retrieve the scoped identity claims from UserInfo and require the same subject.
    if (metadata.userinfo_endpoint && tokens.access_token) {
      const userInfoResponse = await fetch(metadata.userinfo_endpoint, {
        headers: { Authorization: `Bearer ${tokens.access_token}`, Accept: 'application/json' }
      });
      if (!userInfoResponse.ok) throw new Error('Unable to retrieve verified user information from ZITADEL.');
      const userInfo = await userInfoResponse.json();
      if (userInfo.sub !== claims.sub) throw new Error('ZITADEL UserInfo subject does not match the authenticated identity.');
      identityClaims = { ...claims, ...userInfo };
    }
    const user = await provisionZitadelAgent(identityClaims);
    const token = await signToken(user, tokens.id_token);
    res.setHeader('Set-Cookie', [
      ...(res.getHeader('Set-Cookie') || []),
      `crm_session=${encodeURIComponent(token)}; ${cookieOptions(60 * 60 * 12)}`
    ]);
    res.redirect('/?zitadel_login=complete');
  } catch (error) {
    console.error('ZITADEL callback failed:', error.message);
    const pendingApproval = /inactive|awaiting administrator approval/i.test(String(error.message || ''));
    res.redirect(pendingApproval ? '/?auth_error=pending_approval' : '/?auth_error=zitadel');
  }
});
app.get('/api/auth/bootstrap', auth, async (req,res) => {
  res.setHeader('Cache-Control', 'no-store');
  const { password, zitadel_user_id, ...user } = req.user;
  res.json({ user });
});
app.post('/api/auth/login', async (_req,res) => res.status(410).json({error:'Password login has been replaced by ZITADEL. Use the ZITADEL sign-in button.'}));
app.get('/api/me',auth,async(req,res)=>{ const {password,zitadel_user_id,...user}=req.user; res.json({user}); });
app.post('/api/auth/activity',auth,async(req,res)=>{
  try {
    await pool.query('UPDATE crm_sessions SET last_seen_at=now() WHERE token_id=$1 AND agent_id=$2',[req.sessionId,req.user.agent_id]);
    res.setHeader('Cache-Control','no-store');
    res.json({ok:true});
  } catch { res.status(500).json({error:'Unable to refresh session activity.'}); }
});
app.get('/api/me/preferences',auth,async(req,res)=>{
  try {
    const result=await pool.query(`INSERT INTO agent_preferences(agent_id,theme) VALUES($1,'light') ON CONFLICT(agent_id) DO UPDATE SET agent_id=EXCLUDED.agent_id RETURNING theme`,[req.user.agent_id]);
    res.setHeader('Cache-Control','no-store');
    res.json({theme:result.rows[0]?.theme||'light'});
  } catch { res.status(500).json({error:'Unable to load user preferences.'}); }
});
app.put('/api/me/preferences',auth,async(req,res)=>{
  const theme=String(req.body?.theme||'');
  if(!['light','dark'].includes(theme)) return res.status(400).json({error:'Theme must be light or dark.'});
  try {
    await pool.query(`INSERT INTO agent_preferences(agent_id,theme) VALUES($1,$2) ON CONFLICT(agent_id) DO UPDATE SET theme=EXCLUDED.theme,updated_at=now()`,[req.user.agent_id,theme]);
    res.setHeader('Cache-Control','no-store');
    res.json({theme});
  } catch { res.status(500).json({error:'Unable to save user preferences.'}); }
});
// Self-diagnostic endpoint: reports only the public IPv4 observed by the server.
// It never accepts an address supplied in the request body or query string.
app.get('/api/client-ip', async (req,res) => {
  const observed = getClientIpInfo(req);
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    ip_address: observed.ip,
    ipv4_address: observed.ipv4_address,
    ipv6_address: observed.ipv6_address,
    ip_version: observed.ipv4_address && observed.ipv6_address ? 'IPv4 + IPv6' : observed.ipv4_address ? 'IPv4' : observed.ipv6_address ? 'IPv6' : null,
    source: observed.source,
    note: 'This diagnostic reports the address family used for this server request. The CRM browser separately detects the agent device public IPv4 and IPv6 for audit records.',
    proxy_headers_trusted: TRUST_PROXY
  });
});
app.get('/api/roles', auth, async (req,res) => {
  try {
    const result = await pool.query('SELECT name FROM roles ORDER BY lower(name), name');
    let names = result.rows.map(row => String(row.name || '').trim()).filter(Boolean);
    if (!isAdminUser(req.user)) names = names.filter(name => !isPrivilegedAgentRole(name));
    if (!isAdminUser(req.user) && !isManagerUser(req.user)) names = names.filter(name => name === req.user.role);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ roles: names });
  } catch (error) {
    console.error('Could not load CRM roles:', error.message);
    res.status(500).json({ error: 'Could not load CRM roles' });
  }
});
app.get('/api/state/revision',auth,async(_req,res)=>{
  try {
    const result = await pool.query('SELECT updated_at::text AS updated_at FROM crm_state WHERE id=1');
    res.set('Cache-Control','no-store, no-cache, must-revalidate, private');
    res.json({updatedAt:result.rows[0]?.updated_at || null});
  } catch (error) {
    res.status(500).json({error:'Unable to read CRM database revision'});
  }
});
app.get('/api/state',auth,async(req,res)=>{
  const readClient = await pool.connect();
  let state = null;
  let updatedAt = null;
  try {
    await readClient.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    state = await getState(readClient);
    const revisionResult = await readClient.query('SELECT updated_at::text AS updated_at FROM crm_state WHERE id=1');
    updatedAt = revisionResult.rows[0]?.updated_at || null;
    await readClient.query('COMMIT');
  } catch (error) {
    await readClient.query('ROLLBACK');
    throw error;
  } finally {
    readClient.release();
  }
  if(!state) { if(!isAdminUser(req.user)) return res.status(409).json({error:'CRM has not been initialized. Ask an administrator to sign in first.'}); return res.json({state:null,updatedAt:null,allowedTabs:allowedTabs(req.user,null)}); }
  const tabs=allowedTabs(req.user,state); const filtered={};
  for(const key of tableKeys) {
    if(key==='rolePermissions') {
      if (isAdminUser(req.user)) filtered.rolePermissions = state.rolePermissions || {};
      else if (isManagerUser(req.user) && tabs.includes('agents')) {
        // Expose ordinary role names for the Manager's agent-role dropdown,
        // but never expose Admin/Manager permission definitions.
        const visibleRoleNames = Object.keys(state.rolePermissions || {}).filter(role => !isPrivilegedAgentRole(role));
        filtered.rolePermissions = Object.fromEntries(visibleRoleNames.map(role => [role, []]));
        const ownExtras = (state.rolePermissions?.[req.user.role] || []).filter(value =>
          (value.startsWith('export:') && tabs.includes(value.slice(7))) ||
          (value.startsWith('overview:') && tabs.includes('dashboard'))
        );
        filtered.rolePermissions[req.user.role] = [...tabs, ...ownExtras];
      } else {
        const ownExtras = (state.rolePermissions?.[req.user.role] || []).filter(value =>
          (value.startsWith('export:') && tabs.includes(value.slice(7))) ||
          (value.startsWith('overview:') && tabs.includes('dashboard'))
        );
        filtered.rolePermissions = { [req.user.role]: [...tabs, ...ownExtras] };
      }
      continue;
    }
    if(canAccessKey(key,tabs,state,req.user)) filtered[key]=state[key];
    else if(key==='branding') filtered[key]=state[key];
    else filtered[key]=[];
  }
  if(Array.isArray(filtered.agents)) {
    const visible = !isAdminUser(req.user) ? filtered.agents.filter(agent => !isPrivilegedAgentRole(agent.role)) : filtered.agents;
    filtered.agents=visible.map(({password,...agent})=>({...agent,password:''}));
  }
  if(!tabs.includes('agents')) filtered.agents=[];
  if (!isAdminUser(req.user)) {
    const ownVisibility = state.overviewVisibility?.[req.user.username];
    filtered.overviewVisibility = ownVisibility ? { [req.user.username]: ownVisibility } : {};
  }
  res.set('Cache-Control','no-store, no-cache, must-revalidate, private');
  res.json({state:filtered,updatedAt,allowedTabs:tabs});
});
app.put('/api/state',auth,async(req,res)=>{
  const incoming=req.body?.state; if(!incoming || typeof incoming!=='object' || Array.isArray(incoming)) return res.status(400).json({error:'Invalid state payload'});
  const existing=await getState(); if(!existing && !isAdminUser(req.user)) return res.status(403).json({error:'Only an administrator can initialize the CRM data store'}); const tabs=allowedTabs(req.user,existing); const next={...(existing||{})};
  for(const key of tableKeys) {
    if (!Object.hasOwn(incoming,key)) continue;
    if (key === 'overviewVisibility' && !isAdminUser(req.user)) {
      const own = incoming.overviewVisibility?.[req.user.username];
      next.overviewVisibility = { ...(existing?.overviewVisibility || {}) };
      if (own === undefined) delete next.overviewVisibility[req.user.username];
      else next.overviewVisibility[req.user.username] = own;
      continue;
    }
    if (canAccessKey(key,tabs,existing,req.user,{write:true})) next[key]=incoming[key];
  }
  // ZITADEL is authoritative for linked identity email addresses. Admins may still
  // change CRM roles/status/profile fields, but cannot silently rewrite the identity email.
  if (Array.isArray(incoming.agents)) {
    // Only rows provisioned in the dedicated agents table (normally by ZITADEL)
    // may exist in the CRM document. Browser payloads cannot create staff accounts.
    const persistedAgents = await pool.query('SELECT agent_id,email,username,zitadel_user_id FROM agents');
    const persistedById = new Map(persistedAgents.rows.map(row => [String(row.agent_id), row]));
    next.agents = (next.agents || []).filter(agent => persistedById.has(String(agent.agent_id))).map(agent => {
      const identity = persistedById.get(String(agent.agent_id));
      return { ...agent, email: identity.email, username: identity.username };
    });
  }
  // Managers may manage ordinary agents only. Keep Admin and Manager accounts
  // out of their response and immutable in the persisted CRM state.
  if (!isAdminUser(req.user) && isManagerUser(req.user) && tabs.includes('agents') && Array.isArray(incoming.agents)) {
    const existingAgents = Array.isArray(existing?.agents) ? existing.agents : [];
    const existingById = new Map(existingAgents.map(agent => [String(agent.agent_id), agent]));
    const incomingById = new Map(incoming.agents.map(agent => [String(agent.agent_id), agent]));
    const merged = existingAgents.map(agent => {
      if (isPrivilegedAgentRole(agent.role)) return agent;
      const submitted = incomingById.get(String(agent.agent_id));
      if (!submitted || !isAssignableRole(submitted.role, existing)) return agent;
      return { ...agent, ...submitted, status: agent.status, agent_id: agent.agent_id };
    });
    next.agents = merged;
  }
  // Merge append-only server audit rows into the browser snapshot before sync.
  // The browser may have loaded histories before an expense was created, so its
  // submitted list can be stale. Preserve DB rows and remap any newly generated
  // client history ID that collides with a server-written history ID.
  if (Array.isArray(next.histories)) {
    const dbRows = Array.isArray(existing?.histories) ? existing.histories : [];
    const byId = new Map(dbRows.map(row => [String(row.history_id), row]));
    const merged = [...dbRows];
    const historyValue = (row, key) => row?.[key] ?? row?.[{table_name:'entry_table',modified_field:'field_name',modifying_agent:'modifiers_name'}[key]] ?? '';
    const sameHistory = (a, b) => ['table_name','modified_field','old_value','new_value','action_type','date_and_time','modifying_agent'].every(key => String(historyValue(a,key)) === String(historyValue(b,key)));
    for (const row of next.histories) {
      const id = String(row?.history_id ?? '');
      const existingRow = byId.get(id);
      if (existingRow) {
        if (sameHistory(existingRow, row)) continue;
        const seq = await pool.query("SELECT nextval(pg_get_serial_sequence('histories','history_id')) AS id");
        row.history_id = Number(seq.rows[0].id);
      }
      merged.push(row);
      byId.set(String(row.history_id), row);
    }
    next.histories = merged;
  }

  // Stamp newly created history rows using the server-observed client IP.
  // Ignore browser-supplied IPs and retain the original IP for existing rows.
  if (Array.isArray(next.histories)) {
    const oldRows = existing?.histories || [];
    const oldIds = new Set(oldRows.map(row => String(row.history_id)));
    const observed = getClientIpInfo(req);
    // Prefer the browser's public-IP checks, which independently test IPv4 and IPv6.
    // Validate both values server-side and fall back to the request peer when unavailable.
    const observedFamily = classifyClientIpPair(req.body?.clientIpInfo, observed);
    const observedIp = observedFamily.ipv4_address || observedFamily.ipv6_address || observed.ip;
    next.histories = next.histories.map(row => {
      if (!oldIds.has(String(row.history_id))) {
        return { ...row, ip_address: observedIp, ...observedFamily };
      }
      const old = oldRows.find(item => String(item.history_id) === String(row.history_id));
      return {
        ...row,
        ip_address: old?.ip_address ?? row.ip_address ?? null,
        ipv4_address: old?.ipv4_address ?? row.ipv4_address ?? null,
        ipv6_address: old?.ipv6_address ?? row.ipv6_address ?? null,
      };
    });
  }
  // Only Super Admin may modify Admin permissions or the Super Admin role definition.
  if (!isSuperAdminUser(req.user) && existing?.rolePermissions && next.rolePermissions) {
    next.rolePermissions = { ...next.rolePermissions, ...(Object.hasOwn(existing.rolePermissions,'Admin') ? { Admin: existing.rolePermissions.Admin } : {}), ...(Object.hasOwn(existing.rolePermissions,'Super Admin') ? { 'Super Admin': existing.rolePermissions['Super Admin'] } : {}) };
    delete next.rolePermissions['Super Admin'];
  }
  // Keep the normalized roles master table synchronized with configured roles.
  if (isAdminUser(req.user) && incoming.rolePermissions && typeof incoming.rolePermissions === 'object') {
    const roleNames = Object.keys(incoming.rolePermissions).map((name) => String(name).trim()).filter(Boolean);
    for (const name of roleNames) {
      await pool.query('INSERT INTO roles(name) VALUES($1) ON CONFLICT(name) DO NOTHING', [name]);
    }
    // Remove any role omitted from the configured role list, except Admin or roles still assigned to an account.
    await pool.query(
      `DELETE FROM roles r WHERE lower(r.name) NOT IN ('admin','manager') AND NOT (r.name = ANY($1::text[]))
       AND NOT EXISTS (SELECT 1 FROM agents a WHERE a.role = r.name)`,
      [roleNames]
    );
  }
  // Server-authoritative financial validation. Orders are recalculated from their saved
  // unit price/discount, and newly created invoices receive immutable pricing snapshots.
  const money = value => Number(Number(value).toFixed(2));
  const marketPriceByName = new Map((next.marketPrices || []).map(item => [String(item.name), item]));
  const normalizedOrders = [];
  const previousOrders = new Map((existing?.orders || []).map(item => [String(item.order_id), item]));
  for (const order of (next.orders || [])) {
    const market = marketPriceByName.get(String(order.fish_category));
    const previous = previousOrders.get(String(order.order_id));
    const quantity = Number(order.quantity);
    // New orders always use the selected category's catalog price. Existing order
    // price snapshots remain stable unless the category itself is changed.
    const categoryChanged = previous && String(previous.fish_category) !== String(order.fish_category);
    const unitPrice = !previous || categoryChanged ? Number(market?.price ?? 0) : Number(previous.price ?? market?.price ?? 0);
    const unit = market?.unit || 'per piece';
    const discountEnabled = Boolean(order.discount_enabled);
    const subtotal = money(quantity * unitPrice);
    let discountPercent = 0;
    let discount = 0;
    if (discountEnabled) {
      const codeId = Number(order.discount_code_id || 0);
      if (!codeId) {
        const oldDiscountUnchanged = previous && Boolean(previous.discount_enabled) && money(Number(previous.discount || 0)) === money(Number(order.discount || 0)) && Number(previous.discount_percent || 0) === Number(order.discount_percent || 0);
        if (!oldDiscountUnchanged) return res.status(403).json({error:`Order #${order.order_id || '?'} requires a valid, single-use discount code.`});
        discount = money(Number(previous.discount || 0));
        discountPercent = Number(previous.discount_percent || 0);
      } else {
        let codeResult = await pool.query("SELECT id,discount_type,discount_value,redeemed_by,order_id,status FROM discount_codes WHERE id=$1",[codeId]);
        let code = codeResult.rows[0];
        if (!code || Number(code.redeemed_by)!==Number(req.user.agent_id) || code.status!=='Applied' || (code.order_id && Number(code.order_id)!==Number(order.order_id))) return res.status(403).json({error:'Discount authorization is invalid or already assigned to another order.'});
        if (!code.order_id) {
          const linked = await pool.query("UPDATE discount_codes SET order_id=$1 WHERE id=$2 AND redeemed_by=$3 AND status='Applied' AND order_id IS NULL RETURNING id",[Number(order.order_id),codeId,req.user.agent_id]);
          if (!linked.rowCount) return res.status(409).json({error:'Discount code has already been assigned to another order.'});
        }
        if (code.discount_type==='percent') { discountPercent=Number(code.discount_value); discount=money(subtotal*discountPercent/100); }
        else { discount=Math.min(subtotal,money(Number(code.discount_value))); discountPercent=subtotal>0?Number((discount/subtotal*100).toFixed(2)):0; }
      }
    }
    if (!Number.isFinite(quantity) || quantity <= 0 || (unit === 'per piece' && !Number.isInteger(quantity)) || !Number.isFinite(unitPrice) || unitPrice < 0 || !['per piece','per kilo'].includes(unit)) {
      return res.status(400).json({error:`Order #${order.order_id || '?'} has invalid quantity or unit pricing.`});
    }
    if (!Number.isFinite(discountPercent) || discountPercent < 0 || discountPercent > 100) {
      return res.status(400).json({error:`Order #${order.order_id || '?'} discount must be between 0% and 100%.`});
    }
    normalizedOrders.push({ ...order, price: unitPrice, price_unit: unit, discount, discount_percent: discountPercent, discount_enabled: discountEnabled, discount_code_id: discountEnabled ? (Number(order.discount_code_id || previous?.discount_code_id) || undefined) : undefined, total_price: money(subtotal - discount) });
  }
  next.orders = normalizedOrders;
  for (const followUp of (next.followUpOrders || [])) {
    const unit = marketPriceByName.get(String(followUp.fish_category))?.unit || 'per piece';
    const quantity = Number(followUp.quantity);
    if (!Number.isFinite(quantity) || quantity <= 0 || (unit === 'per piece' && !Number.isInteger(quantity))) {
      return res.status(400).json({error:`Follow-up #${followUp.follow_up_orders_id || '?'} has an invalid quantity for ${unit}.`});
    }
  }
  const existingInvoicesById = new Map((existing?.invoices || []).map(invoice => [String(invoice.invoice_id), invoice]));
  const normalizedInvoices = [];
  for (const invoice of (next.invoices || [])) {
    const oldInvoice = existingInvoicesById.get(String(invoice.invoice_id));
    if (oldInvoice) {
      const oldFollowUp = (existing?.followUpOrders || []).find(row => Number(row.follow_up_orders_id) === Number(oldInvoice.follow_up_orders_id));
      const wasOrderLinked = Boolean(oldInvoice.order_id ?? oldFollowUp?.order_id);
      if (wasOrderLinked) {
        const financialFields = ['quantity','item_price_per_piece','item_unit','subtotal','discount','discount_enabled','total_price'];
        const changedTerms = financialFields.some(key => Number(oldInvoice[key] ?? 0) !== Number(invoice[key] ?? 0) && oldInvoice[key] !== invoice[key]);
        if (changedTerms) return res.status(409).json({error:`Pricing terms on invoice ${oldInvoice.official_receipt_id} are locked to its originating order. Use an adjustment/credit-note workflow for corrections.`});
      }
      normalizedInvoices.push(invoice);
      continue;
    }
    const followUp = (next.followUpOrders || []).find(row => Number(row.follow_up_orders_id) === Number(invoice.follow_up_orders_id));
    const linkedOrderId = invoice.order_id ?? followUp?.order_id;
    const linkedOrder = linkedOrderId ? next.orders.find(row => Number(row.order_id) === Number(linkedOrderId)) : undefined;
    const market = marketPriceByName.get(String(invoice.fish_category));
    const quantity = Number(linkedOrder?.quantity ?? invoice.quantity);
    const unitPrice = Number(linkedOrder?.price ?? invoice.item_price_per_piece ?? market?.price ?? 0);
    const unit = linkedOrder?.price_unit ?? invoice.item_unit ?? market?.unit ?? 'per piece';
    const discountEnabled = Boolean(linkedOrder ? linkedOrder.discount_enabled : invoice.discount_enabled);
    const discount = discountEnabled ? Number(linkedOrder?.discount ?? invoice.discount ?? 0) : 0;
    const subtotal = money(quantity * unitPrice);
    if (!Number.isFinite(quantity) || quantity <= 0 || (unit === 'per piece' && !Number.isInteger(quantity)) || !Number.isFinite(unitPrice) || unitPrice < 0 || !['per piece','per kilo'].includes(unit)) {
      return res.status(400).json({error:`Invoice ${invoice.official_receipt_id || invoice.invoice_id} has invalid quantity or unit pricing.`});
    }
    if (!Number.isFinite(discount) || discount < 0 || discount > subtotal) {
      return res.status(400).json({error:`Invoice ${invoice.official_receipt_id || invoice.invoice_id} has a discount greater than its subtotal.`});
    }
    const total = money(subtotal - discount);
    const snapshot = { unit_price: unitPrice, unit, quantity, subtotal, discount, discount_enabled: discountEnabled, total, captured_at: new Date().toISOString(), source: linkedOrder ? 'order' : followUp ? 'follow_up' : 'market_price' };
    normalizedInvoices.push({ ...invoice, order_id: invoice.order_id ?? linkedOrder?.order_id, farm_name: linkedOrder?.farm_name ?? invoice.farm_name, contact_person_name: linkedOrder?.contact_person ?? invoice.contact_person_name, fish_category: linkedOrder?.fish_category ?? invoice.fish_category, quantity, item_price_per_piece: unitPrice, item_unit: unit, subtotal, discount, discount_enabled: discountEnabled, total_price: total, pricing_snapshot: snapshot });
  }
  next.invoices = normalizedInvoices;
  // Keep Admin permissions immutable to non-admins.
  if(!isAdminUser(req.user) && existing?.rolePermissions) next.rolePermissions=existing.rolePermissions;
  // Preserve farm/contact links when a farm is renamed.
  if (existing?.farmRegistries && next.farmRegistries && existing?.contactPeople && next.contactPeople) {
    const oldById = new Map(existing.farmRegistries.map(f => [String(f.farm_id), f.farm_name]));
    const renamed = new Map();
    for (const farm of next.farmRegistries) { const oldName=oldById.get(String(farm.farm_id)); if(oldName && oldName!==farm.farm_name) renamed.set(oldName.toLowerCase(),farm.farm_name); }
    if (renamed.size && !isAdminUser(req.user) && !tabs.includes('contact_people')) return res.status(403).json({error:'You also need Contact People permission to rename a farm linked to contacts.'});
    if (renamed.size) next.contactPeople=next.contactPeople.map(c=>({...c,farm_name:renamed.get(String(c.farm_name).toLowerCase())||c.farm_name}));
  }
  const farmNames = new Set((next.farmRegistries||[]).map(f=>String(f.farm_name||'').trim().toLowerCase()));
  const seenContacts = new Set();
  for (const contact of (next.contactPeople||[])) {
    const contactName=String(contact.contact_person_name||'').trim().toLowerCase();
    const farmName=String(contact.farm_name||'').trim().toLowerCase();
    if (!contactName || !farmName || !farmNames.has(farmName)) return res.status(400).json({error:`Contact ${contact.contact_person_name||'(unnamed)'} must be linked to an existing farm.`});
    if (seenContacts.has(contactName)) return res.status(400).json({error:`Contact person name '${contact.contact_person_name}' can only be associated with one farm and must be unique.`});
    seenContacts.add(contactName);
    if (!['yes','no'].includes(contact.is_point_person) || !['yes','no'].includes(contact.is_active)) return res.status(400).json({error:'Invalid contact point-person or active status.'});
  }
  const changedKeys = tableKeys.filter(key => JSON.stringify(existing?.[key] ?? null) !== JSON.stringify(next?.[key] ?? null));
  const recordCounts = Object.fromEntries(['orders','followUpOrders','invoices','deliveries','revenues','opportunities'].map(key => [key,Array.isArray(next[key]) ? next[key].length : 0]));
  const persistClient = await pool.connect();
  let committedUpdatedAt = null;
  try {
    await persistClient.query('BEGIN');
    const lockedRevision = await persistClient.query('SELECT updated_at::text AS updated_at FROM crm_state WHERE id=1 FOR UPDATE');
    const currentRevision = lockedRevision.rows[0]?.updated_at || null;
    if (Object.prototype.hasOwnProperty.call(req.body, 'expectedUpdatedAt')) {
      const expectedRevision = req.body.expectedUpdatedAt ? String(req.body.expectedUpdatedAt) : null;
      if (expectedRevision !== currentRevision) {
        await persistClient.query('ROLLBACK');
        return res.status(409).json({ code:'STATE_CONFLICT', error:'CRM data was updated on another device. The latest shared data has been reloaded; please reapply any simultaneous edits.' });
      }
    }
    const savedRevision = await persistClient.query(`INSERT INTO crm_state(id,state,updated_at) VALUES(1,$1::jsonb,now()) ON CONFLICT(id) DO UPDATE SET state=EXCLUDED.state,updated_at=now() RETURNING updated_at::text AS updated_at`, [JSON.stringify(next)]);
    committedUpdatedAt = savedRevision.rows[0]?.updated_at || null;
    await refreshStateRecordMirror(persistClient, next);
    await syncRelationalCollections(persistClient, next);
    // Write field-level audit rows for core operational collections. This captures
    // CRUD performed through the state API (farms, contacts, opportunities,
    // orders, follow-ups, invoices, deliveries and revenues), not just expenses.
    const auditCollections = [
      ['farmRegistries','farm_id','farm_registries'], ['contactPeople','contact_id','contact_people'],
      ['opportunities','opportunity_id','opportunities'], ['orders','order_id','orders'],
      ['followUpOrders','follow_up_orders_id','follow_up_orders'], ['invoices','invoice_id','invoices'],
      ['deliveries','delivery_id','deliveries'], ['revenues','revenue_id','revenues'],
    ];
    for (const [key,idField,tableName] of auditCollections) {
      if (!Object.hasOwn(next,key)) continue;
      const changes = diffRecords(existing?.[key] || [], next[key] || [], idField);
      for (const change of changes) {
        await persistClient.query(
          `INSERT INTO histories(table_name,modified_field,old_value,new_value,action_type,date_and_time,modifying_agent) VALUES($1,$2,$3,$4,$5,CURRENT_TIMESTAMP,$6)`,
          [tableName, change.field, change.oldValue, change.newValue, change.action, req.user?.name || req.user?.username || 'System']
        );
      }
    }
    await persistClient.query(`INSERT INTO crm_audit_events(actor_agent_id,actor_name,action,entity,changed_keys,record_counts) VALUES($1,$2,'STATE_SYNC','crm_state',$3::jsonb,$4::jsonb)`, [req.user.agent_id,req.user.name,JSON.stringify(changedKeys),JSON.stringify(recordCounts)]);
    await persistClient.query('COMMIT');
  } catch (persistError) { await persistClient.query('ROLLBACK'); throw persistError; }
  finally { persistClient.release(); }
  // Keep account credentials in the dedicated PostgreSQL agents table, not only in the CRM document.
  if ((isAdminUser(req.user) || (isManagerUser(req.user) && tabs.includes('agents'))) && Array.isArray(incoming.agents)) {
    const submittedAgents = isAdminUser(req.user)
      ? incoming.agents
      : incoming.agents.filter(agent => isAssignableRole(agent?.role, existing));
    for (const a of submittedAgents) {
      if (!isAdminUser(req.user)) {
        const protectedAccount = await pool.query('SELECT role FROM agents WHERE agent_id=$1', [a.agent_id]);
        if (protectedAccount.rowCount && isPrivilegedAgentRole(protectedAccount.rows[0].role)) continue;
      }
      // Agent records returned by the API intentionally have blank passwords.
      // Do not skip role/profile updates just because the password is not present.
      if (!a.agent_id || !a.username || !a.name || !a.role) continue;
      const existingAgent = await pool.query(
        'SELECT password,status,email,username,zitadel_user_id,role FROM agents WHERE agent_id=$1',
        [a.agent_id]
      );
      if (!existingAgent.rowCount) continue;
      const storedRole = existingAgent.rows[0]?.role;
      if (normalizedRole(a.role)==='super admin' && normalizedRole(storedRole)!=='super admin') continue;
      if (normalizedRole(a.role)==='admin' && !isSuperAdminUser(req.user) && normalizedRole(storedRole)!=='admin') continue;
      if (normalizedRole(storedRole)==='super admin' && !isSuperAdminUser(req.user)) continue;
      // Browser state may update existing access assignments, but only ZITADEL
      // provisioning is allowed to create a new CRM agent account.
      if (!existingAgent.rowCount) continue;
      const passwordHash = existingAgent.rows[0].password;
      const identityEmail = existingAgent.rows[0].email;
      const identityUsername = existingAgent.rows[0].username;
      const submittedStatus = isAdminUser(req.user)
        ? (a.status === 'Active' ? 'Active' : 'Inactive')
        : (existingAgent.rowCount ? existingAgent.rows[0].status || 'Inactive' : 'Inactive');
      await pool.query(`INSERT INTO agents(agent_id,name,address,phone,email,status,role,username,password,date_started,avatar_url)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
        ON CONFLICT(agent_id) DO UPDATE SET
          name=EXCLUDED.name,
          address=EXCLUDED.address,
          phone=EXCLUDED.phone,
          email=EXCLUDED.email,
          status=EXCLUDED.status,
          role=EXCLUDED.role,
          username=EXCLUDED.username,
          password=CASE WHEN EXCLUDED.password IS NOT NULL AND EXCLUDED.password<>'' THEN EXCLUDED.password ELSE agents.password END,
          date_started=EXCLUDED.date_started,
          avatar_url=COALESCE(EXCLUDED.avatar_url,agents.avatar_url)`,
        [a.agent_id,a.name,a.address||null,a.phone||null,identityEmail,submittedStatus,a.role,identityUsername,passwordHash,a.date_started||new Date().toISOString(),a.avatar_url||null]);
    }
    // Keep BIGSERIAL aligned with the highest sequential ID. Older CRM builds
    // stored Date.now() timestamps as agent IDs; exclude those legacy values.
    await pool.query(`SELECT setval(
      pg_get_serial_sequence('agents', 'agent_id')::regclass,
      GREATEST(COALESCE((SELECT MAX(agent_id) FROM agents WHERE agent_id < 1000000000000), 1), 1),
      true
    )`);
  }
  res.set('Cache-Control','no-store');
  res.json({ok:true,updatedAt:committedUpdatedAt,updated_at:committedUpdatedAt});
});
app.put('/api/me',auth,async(req,res)=>{
  const name=String(req.body?.name||'').trim();
  const phone=String(req.body?.phone||'').trim() || null;
  const address=String(req.body?.address||'').trim() || null;
  const avatarUrl = req.body?.avatar_url == null ? undefined : String(req.body.avatar_url);
  if(!name) return res.status(400).json({error:'Full name is required.'});
  const {rows}=await pool.query('SELECT zitadel_user_id,avatar_url FROM agents WHERE agent_id=$1',[req.user.agent_id]);
  if(!rows[0]) return res.status(404).json({error:'Account not found.'});
  if (avatarUrl !== undefined && avatarUrl) {
    const isUploadedImage = /^data:image\/(png|jpeg|webp|gif);base64,/.test(avatarUrl) && avatarUrl.length <= 2800000;
    let isExistingZitadelPicture = false;
    if (rows[0].zitadel_user_id && avatarUrl === rows[0].avatar_url) {
      try { const parsed = new URL(avatarUrl); isExistingZitadelPicture = parsed.protocol === 'https:' && avatarUrl.length <= 2048; } catch { /* Not a URL. */ }
    }
    if (!isUploadedImage && !isExistingZitadelPicture) return res.status(400).json({error:'Avatar must be an uploaded PNG, JPEG, WEBP or GIF image under 2 MB, or your existing ZITADEL profile picture.'});
  }
  const updated=await pool.query(`UPDATE agents SET name=$1,phone=$2,address=$3,avatar_url=COALESCE($4,avatar_url)
    WHERE agent_id=$5 RETURNING agent_id,name,address,phone,email,status,role,username,date_started,avatar_url,zitadel_user_id`,
    [name,phone,address,avatarUrl,req.user.agent_id]);
  const user={...updated.rows[0],auth_provider:updated.rows[0].zitadel_user_id?'zitadel':'local'};
  delete user.zitadel_user_id;
  const state=await getState();
  if(state && Array.isArray(state.agents)) {
    state.agents=state.agents.map(a=>Number(a.agent_id)===Number(user.agent_id)?{...a,...user}:a);
    await pool.query('UPDATE crm_state SET state=$1::jsonb,updated_at=now() WHERE id=1',[JSON.stringify(state)]);
  }
  res.json({user});
});
app.get('/api/admin/truncate-eligibility',auth,async(req,res)=>{
  if(!isAdminUser(req.user)) return res.status(403).json({error:'Administrator access required.'});
  const result=await pool.query(`SELECT GREATEST(0,CEIL(300-EXTRACT(EPOCH FROM (now()-MAX(downloaded_at))))::int) AS remaining_seconds FROM crm_backup_exports WHERE admin_agent_id=$1 AND downloaded_at IS NOT NULL AND consumed_at IS NULL AND downloaded_at > now()-interval '5 minutes'`,[req.user.agent_id]);
  const remainingSeconds=Number(result.rows[0]?.remaining_seconds||0);
  res.json({eligible:remainingSeconds>0,remainingSeconds});
});
app.post('/api/admin/confirm-backup-export',auth,async(req,res)=>{
  if(!isAdminUser(req.user)) return res.status(403).json({error:'Administrator access required.'});
  const exportId=String(req.body?.exportId||'');
  if(!/^[0-9a-f-]{36}$/i.test(exportId)) return res.status(400).json({error:'Invalid backup export reference.'});
  const result=await pool.query(`UPDATE crm_backup_exports SET downloaded_at=now() WHERE export_id=$1 AND admin_agent_id=$2 AND downloaded_at IS NULL AND consumed_at IS NULL RETURNING export_id`,[exportId,req.user.agent_id]);
  if(!result.rowCount) return res.status(409).json({error:'Backup export could not be confirmed. Export the CRM data again.'});
  res.json({ok:true});
});
app.post('/api/admin/clear-operational-data',auth,async(req,res)=>{
  if(!isAdminUser(req.user)) return res.status(403).json({error:'Administrator access required.'});
  if(req.body?.confirmation!=='CLEAR CRM DATA') return res.status(400).json({error:'Confirmation phrase did not match.'});
  const client=await pool.connect();
  try {
    await client.query('BEGIN');
    const backup=await client.query(`SELECT export_id FROM crm_backup_exports WHERE admin_agent_id=$1 AND downloaded_at IS NOT NULL AND consumed_at IS NULL AND downloaded_at > now()-interval '5 minutes' ORDER BY downloaded_at DESC LIMIT 1 FOR UPDATE`,[req.user.agent_id]);
    if(!backup.rowCount){await client.query('ROLLBACK');return res.status(409).json({error:'Export CRM Data (.SQL) successfully before truncating operational data.'});}
    const result=await client.query('SELECT state FROM crm_state WHERE id=1 FOR UPDATE');
    const state=result.rows[0]?.state || {};
    // Keep agent accounts, role-to-table restrictions, branding and workflow lookup lists.
    // Clear operational records and market pricing master data to provide a genuinely clean workspace.
    for(const key of ['marketPrices','farmRegistries','contactPeople','opportunities','orders','followUpOrders','invoices','deliveries','revenues','histories']) state[key]=[];
    state.overviewVisibility={};
    await client.query('INSERT INTO crm_state(id,state,updated_at) VALUES(1,$1::jsonb,now()) ON CONFLICT(id) DO UPDATE SET state=EXCLUDED.state,updated_at=now()',[JSON.stringify(state)]);
    await refreshStateRecordMirror(client,state);
    await syncRelationalCollections(client,state);
    await client.query(`INSERT INTO crm_audit_events(actor_agent_id,actor_name,action,entity,changed_keys,record_counts)
      VALUES($1,$2,'CLEAR_OPERATIONAL_DATA','crm_state',$3::jsonb,$4::jsonb)`,
      [req.user.agent_id,req.user.name,JSON.stringify(['marketPrices','farmRegistries','contactPeople','opportunities','orders','followUpOrders','invoices','deliveries','revenues','histories']),JSON.stringify({orders:0,invoices:0,deliveries:0,revenues:0})]);
    await client.query('UPDATE crm_backup_exports SET consumed_at=now() WHERE export_id=$1',[backup.rows[0].export_id]);
    await client.query('COMMIT');
    res.json({ok:true,message:'CRM tables cleared. Agent accounts, role restrictions and essential application configuration were preserved.'});
  } catch(error) {
    await client.query('ROLLBACK');
    console.error('CRM data clear failed:',error);
    res.status(500).json({error:'Unable to clear CRM data.'});
  } finally { client.release(); }
});
app.post('/api/auth/logout',auth,async(req,res)=>{
  try {
    const payload=JSON.parse(Buffer.from(req.token.split('.')[0],'base64url').toString());
    const session=await pool.query('SELECT id_token FROM crm_sessions WHERE token_id=$1',[payload.jti]);
    await pool.query('DELETE FROM crm_sessions WHERE token_id=$1',[payload.jti]);
    res.setHeader('Set-Cookie', `crm_session=; ${cookieOptions(0)}`);
    let logoutUrl = null;
    if (session.rows[0]?.id_token) {
      const metadata = await getOidcMetadata();
      if (metadata.end_session_endpoint) {
        const url = new URL(metadata.end_session_endpoint);
        url.searchParams.set('id_token_hint', session.rows[0].id_token);
        url.searchParams.set('post_logout_redirect_uri', process.env.ZITADEL_POST_LOGOUT_URI || process.env.CRM_PUBLIC_URL || 'https://crm.mesina.farm');
        url.searchParams.set('client_id', process.env.ZITADEL_CLIENT_ID);
        // Preserve the registered redirect URI and use OIDC state to show the
        // signed-out page rather than automatically starting another login.
        url.searchParams.set('state', 'crm_logged_out');
        logoutUrl = url.toString();
      }
    }
    res.json({ok:true,logoutUrl});
  } catch (error) { console.error('Logout failed:',error.message); res.json({ok:true,logoutUrl:null}); }
});

const __dirname=path.dirname(fileURLToPath(import.meta.url));
const dist=path.join(__dirname,'dist');
app.use(express.static(dist,{index:false, maxAge:'1h'}));
app.get('*',(req,res)=>{ if(req.path.startsWith('/api/')) return res.status(404).json({error:'Not found'}); res.sendFile(path.join(dist,'index.html')); });
init().then(()=>{app.listen(port,'0.0.0.0',()=>console.log(`Farm CRM v2.11.9 listening on ${port}`)); runAutomations().catch(console.error); setInterval(()=>runAutomations().catch(console.error),60000);}).catch(err=>{console.error('Startup failed:',err);process.exit(1)});
