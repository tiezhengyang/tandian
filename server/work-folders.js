const { randomUUID } = require('node:crypto');
function createWorkFolders(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS work_folders (
    owner TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL,
    PRIMARY KEY(owner,id), UNIQUE(owner,name));
    CREATE TABLE IF NOT EXISTS work_assignments (
    owner TEXT NOT NULL, job TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    folder TEXT NOT NULL, PRIMARY KEY(owner,job), FOREIGN KEY(owner,folder) REFERENCES work_folders(owner,id) ON DELETE CASCADE);`);
  const owns = db.prepare('SELECT id FROM work_folders WHERE owner=? AND id=?');
  const unset = db.prepare('DELETE FROM work_assignments WHERE owner=? AND job=?');
  return {
    list: owner => db.prepare('SELECT id,name FROM work_folders WHERE owner=? ORDER BY name,id').all(owner),
    create(owner, value) {
      const name = typeof value === 'string' ? value.trim().normalize('NFKC') : '';
      if (!name || name.length > 24 || ['全部','未分类'].includes(name) || this.list(owner).length >= 50) return null;
      const id = randomUUID();
      return db.prepare('INSERT OR IGNORE INTO work_folders VALUES (?,?,?)').run(owner,id,name).changes ? { id,name } : null;
    },
    remove(owner,id) {
      db.prepare('DELETE FROM work_assignments WHERE owner=? AND folder=?').run(owner,id);
      return !!db.prepare('DELETE FROM work_folders WHERE owner=? AND id=?').run(owner,id).changes;
    },
    folderOf: (owner,job) => db.prepare(`SELECT a.folder FROM work_assignments a
      JOIN jobs j ON j.owner=a.owner AND j.id=a.job WHERE a.owner=? AND a.job=? AND j.deleted_at IS NULL`).get(owner,job)?.folder ?? null,
    assign(owner,job,folder) {
      if (!db.prepare('SELECT 1 FROM jobs WHERE owner=? AND id=? AND deleted_at IS NULL').get(owner,job) || (folder !== null && (typeof folder !== 'string' || !owns.get(owner,folder)))) return false;
      if (folder === null) unset.run(owner,job);
      else db.prepare('INSERT INTO work_assignments VALUES (?,?,?) ON CONFLICT(owner,job) DO UPDATE SET folder=excluded.folder').run(owner,job,folder);
      return true;
    },
  };
}
module.exports = { createWorkFolders };
