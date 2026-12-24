import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, rmdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { openStore } from '../src/store.js'
import { projectSectionSchema } from '../src/project-section-store.js'

function temporaryDatabase(t) {
  const folder = mkdtempSync(join(tmpdir(), 'kronicle-migration-'))
  const path = join(folder, 'workspace.sqlite')
  t.after(() => {
    rmSync(`${path}-wal`, { force: true })
    rmSync(`${path}-shm`, { force: true })
    rmSync(path, { force: true })
    rmdirSync(folder)
  })
  return path
}

test('migrations preserve existing accounts, projects and memberships and add persistent project pages', (t) => {
  const path = temporaryDatabase(t)

  const previous = new DatabaseSync(path)
  try {
    previous.exec(`
      CREATE TABLE users (
        id TEXT PRIMARY KEY, email TEXT NOT NULL, name TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('admin', 'producer', 'writer'))
      );
      CREATE INDEX users_email ON users(email);
      CREATE TABLE projects (
        id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES users(id),
        title TEXT NOT NULL, description TEXT NOT NULL, format TEXT NOT NULL,
        status TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE project_members (
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id),
        PRIMARY KEY (project_id, user_id)
      );
      INSERT INTO users VALUES
        ('owner', 'owner@example.test', 'Owner', 'admin'),
        ('member', 'member@example.test', 'Member', 'writer');
      INSERT INTO projects VALUES
        ('project', 'owner', 'Original title', '', 'Feature film', 'Development', '2026-01-01', '2026-01-01');
      INSERT INTO project_members VALUES ('project', 'member');
    `)
  } finally {
    previous.close()
  }

  const migrated = openStore(path)
  try {
    assert.equal(migrated.upsertUser('owner', 'owner@example.test', 'Owner').role, 'admin')
    assert.equal(migrated.getUser('member').role, 'writer')
    assert.equal(migrated.upsertUser('new', 'new@example.test', 'New user').role, 'user')
    assert.equal(migrated.getProject('project', 'member').title, 'Original title')
    assert.deepEqual(migrated.listMembers('project').map(({ id }) => id), ['member'])
    assert.deepEqual(migrated.listScripts('project'), [])
    migrated.createScript('project', 'owner', { name: 'First draft', content: 'Draft text', scriptNumber: 1 })
    assert.throws(() => migrated.createScript('missing-project', 'owner', {
      name: 'Orphaned draft', content: 'Draft text', scriptNumber: 1,
    }), /FOREIGN KEY constraint failed/)
  } finally {
    migrated.close()
  }

  const reopened = openStore(path)
  try {
    assert.deepEqual(reopened.listScripts('project').map(({ name }) => name), ['First draft'])
  } finally {
    reopened.close()
  }
})

test('existing script titles and summaries migrate to names and content', (t) => {
  const path = temporaryDatabase(t)
  const old = new DatabaseSync(path)
  const date = '2026-01-01T00:00:00.000Z'
  const project = { id: 'project-v2' }
  try {
    old.exec(`
      CREATE TABLE users (
        id TEXT PRIMARY KEY, email TEXT NOT NULL, name TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin', 'producer', 'writer'))
      );
      CREATE INDEX users_email ON users(email);
      CREATE TABLE projects (
        id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES users(id),
        title TEXT NOT NULL, description TEXT NOT NULL, format TEXT NOT NULL,
        status TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE project_members (
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id),
        PRIMARY KEY (project_id, user_id)
      );
      ${projectSectionSchema}
      PRAGMA user_version = 2;
    `)
    old.prepare('INSERT INTO users VALUES (?, ?, ?, ?)').run('owner', 'owner@example.test', 'Owner', 'writer')
    old.prepare('INSERT INTO projects VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
      project.id, 'owner', 'Project', '', 'Feature film', 'Development', date, date,
    )
    const insert = old.prepare('INSERT INTO project_scripts VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    insert.run(
      'next-script', project.id, 'owner', 'Later title', 'Later summary', 'approved', '2026-01-02T00:00:00.000Z', date,
    )
    insert.run(
      'legacy-script', project.id, 'owner', 'Legacy title', 'Summary text', 'in_review', date, date,
    )
    old.prepare('INSERT INTO project_assets VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
      'legacy-asset', project.id, 'owner', 'Old link', 'audio', 'https://example.test/reference.wav', date, date,
    )
  } finally {
    old.close()
  }

  const migrated = openStore(path)
  try {
    assert.deepEqual({ ...migrated.getScript(project.id, 'legacy-script') }, {
      id: 'legacy-script', name: 'Legacy title', content: 'Summary text', projectId: project.id,
      createdBy: 'owner', createdAt: date, updatedAt: date, scriptNumber: '1',
    })
    assert.deepEqual(migrated.listScripts(project.id).map(({ id, scriptNumber }) => [id, scriptNumber]), [
      ['legacy-script', '1'], ['next-script', '2'],
    ])
    assert.deepEqual(migrated.listAssets(project.id), [])
  } finally {
    migrated.close()
  }

  const archive = new DatabaseSync(path, { readOnly: true })
  try {
    assert.equal(archive.prepare('SELECT source_url FROM legacy_project_asset_links WHERE id = ?').get('legacy-asset').source_url,
      'https://example.test/reference.wav')
  } finally {
    archive.close()
  }
})

test('v37 role migration preserves user IDs, project ownership and membership and allows researcher', (t) => {
  const path = temporaryDatabase(t)
  const store = openStore(path)
  store.upsertUser('owner','owner@example.test','Owner')
  store.upsertUser('member','member@example.test','Member')
  store.setRole('owner','admin')
  store.close()
  const old = new DatabaseSync(path)
  old.exec(`PRAGMA foreign_keys=OFF;
    CREATE TABLE users_v37 (id TEXT PRIMARY KEY,email TEXT NOT NULL,name TEXT NOT NULL,role TEXT NOT NULL DEFAULT 'user' CHECK(role IN ('user','admin','producer','writer')));
    INSERT INTO users_v37 SELECT id,email,name,role FROM users;
    DROP TABLE users;
    ALTER TABLE users_v37 RENAME TO users;
    CREATE INDEX users_email ON users(email);
    INSERT INTO projects(id,owner_id,title,description,format,status,created_at,updated_at)
      VALUES('research-project','owner','Preserved','','Series','Development','2026-12-24','2026-12-24');
    INSERT INTO project_members(project_id,user_id) VALUES('research-project','member');
    PRAGMA user_version=37;`)
  old.close()
  const migrated=openStore(path)
  try {
    assert.equal(migrated.getUser('owner').role,'admin')
    assert.equal(migrated.setRole('member','researcher').role,'researcher')
    assert.equal(migrated.getProject('research-project','member').title,'Preserved')
    assert.equal(migrated.listMembers('research-project')[0].id,'member')
    assert.throws(()=>migrated.setRole('member','made-up-role'),/CHECK constraint/)
  } finally { migrated.close() }
  const disk=new DatabaseSync(path)
  assert.equal(disk.prepare('PRAGMA user_version').get().user_version,38)
  assert.deepEqual(disk.prepare('PRAGMA foreign_key_check').all(),[])
  disk.close()
})
