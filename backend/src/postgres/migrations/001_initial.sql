CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin', 'producer', 'writer'))
);

CREATE TABLE projects (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL REFERENCES users(id),
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      format TEXT NOT NULL,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    , base_video_model TEXT, video_aspect_ratio TEXT NOT NULL DEFAULT '9:16');

CREATE TABLE project_members (
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id),
      PRIMARY KEY (project_id, user_id)
    );

CREATE TABLE "legacy_project_asset_links" (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    created_by TEXT NOT NULL REFERENCES users(id),
    title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
    kind TEXT NOT NULL CHECK (kind IN ('image', 'audio', 'video', 'document', 'other')),
    source_url TEXT NOT NULL CHECK (length(source_url) BETWEEN 1 AND 2048),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

CREATE TABLE project_video_productions (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    created_by TEXT NOT NULL REFERENCES users(id),
    title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
    summary TEXT NOT NULL CHECK (length(summary) <= 1000),
    status TEXT NOT NULL CHECK (status IN ('planned', 'in_progress', 'complete')),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

CREATE TABLE "project_scripts" (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    created_by TEXT NOT NULL REFERENCES users(id),
    name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
    content TEXT NOT NULL CHECK (length(content) <= 200000),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    script_number BIGINT NOT NULL CHECK (
      script_number BETWEEN 1 AND 9007199254740991 AND script_number = CAST(script_number AS BIGINT)
    ),
    script_suffix BIGINT NOT NULL CHECK (script_suffix >= 0 AND script_suffix = CAST(script_suffix AS BIGINT)),
    UNIQUE (project_id, script_number, script_suffix)
  );

CREATE TABLE project_assets (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    created_by TEXT NOT NULL REFERENCES users(id),
    name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
    description TEXT NOT NULL CHECK (length(description) <= 4000),
    prompt TEXT NOT NULL CHECK (length(prompt) <= 8000),
    asset_type TEXT NOT NULL CHECK (asset_type IN ('character', 'prop', 'scene')),
    image_url TEXT CHECK (length(image_url) BETWEEN 1 AND 2048),
    image_provider TEXT,
    image_storage_key TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL, base_asset_id TEXT REFERENCES project_assets(id) ON DELETE CASCADE, remarks TEXT NOT NULL DEFAULT '' CHECK (length(remarks) <= 4000),
    CHECK (
      (image_provider IS NULL AND image_storage_key IS NULL AND image_url IS NULL)
      OR (image_provider IS NOT NULL AND image_storage_key IS NOT NULL AND image_url IS NOT NULL)
    )
  );

CREATE TABLE project_script_assets (
    script_id TEXT NOT NULL REFERENCES project_scripts(id) ON DELETE CASCADE,
    asset_id TEXT NOT NULL REFERENCES project_assets(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    PRIMARY KEY (script_id, asset_id)
  );

CREATE TABLE production_agent_messages (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    script_id TEXT NOT NULL REFERENCES project_scripts(id) ON DELETE CASCADE,
    created_by TEXT NOT NULL REFERENCES users(id),
    role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
    content TEXT NOT NULL CHECK (length(content) BETWEEN 1 AND 20000),
    created_at TEXT NOT NULL
  );

CREATE TABLE project_asset_images (
    id TEXT PRIMARY KEY NOT NULL,
    asset_id TEXT NOT NULL REFERENCES project_assets(id) ON DELETE CASCADE,
    view_key TEXT NOT NULL CHECK (length(view_key) BETWEEN 1 AND 80),
    view_label TEXT NOT NULL CHECK (length(view_label) BETWEEN 1 AND 120),
    image_url TEXT NOT NULL CHECK (length(image_url) BETWEEN 1 AND 2048),
    image_provider TEXT NOT NULL CHECK (length(image_provider) BETWEEN 1 AND 80),
    image_storage_key TEXT NOT NULL CHECK (length(image_storage_key) BETWEEN 1 AND 512),
    aspect_ratio TEXT NOT NULL CHECK (length(aspect_ratio) BETWEEN 1 AND 64),
    is_selected INTEGER NOT NULL DEFAULT 0 CHECK (is_selected IN (0, 1)),
    created_at TEXT NOT NULL
  );

CREATE TABLE creative_plans (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    script_id TEXT NOT NULL REFERENCES project_scripts(id) ON DELETE CASCADE,
    content TEXT NOT NULL, audit TEXT NOT NULL, script_updated_at TEXT NOT NULL,
    revision INTEGER NOT NULL, locked INTEGER NOT NULL DEFAULT 0 CHECK (locked IN (0,1)),
    updated_at TEXT NOT NULL, UNIQUE(project_id, script_id)
  );

CREATE TABLE creative_plan_decisions (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    script_id TEXT NOT NULL REFERENCES project_scripts(id) ON DELETE CASCADE,
    plan_revision INTEGER NOT NULL,
    decisions TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE(project_id, script_id, plan_revision)
  );

CREATE TABLE production_script_variants (
      script_id TEXT NOT NULL REFERENCES project_scripts(id) ON DELETE CASCADE,
      variant_id TEXT NOT NULL REFERENCES project_assets(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      PRIMARY KEY (script_id, variant_id)
    );

CREATE TABLE production_storyboard_tables (
    script_id TEXT PRIMARY KEY NOT NULL REFERENCES project_scripts(id) ON DELETE CASCADE,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    shots TEXT NOT NULL CHECK ((shots::jsonb IS NOT NULL)),
    revision INTEGER NOT NULL CHECK (revision > 0),
    script_updated_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

CREATE TABLE production_storyboards (
    script_id TEXT PRIMARY KEY NOT NULL REFERENCES project_scripts(id) ON DELETE CASCADE,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    table_revision INTEGER NOT NULL CHECK (table_revision > 0),
    updated_at TEXT NOT NULL
  );

CREATE TABLE production_storyboard_shots (
    id TEXT PRIMARY KEY NOT NULL,
    script_id TEXT NOT NULL REFERENCES production_storyboards(script_id) ON DELETE CASCADE,
    shot_number INTEGER NOT NULL CHECK (shot_number > 0),
    start_seconds DOUBLE PRECISION NOT NULL CHECK (start_seconds >= 0),
    source TEXT NOT NULL CHECK ((source::jsonb IS NOT NULL)),
    UNIQUE (script_id, shot_number)
  );

CREATE TABLE production_video_panels (
    id TEXT PRIMARY KEY,
    script_id TEXT NOT NULL REFERENCES project_scripts(id) ON DELETE CASCADE,
    model TEXT NOT NULL,
    prompt TEXT NOT NULL,
    added_asset_ids TEXT NOT NULL,
    excluded_asset_ids TEXT NOT NULL,
    prompt_signature TEXT NOT NULL,
    revision INTEGER NOT NULL
  , render_model TEXT, render_duration INTEGER, render_resolution TEXT NOT NULL DEFAULT '720p', render_audio INTEGER NOT NULL DEFAULT 1 CHECK (render_audio IN (0, 1)));

CREATE TABLE production_video_takes (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    script_id TEXT NOT NULL REFERENCES project_scripts(id) ON DELETE CASCADE,
    panel_id TEXT NOT NULL,
    created_by TEXT NOT NULL REFERENCES users(id),
    model TEXT NOT NULL,
    duration INTEGER NOT NULL,
    settings TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('queued', 'submitting', 'running', 'completed', 'failed')),
    request_id TEXT,
    video_url TEXT,
    progress INTEGER,
    error TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

CREATE INDEX users_email ON users(email);

CREATE INDEX projects_owner ON projects(owner_id);

CREATE INDEX project_members_user ON project_members(user_id);

CREATE INDEX project_assets_order ON "legacy_project_asset_links"(project_id, created_at DESC, id);

CREATE INDEX project_video_productions_order ON project_video_productions(project_id, created_at DESC, id);

CREATE INDEX project_image_assets_order ON project_assets(project_id, created_at DESC, id);

CREATE INDEX project_script_assets_by_asset ON project_script_assets(asset_id, script_id);

CREATE INDEX project_asset_variants_by_base ON project_assets(project_id, base_asset_id, created_at, id);

CREATE INDEX production_agent_messages_script_order
    ON production_agent_messages(project_id, script_id, created_at, id);

CREATE INDEX project_asset_images_by_asset ON project_asset_images(asset_id, created_at DESC, id);

CREATE UNIQUE INDEX project_asset_images_one_selected ON project_asset_images(asset_id) WHERE is_selected = 1;

CREATE INDEX creative_decisions_by_script ON creative_plan_decisions(project_id, script_id, plan_revision);

CREATE INDEX production_script_variants_by_variant ON production_script_variants(variant_id);

CREATE INDEX production_video_panels_script ON production_video_panels(script_id, model);

CREATE UNIQUE INDEX production_video_one_pending_take ON production_video_takes(panel_id)
    WHERE status IN ('queued', 'submitting', 'running');

CREATE INDEX production_video_takes_script ON production_video_takes(script_id, model);

CREATE INDEX production_video_takes_pending ON production_video_takes(status, updated_at);

CREATE FUNCTION prevent_base_video_model_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.base_video_model IS NOT NULL AND NEW.base_video_model IS DISTINCT FROM OLD.base_video_model THEN
    RAISE EXCEPTION 'The project base video model is locked';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER projects_base_video_model_immutable BEFORE UPDATE OF base_video_model ON projects
FOR EACH ROW EXECUTE FUNCTION prevent_base_video_model_change();

