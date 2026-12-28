-- Expand only the users role constraint. Existing role meanings and grants remain unchanged.
ALTER TABLE users DROP CONSTRAINT users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check
  CHECK (role IN ('user', 'admin', 'producer', 'writer', 'researcher'));

