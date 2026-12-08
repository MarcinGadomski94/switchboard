-- 0065 · D192 "A profile's AI accounts" (docs/accounts.md → *Accounts bound to a profile*).
-- user_profiles gains:
--   accounts  the CLI accounts bound to the profile, as a JSON array of account identities
--             (`claude:<email>`, D98): only that profile's agents use them, and only it (and an
--             admin) sees them. NULL = none. A profile attribute: it travels with the record over
--             the peer sync (D165), so a binding made on one computer holds on every computer the
--             same account is signed in on. Accounts with no shared identity (Codex, OpenCode) are
--             bound on each computer in the setting `accounts.profileBindings` (never synced).
-- Never edit this file once it is committed: add a new NNNN_name.sql instead.

ALTER TABLE user_profiles ADD COLUMN accounts TEXT;
