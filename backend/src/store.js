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
import { createWorkflowJobsStore, workflowJobsSchema } from './workflow-jobs-store.js'
import { createProductionRunStore, productionRunsSchema } from './production-run-store.js'
import { baseVideoModel as defaultVideoModel } from './video-panels.js'
import { defaultImageModel } from './asset-generation.js'
import { defaultDirectorsHandbookId, defaultVisualHandbookId } from './handbooks.js'

const userColumns = `
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin', 'producer', 'writer', 'researcher'))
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

  migrate(db, 31, () => {
    db.exec(workflowJobsSchema)
  })

  migrate(db, 32, () => {
    db.exec(`
      ALTER TABLE projects ADD COLUMN output_resolution TEXT;
      ALTER TABLE projects ADD COLUMN target_duration_ms INTEGER;
      ALTER TABLE projects ADD COLUMN output_language TEXT;
      ALTER TABLE projects ADD COLUMN output_audio_mode TEXT;
      ALTER TABLE projects ADD COLUMN output_revision INTEGER NOT NULL DEFAULT 1;
      ALTER TABLE projects ADD COLUMN output_needs_review INTEGER NOT NULL DEFAULT 0 CHECK (output_needs_review IN (0, 1));
      ALTER TABLE projects ADD COLUMN output_updated_by TEXT;
      DROP TRIGGER IF EXISTS projects_base_video_model_immutable;
      ALTER TABLE production_video_takes ADD COLUMN output_snapshot TEXT;
    `)
    db.exec(`
      UPDATE projects
      SET output_needs_review = 1
      WHERE output_needs_review = 0
        AND type <> 'independent'
        AND output_resolution IS NULL
        AND target_duration_ms IS NULL
        AND output_language IS NULL
        AND output_audio_mode IS NULL
    `)
  })

  migrate(db, 33, () => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS script_revisions (
        id TEXT PRIMARY KEY NOT NULL,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        script_id TEXT NOT NULL REFERENCES project_scripts(id) ON DELETE CASCADE,
        revision_number INTEGER NOT NULL CHECK (revision_number > 0),
        parent_revision_id TEXT REFERENCES script_revisions(id) ON DELETE SET NULL,
        kind TEXT NOT NULL CHECK (kind IN ('original', 'enhanced', 'manual')),
        name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
        content TEXT NOT NULL CHECK (length(content) <= 200000),
        parsed_summary TEXT NOT NULL DEFAULT '{}',
        locked INTEGER NOT NULL DEFAULT 0 CHECK (locked IN (0, 1)),
        created_by TEXT NOT NULL REFERENCES users(id),
        created_at TEXT NOT NULL,
        UNIQUE (script_id, revision_number)
      );
      CREATE INDEX IF NOT EXISTS script_revisions_script_order
        ON script_revisions(project_id, script_id, revision_number DESC);
      CREATE TABLE IF NOT EXISTS episode_edit_revisions (
        id TEXT PRIMARY KEY NOT NULL,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        script_id TEXT NOT NULL REFERENCES project_scripts(id) ON DELETE CASCADE,
        revision INTEGER NOT NULL CHECK (revision > 0),
        fps INTEGER NOT NULL DEFAULT 24 CHECK (fps BETWEEN 12 AND 60),
        clips_json TEXT NOT NULL DEFAULT '[]',
        overlays_json TEXT NOT NULL DEFAULT '[]',
        audio_settings TEXT NOT NULL DEFAULT '{}',
        output_revision INTEGER NOT NULL DEFAULT 1,
        updated_by TEXT NOT NULL REFERENCES users(id),
        updated_at TEXT NOT NULL,
        UNIQUE (project_id, script_id)
      );
    `)
  })

  migrate(db, 34, () => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS continuity_bible_entries (
        id TEXT PRIMARY KEY NOT NULL,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        category TEXT NOT NULL CHECK (category IN ('style', 'character', 'voice', 'prop', 'location', 'state')),
        entry_key TEXT NOT NULL CHECK (length(entry_key) BETWEEN 1 AND 80),
        scope TEXT NOT NULL DEFAULT 'show' CHECK (scope IN ('show', 'episode')),
        episode_id TEXT,
        version INTEGER NOT NULL CHECK (version > 0),
        title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
        content TEXT NOT NULL CHECK (length(content) <= 8000),
        created_by TEXT NOT NULL REFERENCES users(id),
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS continuity_bible_lookup
        ON continuity_bible_entries(project_id, category, entry_key, version DESC);
      CREATE TABLE IF NOT EXISTS review_approvals (
        id TEXT PRIMARY KEY NOT NULL,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        script_id TEXT,
        stage TEXT NOT NULL CHECK (stage IN ('script', 'assets', 'director', 'storyboard-table', 'storyboard', 'video-workspace', 'export')),
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'changes_requested')),
        comment TEXT NOT NULL DEFAULT '' CHECK (length(comment) <= 4000),
        requested_by TEXT NOT NULL REFERENCES users(id),
        decided_by TEXT REFERENCES users(id),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS review_approvals_project
        ON review_approvals(project_id, created_at DESC);
    `)
  })

  migrate(db, 35, () => {
    db.exec(productionRunsSchema)
  })

  migrate(db, 36, () => db.exec("ALTER TABLE project_members ADD COLUMN member_role TEXT CHECK (member_role IN ('viewer', 'editor'));"))

  migrate(db, 37, () => db.exec(`
    ALTER TABLE projects ADD COLUMN duration_locked INTEGER NOT NULL DEFAULT 0 CHECK (duration_locked IN (0, 1));
    ALTER TABLE production_video_takes ADD COLUMN media_duration_ms INTEGER;
  `))

  if (db.prepare('PRAGMA user_version').get().user_version < 38) {
    db.exec('PRAGMA foreign_keys = OFF')
    try {
      migrate(db, 38, () => {
        const schema = db.prepare("SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = 'users'").get()?.sql || ''
        if (!schema.includes("'researcher'")) {
          db.exec(`CREATE TABLE users_research_migration (${userColumns});\n            INSERT INTO users_research_migration (id,email,name,role) SELECT id,email,name,role FROM users;\n            DROP TABLE users;\n            ALTER TABLE users_research_migration RENAME TO users;\n            CREATE INDEX users_email ON users(email);`)
          if (db.prepare('PRAGMA foreign_key_check').get()) throw new Error('Research role migration would violate workspace references.')
        }
      })
    } finally {
      db.exec('PRAGMA foreign_keys = ON')
    }
  }

  const projectFields = `
    p.id, p.owner_id AS "ownerId", u.name AS "ownerName",
    p.title, p.description, p.format, p.status, p.type,
    p.base_video_model AS "baseVideoModel", p.base_image_model AS "baseImageModel",
    p.video_aspect_ratio AS "videoAspectRatio",
    p.output_resolution AS "outputResolution",
    p.target_duration_ms AS "targetDurationMs", p.duration_locked AS "durationLocked",
    p.output_language AS "outputLanguage",
    p.output_audio_mode AS "outputAudioMode",
    p.output_revision AS "outputRevision",
    p.output_needs_review AS "outputNeedsReview",
    p.output_updated_by AS "outputUpdatedBy",
    p.visual_handbook_id AS "visualHandbookId", p.visual_handbook AS "visualHandbook",
    p.directors_handbook_id AS "directorsHandbookId", p.directors_handbook AS "directorsHandbook",
    p.created_at AS "createdAt", p.updated_at AS "updatedAt"
  `
  const upsertUser = db.prepare(`
    INSERT INTO users (id, email, name) VALUES (?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET email = excluded.email, name = excluded.name
    RETURNING *
  `)
  const accessibleProjects = `
    SELECT ${projectFields}, m.member_role AS "memberRole"
    FROM projects p JOIN users u ON u.id = p.owner_id
    LEFT JOIN project_members m ON m.project_id = p.id AND m.user_id = ?
    WHERE (p.owner_id = ? OR m.user_id IS NOT NULL)
  `
  const listProjects = db.prepare(`${accessibleProjects} ORDER BY p.updated_at DESC, p.id`)
  const getProject = db.prepare(`${accessibleProjects} AND p.id = ?`)
  const insertProject = db.prepare(`
    INSERT INTO projects (
      id, owner_id, title, description, format, status, base_video_model, base_image_model,
      video_aspect_ratio, output_resolution, target_duration_ms, duration_locked, output_language, output_audio_mode,
      output_revision, output_needs_review, output_updated_by,
      visual_handbook_id, visual_handbook, directors_handbook_id, directors_handbook,
      created_at, updated_at, type
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)
  const updateProject = db.prepare(`
    UPDATE projects SET title = ?, description = ?, format = ?, status = ?, base_image_model = ?, visual_handbook_id = ?, visual_handbook = ?, directors_handbook_id = ?, directors_handbook = ?, updated_at = ?
    WHERE id = ?
  `)
  const updateOutputSettings = db.prepare(`
    UPDATE projects SET
      video_aspect_ratio = ?, base_video_model = ?, output_resolution = ?,
      target_duration_ms = ?, duration_locked = ?, output_language = ?, output_audio_mode = ?,
      output_revision = output_revision + 1, output_needs_review = 0,
      output_updated_by = ?, updated_at = ?
    WHERE id = ? AND output_revision = ?
  `)
  const listMembers = db.prepare(`
    SELECT u.id, u.email, u.name,
      COALESCE(m.member_role, CASE WHEN u.role IN ('producer', 'admin') THEN 'editor' ELSE 'viewer' END) AS role
      FROM project_members m
    JOIN users u ON u.id = m.user_id WHERE m.project_id = ?
    ORDER BY lower(u.name), u.email
  `)
  const addMember = db.prepare(`
    INSERT INTO project_members (project_id, user_id, member_role) VALUES (?, ?, ?)
    ON CONFLICT (project_id, user_id) DO NOTHING
  `)
  const setMemberRole = db.prepare('UPDATE project_members SET member_role = ? WHERE project_id = ? AND user_id = ?')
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
    ...createWorkflowJobsStore(db),
    ...createProductionRunStore(db),
    ...scripts,
    listScriptRevisions(projectId, scriptId) {
      return db.prepare(`
        SELECT id, project_id AS "projectId", script_id AS "scriptId", revision_number AS "revisionNumber",
          parent_revision_id AS "parentRevisionId", kind, name, content, parsed_summary AS "parsedSummary",
          locked, created_by AS "createdBy", created_at AS "createdAt"
        FROM script_revisions WHERE project_id = ? AND script_id = ? ORDER BY revision_number DESC
      `).all(projectId, scriptId).map((r) => ({ ...r, parsedSummary: JSON.parse(r.parsedSummary || '{}'), locked: Boolean(r.locked) }))
    },
    createScriptRevision(projectId, scriptId, userId, { kind = 'manual', name, content, parentRevisionId = null, parsedSummary = {} }) {
      db.exec('BEGIN IMMEDIATE')
      try {
        const next = db.prepare('SELECT COALESCE(MAX(revision_number), 0) + 1 AS n FROM script_revisions WHERE script_id = ?').get(scriptId).n
        const id = randomUUID()
        const now = new Date().toISOString()
        db.prepare(`
          INSERT INTO script_revisions (id, project_id, script_id, revision_number, parent_revision_id, kind, name, content, parsed_summary, locked, created_by, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
        `).run(id, projectId, scriptId, next, parentRevisionId, kind, name, content, JSON.stringify(parsedSummary), userId, now)
        const row = db.prepare(`
          SELECT id, project_id AS "projectId", script_id AS "scriptId", revision_number AS "revisionNumber",
            parent_revision_id AS "parentRevisionId", kind, name, content, parsed_summary AS "parsedSummary",
            locked, created_by AS "createdBy", created_at AS "createdAt"
          FROM script_revisions WHERE id = ?
        `).get(id)
        db.exec('COMMIT')
        return { ...row, parsedSummary: JSON.parse(row.parsedSummary || '{}'), locked: Boolean(row.locked) }
      } catch (error) {
        if (db.isTransaction) db.exec('ROLLBACK')
        throw error
      }
    },
    lockScriptRevision(projectId, scriptId, revisionId) {
      const res = db.prepare('UPDATE script_revisions SET locked = 1 WHERE project_id = ? AND script_id = ? AND id = ?').run(projectId, scriptId, revisionId)
      if (!res.changes) return null
      const row = db.prepare(`
        SELECT id, project_id AS "projectId", script_id AS "scriptId", revision_number AS "revisionNumber",
          parent_revision_id AS "parentRevisionId", kind, name, content, parsed_summary AS "parsedSummary",
          locked, created_by AS "createdBy", created_at AS "createdAt"
        FROM script_revisions WHERE id = ?
      `).get(revisionId)
      return row ? { ...row, parsedSummary: JSON.parse(row.parsedSummary || '{}'), locked: Boolean(row.locked) } : null
    },
    getEpisodeEdit(projectId, scriptId) {
      const row = db.prepare(`
        SELECT id, project_id AS "projectId", script_id AS "scriptId", revision, fps,
          clips_json AS "clipsJson", overlays_json AS "overlaysJson", audio_settings AS "audioSettings",
          output_revision AS "outputRevision", updated_by AS "updatedBy", updated_at AS "updatedAt"
        FROM episode_edit_revisions WHERE project_id = ? AND script_id = ?
      `).get(projectId, scriptId)
      if (!row) return null
      return {
        id: row.id, projectId: row.projectId, scriptId: row.scriptId, revision: row.revision, fps: row.fps,
        clips: JSON.parse(row.clipsJson || '[]'),
        overlays: JSON.parse(row.overlaysJson || '[]'),
        audioSettings: JSON.parse(row.audioSettings || '{}'),
        outputRevision: row.outputRevision, updatedBy: row.updatedBy, updatedAt: row.updatedAt,
      }
    },
    saveEpisodeEdit(projectId, scriptId, userId, expectedRevision, { fps = 24, clips = [], overlays = [], audioSettings = {}, outputRevision = 1 }) {
      const now = new Date().toISOString()
      if (!expectedRevision) {
        const res = db.prepare(`
          INSERT INTO episode_edit_revisions (id, project_id, script_id, revision, fps, clips_json, overlays_json, audio_settings, output_revision, updated_by, updated_at)
          VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(project_id, script_id) DO NOTHING
        `).run(randomUUID(), projectId, scriptId, fps, JSON.stringify(clips), JSON.stringify(overlays), JSON.stringify(audioSettings), outputRevision, userId, now)
        if (!res.changes) return null
      } else {
        const res = db.prepare(`
          UPDATE episode_edit_revisions SET revision = revision + 1, fps = ?, clips_json = ?, overlays_json = ?, audio_settings = ?, output_revision = ?, updated_by = ?, updated_at = ?
          WHERE project_id = ? AND script_id = ? AND revision = ?
        `).run(fps, JSON.stringify(clips), JSON.stringify(overlays), JSON.stringify(audioSettings), outputRevision, userId, now, projectId, scriptId, expectedRevision)
        if (!res.changes) return null
      }
      return this.getEpisodeEdit(projectId, scriptId)
    },
    listBibleEntries(projectId) {
      return db.prepare(`
        SELECT id, project_id AS "projectId", category, entry_key AS "key", scope, episode_id AS "episodeId",
          version, title, content, created_by AS "createdBy", created_at AS "createdAt"
        FROM continuity_bible_entries WHERE project_id = ? ORDER BY category, entry_key, version DESC
      `).all(projectId)
    },
    createBibleEntry(projectId, userId, { category, key, scope = 'show', episodeId = null, title, content }) {
      db.exec('BEGIN IMMEDIATE')
      try {
        const next = db.prepare(`
          SELECT COALESCE(MAX(version), 0) + 1 AS v FROM continuity_bible_entries
          WHERE project_id = ? AND category = ? AND entry_key = ? AND scope = ? AND COALESCE(episode_id, '') = COALESCE(?, '')
        `).get(projectId, category, key, scope, episodeId).v
        const id = randomUUID()
        const now = new Date().toISOString()
        db.prepare(`
          INSERT INTO continuity_bible_entries (id, project_id, category, entry_key, scope, episode_id, version, title, content, created_by, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(id, projectId, category, key, scope, episodeId, next, title, content, userId, now)
        const row = db.prepare(`
          SELECT id, project_id AS "projectId", category, entry_key AS "key", scope, episode_id AS "episodeId",
            version, title, content, created_by AS "createdBy", created_at AS "createdAt"
          FROM continuity_bible_entries WHERE id = ?
        `).get(id)
        db.exec('COMMIT')
        return row
      } catch (error) {
        if (db.isTransaction) db.exec('ROLLBACK')
        throw error
      }
    },
    listReviewApprovals(projectId) {
      return db.prepare(`
        SELECT id, project_id AS "projectId", script_id AS "scriptId", stage, status, comment,
          requested_by AS "requestedBy", decided_by AS "decidedBy", created_at AS "createdAt", updated_at AS "updatedAt"
        FROM review_approvals WHERE project_id = ? ORDER BY created_at DESC
      `).all(projectId)
    },
    createReviewApproval(projectId, userId, { scriptId = null, stage, comment = '' }) {
      const id = randomUUID()
      const now = new Date().toISOString()
      db.prepare(`
        INSERT INTO review_approvals (id, project_id, script_id, stage, status, comment, requested_by, created_at, updated_at)
        VALUES (?, ?, ?, ?, 'pending', ?, ?, ?, ?)
      `).run(id, projectId, scriptId, stage, comment, userId, now, now)
      return db.prepare(`
        SELECT id, project_id AS "projectId", script_id AS "scriptId", stage, status, comment,
          requested_by AS "requestedBy", decided_by AS "decidedBy", created_at AS "createdAt", updated_at AS "updatedAt"
        FROM review_approvals WHERE id = ?
      `).get(id)
    },
    decideReviewApproval(projectId, reviewId, userId, { status, comment }) {
      const now = new Date().toISOString()
      const res = db.prepare(`
        UPDATE review_approvals SET status = ?, comment = COALESCE(?, comment), decided_by = ?, updated_at = ?
        WHERE project_id = ? AND id = ?
      `).run(status, comment ?? null, userId, now, projectId, reviewId)
      if (!res.changes) return null
      return db.prepare(`
        SELECT id, project_id AS "projectId", script_id AS "scriptId", stage, status, comment,
          requested_by AS "requestedBy", decided_by AS "decidedBy", created_at AS "createdAt", updated_at AS "updatedAt"
        FROM review_approvals WHERE id = ?
      `).get(reviewId)
    },
    getStoryboardTable: storyboardTables.getStoryboardTable,
    saveStoryboardTableAudit: storyboardTables.saveStoryboardTableAudit,
    getStoryboard: storyboards.getStoryboard,
    buildStoryboard(projectId, userId, scriptId, expectedTableRevision, message, { activePlan = null } = {}) {
      db.exec('BEGIN IMMEDIATE')
      try {
        const user = getUser.get(userId)
        const project = getProject.get(userId, userId, projectId)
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
        const project = getProject.get(userId, userId, projectId)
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
        const project = getProject.get(userId, userId, projectId)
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
    listProjects: (userId) => listProjects.all(userId, userId).map((p) => ({ ...p, durationLocked: Boolean(p.durationLocked), outputNeedsReview: Boolean(p.outputNeedsReview) })),
    getProject: (id, userId) => {
      const p = getProject.get(userId, userId, id)
      return p ? { ...p, durationLocked: Boolean(p.durationLocked), outputNeedsReview: Boolean(p.outputNeedsReview) } : undefined
    },
    createProject(userId, {
      title, description, format, status, type = 'video-production',
      baseVideoModel = defaultVideoModel.id, baseImageModel = defaultImageModel.id,
      videoAspectRatio = '9:16', outputResolution = null, targetDurationMs = null, durationLocked = false,
      outputLanguage = null, outputAudioMode = null, outputNeedsReview = false,
      visualHandbookId = defaultVisualHandbookId, visualHandbook = '',
      directorsHandbookId = defaultDirectorsHandbookId, directorsHandbook = '',
    }) {
      const id = randomUUID()
      const now = new Date().toISOString()
      insertProject.run(
        id, userId, title, description, format, status, baseVideoModel, baseImageModel,
        videoAspectRatio, outputResolution, targetDurationMs, Number(durationLocked), outputLanguage, outputAudioMode,
        outputNeedsReview ? 1 : 0, userId,
        visualHandbookId, visualHandbook, directorsHandbookId, directorsHandbook,
        now, now, type,
      )
      const p = getProject.get(userId, userId, id)
      return p ? { ...p, durationLocked: Boolean(p.durationLocked), outputNeedsReview: Boolean(p.outputNeedsReview) } : undefined
    },
    updateProject(id, userId, { title, description, format, status, baseImageModel = defaultImageModel.id, visualHandbookId = defaultVisualHandbookId, visualHandbook = '', directorsHandbookId = defaultDirectorsHandbookId, directorsHandbook = '' }) {
      updateProject.run(title, description, format, status, baseImageModel, visualHandbookId, visualHandbook, directorsHandbookId, directorsHandbook, new Date().toISOString(), id)
      const p = getProject.get(userId, userId, id)
      return p ? { ...p, durationLocked: Boolean(p.durationLocked), outputNeedsReview: Boolean(p.outputNeedsReview) } : undefined
    },
    updateProjectOutputSettings(id, userId, expectedRevision, { videoAspectRatio, baseVideoModel, outputResolution = null, targetDurationMs = null, durationLocked = false, outputLanguage = null, outputAudioMode = null }) {
      const res = updateOutputSettings.run(
        videoAspectRatio, baseVideoModel, outputResolution, targetDurationMs, Number(durationLocked),
        outputLanguage, outputAudioMode, userId, new Date().toISOString(), id, expectedRevision,
      )
      if (!res.changes) return null
      const p = getProject.get(userId, userId, id)
      return p ? { ...p, durationLocked: Boolean(p.durationLocked), outputNeedsReview: Boolean(p.outputNeedsReview) } : null
    },
    listMembers: (id) => listMembers.all(id),
    addMember: (id, userId, role = null) => addMember.run(id, userId, role),
    setMemberRole: (id, userId, role) => setMemberRole.run(role, id, userId).changes > 0,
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
