import { randomUUID } from 'node:crypto'
import { baseVideoModel } from '../video-panels.js'
import { defaultImageModel } from '../asset-generation.js'
import { defaultDirectorsHandbookId, defaultVisualHandbookId } from '../handbooks.js'
import { isTransientPgError, pgRetryDelays } from './connection.js'

const projectFields = `p.id, p.owner_id AS "ownerId", u.name AS "ownerName",
  p.title, p.description, p.format, p.status, p.type, p.base_video_model AS "baseVideoModel",
  p.base_image_model AS "baseImageModel",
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
  p.created_at AS "createdAt", p.updated_at AS "updatedAt"`
const scriptFields = `id, name, project_id AS "projectId", created_by AS "createdBy",
  created_at AS "createdAt", updated_at AS "updatedAt",
  script_number::text || CASE WHEN script_suffix = 0 THEN '' ELSE '.' || script_suffix::text END AS "scriptNumber"`

export function createPostgresCoreStore(pool) {
  async function one(sql, values) {
    return (await pool.query(sql, values)).rows[0] ?? null
  }
  async function transaction(work) {
    let client
    for (let attempt = 0; ; attempt++) {
      try {
        client = await pool.connect()
        await client.query('BEGIN')
        break
      } catch (error) {
        if (client) {
          client.release(isTransientPgError(error) ? true : undefined)
          client = null
        }
        if (attempt >= pgRetryDelays.length || !isTransientPgError(error)) throw error
        await new Promise((resolve) => setTimeout(resolve, pgRetryDelays[attempt]))
      }
    }
    let discard = false
    try {
      const result = await work(client)
      await client.query('COMMIT')
      return result
    } catch (error) {
      if (isTransientPgError(error)) discard = true
      await client.query('ROLLBACK').catch(() => {})
      throw error
    } finally {
      client.release(discard || undefined)
    }
  }
  return {
    close: () => pool.end(),
    upsertUser: (id, email, name) => one(`INSERT INTO users (id, email, name) VALUES ($1, $2, $3)
      ON CONFLICT(id) DO UPDATE SET email = EXCLUDED.email, name = EXCLUDED.name RETURNING *`, [id, email, name]),
    getUser: (id) => one('SELECT * FROM users WHERE id = $1', [id]),
    findUsers: async (email) => (await pool.query('SELECT * FROM users WHERE email = $1 LIMIT 2', [email])).rows,
    listUsers: async () => (await pool.query('SELECT * FROM users ORDER BY lower(name), email')).rows,
    setRole: (id, role) => one('UPDATE users SET role = $2 WHERE id = $1 RETURNING *', [id, role]),
    listProjects: async (userId) => (await pool.query(`SELECT ${projectFields}, m.member_role AS "memberRole"
      FROM projects p JOIN users u ON u.id = p.owner_id
      LEFT JOIN project_members m ON m.project_id = p.id AND m.user_id = $1
      WHERE p.owner_id = $1 OR m.user_id IS NOT NULL
      ORDER BY p.updated_at DESC, p.id`, [userId])).rows,
    getProject: (id, userId) => one(`SELECT ${projectFields}, m.member_role AS "memberRole"
      FROM projects p JOIN users u ON u.id = p.owner_id
      LEFT JOIN project_members m ON m.project_id = p.id AND m.user_id = $2
      WHERE p.id = $1 AND (p.owner_id = $2 OR m.user_id IS NOT NULL)`, [id, userId]),
    async createProject(userId, {
      title, description, format, status, type = 'video-production',
      baseVideoModel: model = baseVideoModel.id, baseImageModel = defaultImageModel.id,
      videoAspectRatio = '9:16', outputResolution = null, targetDurationMs = null, durationLocked = false,
      outputLanguage = null, outputAudioMode = null, outputNeedsReview = false,
      visualHandbookId = defaultVisualHandbookId, visualHandbook = '',
      directorsHandbookId = defaultDirectorsHandbookId, directorsHandbook = '',
    }) {
      const id = randomUUID()
      const now = new Date().toISOString()
      await pool.query(`INSERT INTO projects (
        id, owner_id, title, description, format, status, base_video_model, base_image_model,
        video_aspect_ratio, output_resolution, target_duration_ms, duration_locked, output_language, output_audio_mode,
        output_revision, output_needs_review, output_updated_by,
        visual_handbook_id, visual_handbook, directors_handbook_id, directors_handbook,
        created_at, updated_at, type
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$21,$12,$13,1,$14,$2,$15,$16,$17,$18,$19,$19,$20)`, [
        id, userId, title, description, format, status, model, baseImageModel,
        videoAspectRatio, outputResolution, targetDurationMs, outputLanguage, outputAudioMode,
        Boolean(outputNeedsReview), visualHandbookId, visualHandbook, directorsHandbookId, directorsHandbook, now, type, durationLocked,
      ])
      return this.getProject(id, userId)
    },
    async updateProjectOutputSettings(id, userId, expectedRevision, { videoAspectRatio, baseVideoModel: model, outputResolution = null, targetDurationMs = null, durationLocked = false, outputLanguage = null, outputAudioMode = null }) {
      const res = await pool.query(`UPDATE projects SET
        video_aspect_ratio=$2, base_video_model=$3, output_resolution=$4,
        target_duration_ms=$5, duration_locked=$11, output_language=$6, output_audio_mode=$7,
        output_revision=output_revision+1, output_needs_review=false,
        output_updated_by=$8, updated_at=$9
        WHERE id=$1 AND output_revision=$10`,
      [id, videoAspectRatio, model, outputResolution, targetDurationMs, outputLanguage, outputAudioMode, userId, new Date().toISOString(), expectedRevision, durationLocked])
      if (!res.rowCount) return null
      return this.getProject(id, userId)
    },
    async updateProject(id, userId, { title, description, format, status, baseImageModel = defaultImageModel.id, visualHandbookId = defaultVisualHandbookId, visualHandbook = '', directorsHandbookId = defaultDirectorsHandbookId, directorsHandbook = '' }) {
      await pool.query('UPDATE projects SET title=$2, description=$3, format=$4, status=$5, base_image_model=$6, visual_handbook_id=$7, visual_handbook=$8, directors_handbook_id=$9, directors_handbook=$10, updated_at=$11 WHERE id=$1',
        [id, title, description, format, status, baseImageModel, visualHandbookId, visualHandbook, directorsHandbookId, directorsHandbook, new Date().toISOString()])
      return this.getProject(id, userId)
    },
    listMembers: async (id) => (await pool.query(`SELECT u.id, u.email, u.name,
      COALESCE(m.member_role, CASE WHEN u.role IN ('producer', 'admin') THEN 'editor' ELSE 'viewer' END) AS role
      FROM project_members m JOIN users u ON u.id=m.user_id
      WHERE m.project_id=$1 ORDER BY lower(u.name), u.email`, [id])).rows,
    addMember: (id, userId, role = null) => pool.query(
      'INSERT INTO project_members (project_id, user_id, member_role) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [id, userId, role]),
    setMemberRole: async (id, userId, role) => (await pool.query(
      'UPDATE project_members SET member_role=$3 WHERE project_id=$1 AND user_id=$2', [id, userId, role])).rowCount > 0,
    removeMember: (id, userId) => pool.query('DELETE FROM project_members WHERE project_id=$1 AND user_id=$2', [id, userId]),
    listScripts: async (projectId, query = '') => {
      const pattern = `%${query.replace(/[!%_]/g, '!$&')}%`
      return (await pool.query(`SELECT ${scriptFields} FROM project_scripts WHERE project_id=$1 AND
        ($2 = '' OR name ILIKE $3 ESCAPE '!' OR content ILIKE $3 ESCAPE '!' OR
        (script_number::text || CASE WHEN script_suffix = 0 THEN '' ELSE '.' || script_suffix::text END) LIKE $3 ESCAPE '!')
        ORDER BY script_number, script_suffix`, [projectId, query, pattern])).rows
    },
    getScript: (projectId, id) => one(`SELECT ${scriptFields}, content FROM project_scripts WHERE project_id=$1 AND id=$2`, [projectId, id]),
    createScript: (projectId, createdBy, { name, content, scriptNumber }) => transaction(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [projectId])
      const now = new Date().toISOString()
      const result = await client.query(`INSERT INTO project_scripts (id, project_id, created_by, name, content, created_at, updated_at, script_number, script_suffix)
        VALUES ($1,$2,$3,$4,$5,$6,$6,$7,(SELECT COALESCE(MAX(script_suffix)+1,0) FROM project_scripts WHERE project_id=$2 AND script_number=$7))
        RETURNING ${scriptFields}, content`, [randomUUID(), projectId, createdBy, name, content, now, scriptNumber])
      return result.rows[0]
    }),
    updateScript: (projectId, id, { name, content, scriptNumber }) => transaction(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [projectId])
      const result = await client.query(`UPDATE project_scripts SET name=$3, content=$4, updated_at=$5, script_number=$6,
        script_suffix=CASE WHEN script_number=$6 THEN script_suffix ELSE
          (SELECT COALESCE(MAX(script_suffix)+1,0) FROM project_scripts WHERE project_id=$1 AND script_number=$6) END
        WHERE project_id=$1 AND id=$2 RETURNING ${scriptFields}, content`,
      [projectId, id, name, content, new Date().toISOString(), scriptNumber])
      return result.rows[0] ?? null
    }),
    deleteScript: async (projectId, id) => (await pool.query('DELETE FROM project_scripts WHERE project_id=$1 AND id=$2', [projectId, id])).rowCount === 1,
    deleteScripts: (projectId, ids) => transaction(async (client) => {
      const selected = await client.query('SELECT id FROM project_scripts WHERE project_id=$1 AND id=ANY($2::text[]) FOR UPDATE', [projectId, ids])
      if (selected.rowCount !== ids.length) return false
      await client.query('DELETE FROM project_scripts WHERE project_id=$1 AND id=ANY($2::text[])', [projectId, ids])
      return true
    }),
    listHandbooks: async () => (await pool.query('SELECT id, kind, name, summary, instructions, created_at AS "createdAt", updated_at AS "updatedAt" FROM handbooks ORDER BY created_at ASC, name ASC')).rows,
    upsertHandbook({ id, kind, name, summary, instructions }) {
      const now = new Date().toISOString()
      return one(`
        INSERT INTO handbooks (id, kind, name, summary, instructions, created_at, updated_at)
        VALUES ($1, $2, $3, $4, $5, $6, $6)
        ON CONFLICT (kind, id) DO UPDATE SET
          name = EXCLUDED.name,
          summary = EXCLUDED.summary,
          instructions = EXCLUDED.instructions,
          updated_at = EXCLUDED.updated_at
        RETURNING id, kind, name, summary, instructions, created_at AS "createdAt", updated_at AS "updatedAt"
      `, [id, kind, name, summary, instructions, now])
    },
  }
}
