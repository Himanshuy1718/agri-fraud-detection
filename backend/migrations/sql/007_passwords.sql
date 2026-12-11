-- Users change their own password; admin-created accounts must do so at first login.
--
-- must_change_password: TRUE for accounts whose password someone else chose (created
--   or reset by an admin). Until the user picks a new one they can only change it.
--   After that only the user knows it, so every audited action really is theirs.
-- token_version: goes up by one on every password change or reset. Each login token
--   carries the version it was issued with; an older token is refused. Changing the
--   password therefore logs out every other session (e.g. a thief's).

ALTER TABLE users
    ADD COLUMN must_change_password BOOLEAN     NOT NULL DEFAULT FALSE,
    ADD COLUMN token_version        INT         NOT NULL DEFAULT 0 CHECK (token_version >= 0),
    ADD COLUMN password_changed_at  TIMESTAMPTZ;
