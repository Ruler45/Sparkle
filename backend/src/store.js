import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { assetImageOptionsSchema, assetImageViewSchema, assetVariantsSchema, createAssetStore, flexibleImageAspectSchema, imageAssetSchema, scriptAssetSchema } from './asset-store.js'
import { canAccessProjectType, canEditProject } from './project-access.js'
import { createProjectSectionStore, projectSectionSchema } from './project-section-store.js'
import { createProductionAgentStore, productionAgentSchema } from './production-agent-store.js'
import { createCreativePlanStore, creativeDecisionSchema, creativePlanSchema } from './creative-plan-store.js'
import { createScriptStore, scriptNumberSchema, scriptSchema } from './script-store.js'
import { createStoryboardTableStore, storyboardTableSchema } from './storyboard-table-store.js'
import { createStoryboardStore, storyboardSchema } from './storyboard-store.js'
import { createVideoWorkspaceStore, videoWorkspaceSchema } from './video-workspace-store.js'
import { baseVideoModel as defaultVideoModel } from './video-panels.js'
import { defaultImageModel } from './asset-generation.js'
import { defaultDirectorsHandbookId, defaultVisualHandbookId } from './handbooks.js'

const userColumns = `
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin', 'producer', 'writer'))
`

function migrate(db, version, apply) {
  const readVersion = db.prepare('PRAGMA user_version')
  if (readVersion.get().user_version >= version) return

  try {
    db.exec('BEGIN IMMEDIATE')
    if (readVersion.get().user_version < version) {
      apply()
      db.exec(`PRAGMA user_version = ${version}`)
    }
    db.exec('COMMIT')
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK')
    throw error
  }
}

function migrateUsers(db) {
  if (db.prepare('PRAGMA user_version').get().user_version >= 1) return
  db.exec('PRAGMA foreign_keys = OFF')
  try {
    migrate(db, 1, () => {
      const hasUsers = db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'users'").get()
      if (hasUsers) {
        db.exec(`
          CREATE TABLE users_new (${userColumns});
          INSERT INTO users_new (id, email, name, role) SELECT id, email, name, role FROM users;
          DROP TABLE users;
          ALTER TABLE users_new RENAME TO users;
          CREATE INDEX users_email ON users(email);
        `)
        if (db.prepare('PRAGMA foreign_key_check').get()) {
          throw new Error('Could not migrate users because the workspace has invalid references.')
        }
      } else {
        db.exec(`CREATE TABLE users (${userColumns})`)
      }
    })
  } finally {
    db.exec('PRAGMA foreign_keys = ON')
  }
}

export function openWorkspaceStore() {
  const path = resolve(process.env.DATABASE_PATH || './data/kronicle.sqlite')
  mkdirSync(dirname(path), { recursive: true })
  return openStore(path)
}

