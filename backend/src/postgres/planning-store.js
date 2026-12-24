import { randomUUID } from 'node:crypto'
import { canAccessProjectType, canEditProject, workspaceRoles } from '../project-access.js'

const videoFields = [['Scene', 'scene'], ['Shot Size', 'shotSize'], ['Camera Movement', 'cameraMovement'],
  ['Character Action', 'characterAction'], ['Orientation', 'orientation'], ['Spatial Relationship', 'spatialRelationship'],
  ['Emotion', 'emotion'], ['Lines', 'lines'], ['Sound Effects', 'soundEffects'], ['Description', 'description']]

export function createPostgresPlanningStore(pool) {
  async function transaction(work) {
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      const result = await work(client)
      await client.query('COMMIT')
      return result
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {})
      throw error
    } finally {
      client.release()
    }
  }
  const one = async (client, sql, args) => (await client.query(sql, args)).rows[0] ?? null
  const getTable = async (client, projectId, scriptId) => {
    const row = await one(client, `SELECT script_id AS "scriptId", shots, audit, revision, script_updated_at AS "scriptUpdatedAt",
      updated_at AS "updatedAt" FROM production_storyboard_tables WHERE project_id=$1 AND script_id=$2`, [projectId, scriptId])
    return row ? { ...row, shots: JSON.parse(row.shots) } : null
  }
  const exchange = async (client, projectId, scriptId, userId, message, reply) => {
    const now = Date.now()
    const fields = `id, project_id AS "projectId", script_id AS "scriptId", created_by AS "createdBy", role, content, created_at AS "createdAt"`
    const insert = `INSERT INTO production_agent_messages (id,project_id,script_id,created_by,role,content,created_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING ${fields}`
    const userMessage = await one(client, insert, [randomUUID(), projectId, scriptId, userId, 'user', message, new Date(now).toISOString()])
    const assistantMessage = await one(client, insert, [randomUUID(), projectId, scriptId, userId, 'assistant', reply, new Date(now + 1).toISOString()])
    return { userMessage, assistantMessage }
  }
  const getPlan = (client, projectId, scriptId) => one(client, `SELECT id, content, audit, script_updated_at AS "scriptUpdatedAt",
    revision, locked, updated_at AS "updatedAt" FROM creative_plans WHERE project_id=$1 AND script_id=$2`, [projectId, scriptId])
  const authorize = async (client, projectId, userId) => {
    const user = await one(client, 'SELECT * FROM users WHERE id=$1', [userId])
    const project = await one(client, `SELECT p.id, p.owner_id AS "ownerId", p.type, m.member_role AS "memberRole"
      FROM projects p LEFT JOIN project_members m ON m.project_id=p.id AND m.user_id=$2
      WHERE p.id=$1 AND (p.owner_id=$2 OR m.user_id IS NOT NULL)`, [projectId, userId])
    let activePlan = null
    if (user && !workspaceRoles.has(user.role)) {
      activePlan = await one(client, `SELECT plan_id AS "planId", plan_name_snapshot AS "planName", plan_price_paise_snapshot AS "pricePaise"
        FROM billing_payments
        WHERE user_id=$1 AND credits_allocated=true AND payment_status IN ('captured','partially_refunded')
        ORDER BY plan_price_paise_snapshot DESC, credits_allocated_at DESC NULLS LAST
        LIMIT 1`, [userId])
    }
    return Boolean(user && project && canAccessProjectType(project.type, user, activePlan) && canEditProject(project, user))
  }
  return {
    getCreativePlan: (projectId, scriptId) => getPlan(pool, projectId, scriptId),
    listCreativeDecisions: async (projectId, scriptId) => (await pool.query(`SELECT plan_revision AS revision, decisions
      FROM creative_plan_decisions WHERE project_id=$1 AND script_id=$2 ORDER BY plan_revision`, [projectId, scriptId])).rows,
    listScriptRevisions: async (projectId, scriptId) => (await pool.query(`
      SELECT id, project_id AS "projectId", script_id AS "scriptId", revision_number AS "revisionNumber",
        parent_revision_id AS "parentRevisionId", kind, name, content, parsed_summary AS "parsedSummary",
        locked, created_by AS "createdBy", created_at AS "createdAt"
      FROM script_revisions WHERE project_id=$1 AND script_id=$2 ORDER BY revision_number DESC
    `, [projectId, scriptId])).rows,
    createScriptRevision: (projectId, scriptId, userId, { kind = 'manual', name, content, parentRevisionId = null, parsedSummary = {} }) => transaction(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 3))', [scriptId])
      const { n } = await one(client, 'SELECT COALESCE(MAX(revision_number), 0) + 1 AS n FROM script_revisions WHERE script_id=$1', [scriptId])
      return one(client, `
        INSERT INTO script_revisions (id, project_id, script_id, revision_number, parent_revision_id, kind, name, content, parsed_summary, locked, created_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,false,$10)
        RETURNING id, project_id AS "projectId", script_id AS "scriptId", revision_number AS "revisionNumber",
          parent_revision_id AS "parentRevisionId", kind, name, content, parsed_summary AS "parsedSummary",
          locked, created_by AS "createdBy", created_at AS "createdAt"
      `, [randomUUID(), projectId, scriptId, n, parentRevisionId, kind, name, content, JSON.stringify(parsedSummary), userId])
    }),
    lockScriptRevision: (projectId, scriptId, revisionId) => one(pool, `
      UPDATE script_revisions SET locked=true WHERE project_id=$1 AND script_id=$2 AND id=$3
      RETURNING id, project_id AS "projectId", script_id AS "scriptId", revision_number AS "revisionNumber",
        parent_revision_id AS "parentRevisionId", kind, name, content, parsed_summary AS "parsedSummary",
        locked, created_by AS "createdBy", created_at AS "createdAt"
    `, [projectId, scriptId, revisionId]),
    getEpisodeEdit: (projectId, scriptId) => one(pool, `
      SELECT id, project_id AS "projectId", script_id AS "scriptId", revision, fps,
        clips_json AS clips, overlays_json AS overlays, audio_settings AS "audioSettings",
        output_revision AS "outputRevision", updated_by AS "updatedBy", updated_at AS "updatedAt"
      FROM episode_edit_revisions WHERE project_id=$1 AND script_id=$2
    `, [projectId, scriptId]),
    saveEpisodeEdit: async (projectId, scriptId, userId, expectedRevision, { fps = 24, clips = [], overlays = [], audioSettings = {}, outputRevision = 1 }) => {
      const res = !expectedRevision
        ? await pool.query(`
          INSERT INTO episode_edit_revisions (id, project_id, script_id, revision, fps, clips_json, overlays_json, audio_settings, output_revision, updated_by)
          VALUES ($1,$2,$3,1,$4,$5::jsonb,$6::jsonb,$7::jsonb,$8,$9)
          ON CONFLICT (project_id, script_id) DO NOTHING
        `, [randomUUID(), projectId, scriptId, fps, JSON.stringify(clips), JSON.stringify(overlays), JSON.stringify(audioSettings), outputRevision, userId])
        : await pool.query(`
          UPDATE episode_edit_revisions SET revision=revision+1, fps=$3, clips_json=$4::jsonb, overlays_json=$5::jsonb,
            audio_settings=$6::jsonb, output_revision=$7, updated_by=$8, updated_at=now()
          WHERE project_id=$1 AND script_id=$2 AND revision=$9
        `, [projectId, scriptId, fps, JSON.stringify(clips), JSON.stringify(overlays), JSON.stringify(audioSettings), outputRevision, userId, expectedRevision])
      if (!res.rowCount) return null
      return one(pool, `
        SELECT id, project_id AS "projectId", script_id AS "scriptId", revision, fps,
          clips_json AS clips, overlays_json AS overlays, audio_settings AS "audioSettings",
          output_revision AS "outputRevision", updated_by AS "updatedBy", updated_at AS "updatedAt"
        FROM episode_edit_revisions WHERE project_id=$1 AND script_id=$2
      `, [projectId, scriptId])
    },
    listBibleEntries: async (projectId) => (await pool.query(`
      SELECT id, project_id AS "projectId", category, entry_key AS "key", scope, episode_id AS "episodeId",
        version, title, content, created_by AS "createdBy", created_at AS "createdAt"
      FROM continuity_bible_entries WHERE project_id=$1 ORDER BY category, entry_key, version DESC
    `, [projectId])).rows,
    createBibleEntry: (projectId, userId, { category, key, scope = 'show', episodeId = null, title, content }) => transaction(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 4))', [`${projectId}:${category}:${key}:${scope}:${episodeId || ''}`])
      const { v } = await one(client, `
        SELECT COALESCE(MAX(version), 0) + 1 AS v FROM continuity_bible_entries
        WHERE project_id=$1 AND category=$2 AND entry_key=$3 AND scope=$4 AND COALESCE(episode_id,'')=COALESCE($5,'')
      `, [projectId, category, key, scope, episodeId])
      return one(client, `
        INSERT INTO continuity_bible_entries (id, project_id, category, entry_key, scope, episode_id, version, title, content, created_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
        RETURNING id, project_id AS "projectId", category, entry_key AS "key", scope, episode_id AS "episodeId",
          version, title, content, created_by AS "createdBy", created_at AS "createdAt"
      `, [randomUUID(), projectId, category, key, scope, episodeId, v, title, content, userId])
    }),
    listReviewApprovals: async (projectId) => (await pool.query(`
      SELECT id, project_id AS "projectId", script_id AS "scriptId", stage, status, comment,
        requested_by AS "requestedBy", decided_by AS "decidedBy", created_at AS "createdAt", updated_at AS "updatedAt"
      FROM review_approvals WHERE project_id=$1 ORDER BY created_at DESC
    `, [projectId])).rows,
    createReviewApproval: (projectId, userId, { scriptId = null, stage, comment = '' }) => one(pool, `
      INSERT INTO review_approvals (id, project_id, script_id, stage, status, comment, requested_by)
      VALUES ($1,$2,$3,$4,'pending',$5,$6)
      RETURNING id, project_id AS "projectId", script_id AS "scriptId", stage, status, comment,
        requested_by AS "requestedBy", decided_by AS "decidedBy", created_at AS "createdAt", updated_at AS "updatedAt"
    `, [randomUUID(), projectId, scriptId, stage, comment, userId]),
    decideReviewApproval: (projectId, reviewId, userId, { status, comment }) => one(pool, `
      UPDATE review_approvals SET status=$3, comment=COALESCE($4, comment), decided_by=$5, updated_at=now()
      WHERE project_id=$1 AND id=$2
      RETURNING id, project_id AS "projectId", script_id AS "scriptId", stage, status, comment,
        requested_by AS "requestedBy", decided_by AS "decidedBy", created_at AS "createdAt", updated_at AS "updatedAt"
    `, [projectId, reviewId, status, comment ?? null, userId]),
    saveCreativePlan: (projectId, scriptId, content, audit, scriptUpdatedAt, revision, decisions = '') => transaction(async (client) => {
      const now = new Date().toISOString()
      const result = revision == null
        ? await client.query(`INSERT INTO creative_plans (id,project_id,script_id,content,audit,script_updated_at,revision,locked,updated_at)
          VALUES ($1,$2,$3,$4,$5,$6,1,0,$7) ON CONFLICT(project_id,script_id) DO NOTHING`, [randomUUID(), projectId, scriptId, content, audit, scriptUpdatedAt, now])
        : await client.query(`UPDATE creative_plans SET content=$3,audit=$4,script_updated_at=$5,revision=revision+1,locked=0,updated_at=$6
          WHERE project_id=$1 AND script_id=$2 AND revision=$7 AND locked=0`, [projectId, scriptId, content, audit, scriptUpdatedAt, now, revision])
      if (!result.rowCount) return null
      if (revision != null && decisions) await client.query(`INSERT INTO creative_plan_decisions
        (id,project_id,script_id,plan_revision,decisions,created_at) VALUES ($1,$2,$3,$4,$5,$6)`,
      [randomUUID(), projectId, scriptId, revision + 1, decisions, now])
      return getPlan(client, projectId, scriptId)
    }),
    lockCreativePlan: async (projectId, scriptId, revision) => {
      const result = await pool.query(`UPDATE creative_plans SET locked=1,updated_at=$4 WHERE project_id=$1 AND script_id=$2 AND revision=$3 AND locked=0`,
        [projectId, scriptId, revision, new Date().toISOString()])
      return result.rowCount ? getPlan(pool, projectId, scriptId) : null
    },
    listProductionAgentMessages: async (projectId, scriptId) => (await pool.query(`SELECT id, project_id AS "projectId", script_id AS "scriptId",
      created_by AS "createdBy", role, content, created_at AS "createdAt" FROM
      (SELECT * FROM production_agent_messages WHERE project_id=$1 AND script_id=$2 ORDER BY created_at DESC,id DESC LIMIT 40) recent
      ORDER BY created_at,id`, [projectId, scriptId])).rows,
    saveProductionAgentExchange: (projectId, scriptId, userId, message, reply) =>
      transaction((client) => exchange(client, projectId, scriptId, userId, message, reply)),
    getStoryboardTable: (projectId, scriptId) => getTable(pool, projectId, scriptId),
    async getStoryboard(projectId, scriptId) {
      const storyboard = await one(pool, `SELECT script_id AS "scriptId", table_revision AS "tableRevision", updated_at AS "updatedAt"
        FROM production_storyboards WHERE project_id=$1 AND script_id=$2`, [projectId, scriptId])
      if (!storyboard) return null
      const records = (await pool.query(`SELECT id,shot_number AS "shotNumber",start_seconds AS "startSeconds",source
        FROM production_storyboard_shots WHERE script_id=$1 ORDER BY shot_number`, [scriptId])).rows
      const shots = records.map(({ source, ...record }) => {
        const shot = JSON.parse(source)
        return { ...shot, ...record, endSeconds: record.startSeconds + shot.duration,
          videoDescription: videoFields.flatMap(([label, field]) => shot[field] ? [`${label}: ${shot[field]}`] : []).join(' | ') }
      })
      return { ...storyboard, shots, duration: shots.at(-1)?.endSeconds ?? 0 }
    },
    saveStoryboardExchange: (projectId, userId, script, expectedRevision, shots, message, reply) => transaction(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 1))', [script.id])
      if (!await authorize(client, projectId, userId)) return { status: 'access-changed' }
      const current = await one(client, 'SELECT name,content,updated_at AS "updatedAt" FROM project_scripts WHERE project_id=$1 AND id=$2', [projectId, script.id])
      if (!current || current.updatedAt !== script.updatedAt || current.name !== script.name || current.content !== script.content) return { status: 'script-changed' }
      let table = await getTable(client, projectId, script.id)
      if (shots) {
        const now = new Date().toISOString()
        const result = expectedRevision == null
          ? await client.query(`INSERT INTO production_storyboard_tables (project_id,script_id,shots,audit,revision,script_updated_at,updated_at)
            VALUES ($1,$2,$3,NULL,1,$4,$5) ON CONFLICT(script_id) DO NOTHING`, [projectId, script.id, JSON.stringify(shots), script.updatedAt, now])
          : await client.query(`UPDATE production_storyboard_tables SET shots=$3,audit=NULL,script_updated_at=$4,updated_at=$5,revision=revision+1
            WHERE project_id=$1 AND script_id=$2 AND revision=$6`, [projectId, script.id, JSON.stringify(shots), script.updatedAt, now, expectedRevision])
        if (!result.rowCount) return { status: 'table-changed' }
        table = await getTable(client, projectId, script.id)
      } else if (!table || table.revision !== expectedRevision) return { status: 'table-changed' }
      return { status: 'saved', table, exchange: await exchange(client, projectId, script.id, userId, message, reply) }
    }),
    saveStoryboardTableAudit: async (projectId, scriptId, expectedRevision, audit) => {
      const result = await pool.query(`UPDATE production_storyboard_tables SET audit=$4, updated_at=$5
        WHERE project_id=$1 AND script_id=$2 AND revision=$3`, [projectId, scriptId, expectedRevision, audit, new Date().toISOString()])
      return result.rowCount ? getTable(pool, projectId, scriptId) : null
    },
    buildStoryboard: (projectId, userId, scriptId, expectedRevision, message) => transaction(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 1))', [scriptId])
      if (!await authorize(client, projectId, userId)) return { status: 'access-changed' }
      const script = await one(client, 'SELECT updated_at AS "updatedAt" FROM project_scripts WHERE project_id=$1 AND id=$2', [projectId, scriptId])
      const table = await getTable(client, projectId, scriptId)
      if (!script || !table) return { status: 'missing-table' }
      if (table.scriptUpdatedAt !== script.updatedAt) return { status: 'stale-table' }
      if (expectedRevision != null && expectedRevision !== table.revision) return { status: 'table-changed' }
      const existing = await one(client, 'SELECT table_revision AS revision FROM production_storyboards WHERE project_id=$1 AND script_id=$2', [projectId, scriptId])
      const changed = existing?.revision !== table.revision
      if (changed) {
        const previous = (await client.query('SELECT id,source FROM production_storyboard_shots WHERE script_id=$1 ORDER BY shot_number', [scriptId])).rows
        const reusable = new Map()
        for (const row of previous) { if (!reusable.has(row.source)) reusable.set(row.source, []); reusable.get(row.source).push(row.id) }
        await client.query(`INSERT INTO production_storyboards(project_id,script_id,table_revision,updated_at) VALUES ($1,$2,$3,$4)
          ON CONFLICT(script_id) DO UPDATE SET table_revision=EXCLUDED.table_revision,updated_at=EXCLUDED.updated_at`, [projectId, scriptId, table.revision, new Date().toISOString()])
        await client.query('DELETE FROM production_storyboard_shots WHERE script_id=$1', [scriptId])
        let start = 0
        for (const [index, shot] of table.shots.entries()) {
          const source = JSON.stringify(shot)
          await client.query('INSERT INTO production_storyboard_shots(id,script_id,shot_number,start_seconds,source) VALUES($1,$2,$3,$4,$5)',
            [reusable.get(source)?.shift() ?? randomUUID(), scriptId, index + 1, start, source])
          start += shot.duration
        }
      }
      const count = table.shots.length
      const reply = changed ? `The storyboard is ready with ${count} ${count === 1 ? 'shot' : 'shots'} from Storyboard Table revision ${table.revision}. Open a shot to review its timing, asset references, and video description.`
        : `The storyboard already reflects Storyboard Table revision ${table.revision}.`
      await exchange(client, projectId, scriptId, userId, message, reply)
      return { status: 'saved', reply, storyboardShotCount: changed ? count : null }
    }),
  }
}
