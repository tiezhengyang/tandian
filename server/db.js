const { DatabaseSync } = require('node:sqlite');
const { join } = require('node:path');
const { dataDir } = require('./config');

const db = new DatabaseSync(join(dataDir, 'studio.sqlite'));
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA busy_timeout = 5000;
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS assets (
    id TEXT PRIMARY KEY, owner TEXT NOT NULL, created INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS jobs (
    id TEXT PRIMARY KEY, owner TEXT NOT NULL, request TEXT NOT NULL, input TEXT NOT NULL,
    state TEXT NOT NULL, error TEXT, created INTEGER NOT NULL, updated INTEGER NOT NULL,
    provider_id TEXT, deleted_at INTEGER, UNIQUE(owner, request)
  );
  CREATE INDEX IF NOT EXISTS jobs_owner_recent ON jobs(owner, created DESC);
  CREATE INDEX IF NOT EXISTS jobs_state ON jobs(state, created);
  CREATE TABLE IF NOT EXISTS stores (
    owner TEXT PRIMARY KEY, name TEXT NOT NULL, address TEXT NOT NULL, intro TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS products (
    id TEXT PRIMARY KEY, owner TEXT NOT NULL, name TEXT NOT NULL, detail TEXT NOT NULL,
    photos TEXT NOT NULL, created INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS products_owner ON products(owner, created DESC);
  CREATE TABLE IF NOT EXISTS studio_drafts (
    owner TEXT PRIMARY KEY, product TEXT NOT NULL DEFAULT '', avatar TEXT NOT NULL DEFAULT '',
    language TEXT NOT NULL DEFAULT 'zh', idea TEXT NOT NULL DEFAULT '', lines TEXT NOT NULL DEFAULT '[]',
    excluded_assets TEXT NOT NULL DEFAULT '[]'
  );
  CREATE TABLE IF NOT EXISTS checkout_orders (
    id TEXT PRIMARY KEY, owner TEXT NOT NULL, input TEXT NOT NULL,
    amount INTEGER NOT NULL, expires INTEGER NOT NULL, created INTEGER
  );
  CREATE TABLE IF NOT EXISTS studio_settings (
    owner TEXT PRIMARY KEY, template TEXT NOT NULL,
    voice TEXT NOT NULL, accent TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS saved_avatars (
    owner TEXT NOT NULL, avatar TEXT NOT NULL, PRIMARY KEY(owner, avatar)
  );
  CREATE TABLE IF NOT EXISTS avatar_profiles (
    owner TEXT NOT NULL, avatar TEXT NOT NULL,
    name TEXT NOT NULL DEFAULT '', description TEXT NOT NULL DEFAULT '',
    PRIMARY KEY(owner, avatar)
  );
  CREATE TABLE IF NOT EXISTS saved_templates (
    owner TEXT NOT NULL, template TEXT NOT NULL, PRIMARY KEY(owner, template)
  );
  CREATE TABLE IF NOT EXISTS image_requests (
    id TEXT PRIMARY KEY, owner TEXT NOT NULL, kind TEXT NOT NULL, created INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS image_requests_owner ON image_requests(owner, created);
`);
if (!db.prepare('PRAGMA table_info(jobs)').all().some(column => column.name === 'deleted_at')) {
  db.exec('ALTER TABLE jobs ADD COLUMN deleted_at INTEGER');
}
if (!db.prepare('PRAGMA table_info(checkout_orders)').all().some(column => column.name === 'created')) {
  db.exec('ALTER TABLE checkout_orders ADD COLUMN created INTEGER');
}
if (!db.prepare('PRAGMA table_info(assets)').all().some(column => column.name === 'kind')) {
  db.exec("ALTER TABLE assets ADD COLUMN kind TEXT NOT NULL DEFAULT 'legacy'");
}
if (!db.prepare('PRAGMA table_info(assets)').all().some(column => column.name === 'generated')) {
  db.exec('ALTER TABLE assets ADD COLUMN generated INTEGER NOT NULL DEFAULT 0');
}
if (!db.prepare('PRAGMA table_info(studio_drafts)').all().some(column => column.name === 'excluded_assets')) {
  db.exec("ALTER TABLE studio_drafts ADD COLUMN excluded_assets TEXT NOT NULL DEFAULT '[]'");
}
const imageColumns = db.prepare('PRAGMA table_info(image_requests)').all();
for (const [name, type] of [['state', "TEXT NOT NULL DEFAULT 'FAILED'"], ['error', 'TEXT'], ['provider_task', 'TEXT'], ['request', 'TEXT'], ['fingerprint', 'TEXT']]) {
  if (!imageColumns.some(column => column.name === name)) db.exec('ALTER TABLE image_requests ADD COLUMN ' + name + ' ' + type);
}
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS image_requests_owner_key ON image_requests(owner, request) WHERE request IS NOT NULL');

let txDepth = 0;
function transaction(action) {
  const nested = txDepth > 0;
  const sp = nested ? `sp_${txDepth}` : '';
  let begun = false;
  if (nested) db.exec(`SAVEPOINT ${sp}`);
  else db.exec('BEGIN IMMEDIATE');
  begun = true;
  txDepth += 1;
  try {
    const result = action();
    if (nested) db.exec(`RELEASE SAVEPOINT ${sp}`);
    else db.exec('COMMIT');
    return result;
  } catch (error) {
    if (begun) {
      try {
        if (nested) {
          db.exec(`ROLLBACK TO SAVEPOINT ${sp}`);
          db.exec(`RELEASE SAVEPOINT ${sp}`);
        } else {
          db.exec('ROLLBACK');
        }
      } catch {}
    }
    throw error;
  } finally {
    if (begun) txDepth -= 1;
  }
}

function setState(id, state, error = null) {
  return db.prepare("UPDATE jobs SET state=?, error=?, updated=? WHERE id=? AND state NOT IN ('READY','FAILED')").run(state, error, Date.now(), id).changes > 0;
}

module.exports = { db, transaction, setState };