export function openStore(path) {
  const db = new DatabaseSync(path)
  db.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
  `)
  migrateUsers(db)
  db.exec(`
    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL REFERENCES users(id),
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      format TEXT NOT NULL,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS project_members (
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id),
      PRIMARY KEY (project_id, user_id)
    );

    CREATE INDEX IF NOT EXISTS users_email ON users(email);
    CREATE INDEX IF NOT EXISTS projects_owner ON projects(owner_id);
    CREATE INDEX IF NOT EXISTS project_members_user ON project_members(user_id);
  `)
  migrate(db, 2, () => db.exec(projectSectionSchema))
  migrate(db, 3, () => db.exec(scriptSchema))
  migrate(db, 4, () => db.exec(scriptNumberSchema))
  migrate(db, 5, () => db.exec(imageAssetSchema))
  migrate(db, 6, () => db.exec(scriptAssetSchema))
  migrate(db, 7, () => {
    db.exec(assetImageViewSchema)
    const existingImages = db.prepare(`
      SELECT id, image_url AS imageUrl, image_provider AS imageProvider,
        image_storage_key AS imageStorageKey, created_at AS createdAt
      FROM project_assets WHERE image_url IS NOT NULL
    `).all()
    const insertImage = db.prepare(`
      INSERT INTO project_asset_images
        (id, asset_id, view_key, view_label, image_url, image_provider, image_storage_key, aspect_ratio, created_at)
      VALUES (?, ?, 'original', 'Original image', ?, ?, ?, 'unknown', ?)
    `)
    for (const image of existingImages) {
      insertImage.run(randomUUID(), image.id, image.imageUrl, image.imageProvider, image.imageStorageKey, image.createdAt)
    }
  })
  migrate(db, 8, () => db.exec(assetImageOptionsSchema))
  migrate(db, 9, () => db.exec(assetVariantsSchema))
  migrate(db, 10, () => db.exec(productionAgentSchema))
  migrate(db, 11, () => db.exec(flexibleImageAspectSchema))
  migrate(db, 12, () => db.exec(creativePlanSchema))
  migrate(db, 13, () => db.exec(creativeDecisionSchema))
  migrate(db, 14, () => db.exec(`
    CREATE TABLE production_script_variants (
      script_id TEXT NOT NULL REFERENCES project_scripts(id) ON DELETE CASCADE,
      variant_id TEXT NOT NULL REFERENCES project_assets(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      PRIMARY KEY (script_id, variant_id)
    );
    CREATE INDEX production_script_variants_by_variant ON production_script_variants(variant_id);
  `))
  migrate(db, 15, () => db.exec(storyboardTableSchema))
  migrate(db, 16, () => db.exec(storyboardSchema))
  migrate(db, 17, () => db.exec(videoWorkspaceSchema))
  migrate(db, 18, () => db.exec(`
    ALTER TABLE projects ADD COLUMN base_video_model TEXT;
    CREATE TRIGGER projects_base_video_model_immutable
      BEFORE UPDATE OF base_video_model ON projects
      WHEN OLD.base_video_model IS NOT NULL AND NEW.base_video_model IS NOT OLD.base_video_model
    BEGIN
      SELECT RAISE(ABORT, 'The project base video model is locked');
    END;
  `))
  migrate(db, 19, () => db.prepare('UPDATE projects SET base_video_model = ? WHERE base_video_model IS NULL').run('seedance-2.0'))
  migrate(db, 20, () => db.exec('ALTER TABLE production_video_panels ADD COLUMN render_model TEXT'))
  migrate(db, 21, () => db.exec(`
    ALTER TABLE projects ADD COLUMN video_aspect_ratio TEXT NOT NULL DEFAULT '9:16';
    ALTER TABLE production_video_panels ADD COLUMN render_duration INTEGER;
    ALTER TABLE production_video_panels ADD COLUMN render_resolution TEXT NOT NULL DEFAULT '720p';
    ALTER TABLE production_video_panels ADD COLUMN render_audio INTEGER NOT NULL DEFAULT 1 CHECK (render_audio IN (0, 1));
  `))
  migrate(db, 22, () => db.exec(`
    ALTER TABLE projects ADD COLUMN visual_handbook_id TEXT NOT NULL DEFAULT 'us-drama';
    ALTER TABLE projects ADD COLUMN visual_handbook TEXT NOT NULL DEFAULT '';
    ALTER TABLE projects ADD COLUMN directors_handbook_id TEXT NOT NULL DEFAULT 'classical-drama';
    ALTER TABLE projects ADD COLUMN directors_handbook TEXT NOT NULL DEFAULT '';
  `))
  migrate(db, 23, () => db.exec(`
    ALTER TABLE production_video_takes ADD COLUMN is_selected INTEGER NOT NULL DEFAULT 0 CHECK (is_selected IN (0, 1));
  `))
  migrate(db, 24, () => db.exec(`
    ALTER TABLE production_storyboard_tables ADD COLUMN audit TEXT;
  `))
  migrate(db, 25, () => db.exec(`
    CREATE TABLE IF NOT EXISTS handbooks (
      id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('visual', 'director')),
      name TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      instructions TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (kind, id)
    );
  `))

  migrate(db, 26, () => {
    db.exec("ALTER TABLE projects ADD COLUMN type TEXT NOT NULL DEFAULT 'video-production' CHECK (type IN ('independent', 'video-production', 'complete'))")
    const table = db.prepare("SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = 'production_video_takes'").get()
    const indexes = db.prepare("SELECT sql FROM sqlite_schema WHERE type = 'index' AND tbl_name = 'production_video_takes' AND sql IS NOT NULL").all()
    db.exec('ALTER TABLE production_video_takes RENAME TO old_video_takes')
    db.exec(table.sql.replace('script_id TEXT NOT NULL', 'script_id TEXT'))
    db.exec('INSERT INTO production_video_takes SELECT * FROM old_video_takes')
    db.exec('DROP TABLE old_video_takes')
    for (const index of indexes) db.exec(index.sql)
  })

  migrate(db, 27, () => db.exec(`
