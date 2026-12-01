const { DatabaseSync } = require('node:sqlite');
const { join } = require('node:path');
const { dataDir } = require('./config');

const db = new DatabaseSync(join(dataDir, 'studio.sqlite'));
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS assets (
    id TEXT PRIMARY KEY, owner TEXT NOT NULL, created INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS jobs (
    id TEXT PRIMARY KEY, owner TEXT NOT NULL, request TEXT NOT NULL, input TEXT NOT NULL,
    state TEXT NOT NULL, error TEXT, created INTEGER NOT NULL, updated INTEGER NOT NULL,
    provider_id TEXT, UNIQUE(owner, request)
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
    language TEXT NOT NULL DEFAULT 'zh', idea TEXT NOT NULL DEFAULT '', lines TEXT NOT NULL DEFAULT '[]'
  );
  CREATE TABLE IF NOT EXISTS checkout_orders (
    id TEXT PRIMARY KEY, owner TEXT NOT NULL, input TEXT NOT NULL,
    amount INTEGER NOT NULL, expires INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS studio_settings (
    owner TEXT PRIMARY KEY, template TEXT NOT NULL,
    voice TEXT NOT NULL, accent TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS saved_avatars (
    owner TEXT NOT NULL, avatar TEXT NOT NULL, PRIMARY KEY(owner, avatar)
  );
  CREATE TABLE IF NOT EXISTS image_requests (
    id TEXT PRIMARY KEY, owner TEXT NOT NULL, kind TEXT NOT NULL, created INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS image_requests_owner ON image_requests(owner, created);
`);
if (!db.prepare('PRAGMA table_info(assets)').all().some(column => column.name === 'kind')) {
  db.exec("ALTER TABLE assets ADD COLUMN kind TEXT NOT NULL DEFAULT 'legacy'");
}
if (!db.prepare('PRAGMA table_info(assets)').all().some(column => column.name === 'generated')) {
  db.exec('ALTER TABLE assets ADD COLUMN generated INTEGER NOT NULL DEFAULT 0');
}
const imageColumns = db.prepare('PRAGMA table_info(image_requests)').all();
for (const [name, type] of [['state', "TEXT NOT NULL DEFAULT 'FAILED'"], ['error', 'TEXT']]) {
  if (!imageColumns.some(column => column.name === name)) db.exec('ALTER TABLE image_requests ADD COLUMN ' + name + ' ' + type);
}

function transaction(action) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = action();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function setState(id, state, error = null) {
  db.prepare('UPDATE jobs SET state=?, error=?, updated=? WHERE id=?').run(state, error, Date.now(), id);
}

module.exports = { db, transaction, setState };
