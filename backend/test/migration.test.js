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