CREATE TABLE independent_uploads (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  media_type TEXT NOT NULL CHECK (media_type IN ('image', 'video', 'audio')),
  name TEXT NOT NULL,
  url TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX independent_uploads_project ON independent_uploads(project_id, created_at);
`))

  migrate(db, 28, () => {
    db.exec('ALTER TABLE projects ADD COLUMN base_image_model TEXT')
    db.prepare('UPDATE projects SET base_image_model = ? WHERE base_image_model IS NULL').run(defaultImageModel.id)
  })

  migrate(db, 29, () => {
    db.exec("ALTER TABLE independent_uploads ADD COLUMN description TEXT NOT NULL DEFAULT ''")
  })

  migrate(db, 30, () => {
    db.exec("ALTER TABLE production_video_panels ADD COLUMN removed_asset_ids TEXT NOT NULL DEFAULT '[]'")
  })

  const projectFields = `
    p.id, p.owner_id AS "ownerId", u.name AS "ownerName",
    p.title, p.description, p.format, p.status, p.type, p.base_video_model AS "baseVideoModel", p.base_image_model AS "baseImageModel", p.video_aspect_ratio AS "videoAspectRatio",
    p.visual_handbook_id AS "visualHandbookId", p.visual_handbook AS "visualHandbook",
    p.directors_handbook_id AS "directorsHandbookId", p.directors_handbook AS "directorsHandbook",
    p.created_at AS "createdAt", p.updated_at AS "updatedAt"
  `
  const upsertUser = db.prepare(`
    INSERT INTO users (id, email, name) VALUES (?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET email = excluded.email, name = excluded.name
    RETURNING *
  `)
  const listProjects = db.prepare(`
    SELECT ${projectFields} FROM projects p JOIN users u ON u.id = p.owner_id
    WHERE p.owner_id = ? OR EXISTS (
      SELECT 1 FROM project_members m WHERE m.project_id = p.id AND m.user_id = ?
    )
    ORDER BY p.updated_at DESC, p.id
  `)
  const getProject = db.prepare(`
    SELECT ${projectFields} FROM projects p JOIN users u ON u.id = p.owner_id
    WHERE p.id = ? AND (p.owner_id = ? OR EXISTS (
      SELECT 1 FROM project_members m WHERE m.project_id = p.id AND m.user_id = ?
    ))
  `)
  const insertProject = db.prepare(`
    INSERT INTO projects (id, owner_id, title, description, format, status, base_video_model, base_image_model, visual_handbook_id, visual_handbook, directors_handbook_id, directors_handbook, created_at, updated_at, type)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)
  const updateProject = db.prepare(`
    UPDATE projects SET title = ?, description = ?, format = ?, status = ?, base_image_model = ?, visual_handbook_id = ?, visual_handbook = ?, directors_handbook_id = ?, directors_handbook = ?, updated_at = ?
    WHERE id = ?
  `)
  const listMembers = db.prepare(`
    SELECT u.id, u.email, u.name FROM project_members m
    JOIN users u ON u.id = m.user_id WHERE m.project_id = ?
    ORDER BY lower(u.name), u.email
  `)
  const addMember = db.prepare(`
    INSERT INTO project_members (project_id, user_id) VALUES (?, ?)
    ON CONFLICT (project_id, user_id) DO NOTHING
  `)
  const removeMember = db.prepare('DELETE FROM project_members WHERE project_id = ? AND user_id = ?')
  const findUsers = db.prepare('SELECT * FROM users WHERE email = ? LIMIT 2')
  const listHandbooksStmt = db.prepare('SELECT id, kind, name, summary, instructions, created_at AS "createdAt", updated_at AS "updatedAt" FROM handbooks ORDER BY created_at ASC, name ASC')
  const upsertHandbookStmt = db.prepare(`
    INSERT INTO handbooks (id, kind, name, summary, instructions, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (kind, id) DO UPDATE SET
      name = excluded.name,
      summary = excluded.summary,
      instructions = excluded.instructions,
      updated_at = excluded.updated_at
    RETURNING id, kind, name, summary, instructions, created_at AS "createdAt", updated_at AS "updatedAt"
  `)
  const listUsers = db.prepare('SELECT * FROM users ORDER BY lower(name), email')
  const getUser = db.prepare('SELECT * FROM users WHERE id = ?')
  const setRole = db.prepare('UPDATE users SET role = ? WHERE id = ? RETURNING *')

  const assets = createAssetStore(db)
  const scripts = createScriptStore(db)
  const productionAgent = createProductionAgentStore(db)
  const storyboardTables = createStoryboardTableStore(db)
  const storyboards = createStoryboardStore(db)
  const listProductionVariants = db.prepare('SELECT variant_id AS id FROM production_script_variants WHERE script_id = ? ORDER BY created_at, variant_id')
  const clearProductionVariants = db.prepare('DELETE FROM production_script_variants WHERE script_id = ?')
  const linkProductionVariant = db.prepare('INSERT OR IGNORE INTO production_script_variants (script_id, variant_id, created_at) VALUES (?, ?, ?)')

  return {
    ...assets,
    ...createProjectSectionStore(db),
    ...productionAgent,
    ...createCreativePlanStore(db),
    ...createVideoWorkspaceStore(db),
    ...scripts,
    getStoryboardTable: storyboardTables.getStoryboardTable,
    saveStoryboardTableAudit: storyboardTables.saveStoryboardTableAudit,
    getStoryboard: storyboards.getStoryboard,
    buildStoryboard(projectId, userId, scriptId, expectedTableRevision, message, { activePlan = null } = {}) {
      db.exec('BEGIN IMMEDIATE')
      try {
        const user = getUser.get(userId)
        const project = getProject.get(projectId, userId, userId)
        if (!user || !project || !canAccessProjectType(project.type, user, activePlan) || !canEditProject(project, user)) return { status: 'access-changed' }

        const script = scripts.getScript(projectId, scriptId)
        const table = storyboardTables.getStoryboardTable(projectId, scriptId)
        if (!script || !table) return { status: 'missing-table' }
        if (table.scriptUpdatedAt !== script.updatedAt) return { status: 'stale-table' }
        if (expectedTableRevision != null && expectedTableRevision !== table.revision) return { status: 'table-changed' }

        const changed = storyboards.saveFromTable(projectId, table)
        const shotCount = table.shots.length
        const reply = changed
          ? `The storyboard is ready with ${shotCount} ${shotCount === 1 ? 'shot' : 'shots'} from Storyboard Table revision ${table.revision}. Open a shot to review its timing, asset references, and video description.`
          : `The storyboard already reflects Storyboard Table revision ${table.revision}.`
        productionAgent.saveProductionAgentExchange(projectId, scriptId, userId, message, reply)
        db.exec('COMMIT')
        return { status: 'saved', reply, storyboardShotCount: changed ? shotCount : null }
      } finally {
        if (db.isTransaction) db.exec('ROLLBACK')
      }
    },
    saveStoryboardExchange(projectId, userId, script, expectedRevision, shots, message, reply, { activePlan = null } = {}) {
      db.exec('BEGIN IMMEDIATE')
      try {
        const user = getUser.get(userId)
        const project = getProject.get(projectId, userId, userId)
        if (!user || !project || !canAccessProjectType(project.type, user, activePlan) || !canEditProject(project, user)) return { status: 'access-changed' }

        const current = scripts.getScript(projectId, script.id)
        if (!current || current.updatedAt !== script.updatedAt || current.name !== script.name || current.content !== script.content) return { status: 'script-changed' }

        const table = shots ? storyboardTables.saveStoryboardTable(projectId, script, shots, expectedRevision) : storyboardTables.getStoryboardTable(projectId, script.id)
        if (!table || (!shots && table.revision !== expectedRevision)) return { status: 'table-changed' }
        const exchange = productionAgent.saveProductionAgentExchange(projectId, script.id, userId, message, reply)
        db.exec('COMMIT')
        return { status: 'saved', table, exchange }
      } finally {
        if (db.isTransaction) db.exec('ROLLBACK')
      }
    },
    listProductionVariants(projectId, scriptId) {
      if (!scripts.getScript(projectId, scriptId)) return []
      return listProductionVariants.all(scriptId).map(({ id }) => assets.getAsset(projectId, id)).filter(Boolean)
    },
    saveDerivativeAnalysis(projectId, userId, scriptId, items) {
      db.exec('BEGIN IMMEDIATE')
      try {
        const linkedBases = new Set(assets.listScriptAssets(projectId, scriptId).filter((item) => !item.baseAssetId).map(({ id }) => id))
        const currentVariants = assets.listAssetVariants(projectId)
        const normalized = (value) => value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase()
        const selected = []
        let created = 0
        clearProductionVariants.run(scriptId)
        for (const item of items) {
          if (!linkedBases.has(item.baseId)) throw new Error('A base asset is no longer linked to this script.')
          let variant = item.variantId ? currentVariants.find((candidate) => candidate.id === item.variantId && candidate.baseAssetId === item.baseId) : currentVariants.find((candidate) => candidate.baseAssetId === item.baseId && normalized(candidate.name) === normalized(item.name))
          if (item.variantId && !variant) throw new Error('A selected variant is no longer available.')
          if (!variant) {
            variant = assets.createAssetVariant(projectId, userId, item.baseId, { name: item.name, description: item.description, prompt: '', remarks: item.remarks })
            currentVariants.push(variant); created++
          }
          linkProductionVariant.run(scriptId, variant.id, new Date().toISOString())
          selected.push(variant)
        }
        db.exec('COMMIT')
        return { created, variants: [...new Map(selected.map((item) => [item.id, item])).values()] }
      } finally { if (db.isTransaction) db.exec('ROLLBACK') }
    },
    saveExtractedAssets(projectId, userId, source, drafts, { activePlan = null } = {}) {
      db.exec('BEGIN IMMEDIATE')
      try {
        const user = getUser.get(userId)
        const project = getProject.get(projectId, userId, userId)
        if (!user || !project || !canAccessProjectType(project.type, user, activePlan) || !canEditProject(project, user)) {
          return { status: 'access-changed' }
        }
        const current = scripts.getScript(projectId, source.id)
        if (!current || current.name !== source.name || current.content !== source.content) {
          return { status: 'script-changed' }
        }
        const result = assets.createMissingAssets(projectId, userId, source.id, drafts)
        db.exec('COMMIT')
        return { status: 'saved', ...result }
      } finally {
        if (db.isTransaction) db.exec('ROLLBACK')
      }
    },
    close: () => db.close(),
    upsertUser: (id, email, name) => upsertUser.get(id, email, name),
    listProjects: (userId) => listProjects.all(userId, userId),
    getProject: (id, userId) => getProject.get(id, userId, userId),
    createProject(userId, { title, description, format, status, type = 'video-production', baseVideoModel = defaultVideoModel.id, baseImageModel = defaultImageModel.id, visualHandbookId = defaultVisualHandbookId, visualHandbook = '', directorsHandbookId = defaultDirectorsHandbookId, directorsHandbook = '' }) {
      const id = randomUUID()
      const now = new Date().toISOString()
      insertProject.run(id, userId, title, description, format, status, baseVideoModel, baseImageModel, visualHandbookId, visualHandbook, directorsHandbookId, directorsHandbook, now, now, type)
      return getProject.get(id, userId, userId)
    },
    updateProject(id, userId, { title, description, format, status, baseImageModel = defaultImageModel.id, visualHandbookId = defaultVisualHandbookId, visualHandbook = '', directorsHandbookId = defaultDirectorsHandbookId, directorsHandbook = '' }) {
      updateProject.run(title, description, format, status, baseImageModel, visualHandbookId, visualHandbook, directorsHandbookId, directorsHandbook, new Date().toISOString(), id)
      return getProject.get(id, userId, userId)
    },
    listMembers: (id) => listMembers.all(id),
    addMember: (id, userId) => addMember.run(id, userId),
    removeMember: (id, userId) => removeMember.run(id, userId),
    findUsers: (email) => findUsers.all(email),
    listUsers: () => listUsers.all(),
    getUser: (id) => getUser.get(id),
    setRole: (id, role) => setRole.get(role, id),
    listHandbooks: () => listHandbooksStmt.all(),
    upsertHandbook({ id, kind, name, summary, instructions }) {
      const now = new Date().toISOString()
      return upsertHandbookStmt.get(id, kind, name, summary, instructions, now, now)
    },
  }
}
