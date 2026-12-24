ALTER TABLE project_members ADD COLUMN member_role TEXT CHECK (member_role IN ('viewer', 'editor'));
