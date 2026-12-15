# Plugins everywhere (D194)

Claude Code plugins installed from Switchboard and kept installed on **every signed-in Claude Code account of this computer and of every paired computer**, so a plugin added once is there whichever account or computer an agent runs on.

Why it is needed: every Claude Code account has its own config folder (the Default: `~/.claude` or `CLAUDE_CONFIG_DIR`; every other account: `<dataDir>/profiles/claude/<id>`, `docs/accounts.md`). `settings.json` is linked from the Default into each account folder (`src/server/accounts/share.ts`), so `enabledPlugins` and the declared marketplaces are shared, but the installed plugin files (`<config>/plugins/`: marketplaces, cache, `installed_plugins.json`) are not. A plugin installed by hand on one account does not reach agents that run on another.

Decision and rulings: `docs/decisions.md` → **D194**. Assumptions: `.loop/questions.md` → *D194*.

## The list

The list is the truth (ruling 2). One entry per plugin (`src/core/plugins.ts`, `SharedPlugin`):

```
{ cli: 'claude', id: 'name@marketplace', marketplace: { name, source: string | null },
  approvedSha: string | null, approvedCommand: string | null,
  addedAt, by /* computer name */, at /* last change, epoch ms */, removed: boolean }
```

- Keyed `<cli>:<id>` and stored in the settings table (`plugins.shared`). `cli` is in every entry so Codex and OpenCode can be added later without a new format; only `claude` is accepted today (ruling 1).
- `marketplace.source` is where an account adds the marketplace from (`owner/repo`, a git URL or an https URL); `null` for a marketplace the CLI already has (for example one it has built in).
- **Last writer wins per entry**, by `at` (equal clocks: by value, so both computers pick the same). A change here takes `max(now, previous at + 1)` so it beats the entry it replaces even when a paired computer's clock is ahead.
- **Removal is a tombstone** (`removed: true`), never a deletion, so it reaches every computer and every account uninstalls the plugin. Adding the same id again later is a newer live entry. Tombstones are kept (they are small).
- Reading a stored or received list drops any entry whose id, source or checksum is not valid (below).

## Install-time commands (ruling 3)

Some marketplace plugins are installed by running a command (a command source, or the `headersHelper` that fetches an archive). `claude plugin install --json` refuses to run it without a confirmation and reports it as `shownCommand` with a `sha256`; `--accept-command <sha256>` approves exactly that command for that plugin and catalog.

- Switchboard shows the command and its checksum when the developer looks at the plugin; **Install everywhere** stays disabled until **I approve this command** is ticked. The approved sha256 (and the command's text, for display) is stored with the entry.
- Every account on every computer installs with `--accept-command <approved sha>`.
- When a run reports a **different** sha256 (the marketplace changed the command), that account is **not** installed: it shows *Needs approval again* with the new command and checksum. **Approve this command** stores the new sha (a newer entry, so it travels to every computer) and the accounts install again.
- The CLI ignores `--accept-command` inside a Claude Code session (it detects `CLAUDECODE` / `CLAUDE_CODE_*`). The reconciler's children never carry those variables (`childEnv`, the same scrub as a session's process).

## The reconciler

`PluginService` (`src/server/plugins/service.ts`) makes each target account match the list:

- **Targets:** every enabled Claude Code account whose status (`claude auth status`, `AccountService.check`, cached 60 s) is *signed in*: the Default (its own environment, `CLAUDE_CONFIG_DIR` from the base environment if set) and each profile folder (`CLAUDE_CONFIG_DIR=<folder>`).
- **Per account** (`planReconcile`, pure): read `claude plugin list --json` and `claude plugin marketplace list --json`; then
  - `claude plugin marketplace add <source> --json` when a list plugin's marketplace is missing (once per marketplace);
  - `claude plugin install <id> --scope user --json [--accept-command <sha>]` for each list plugin that is missing **or installed but disabled** (the CLI's install enables a disabled plugin, observed; ASSUMED D194-disabled);
  - `claude plugin uninstall <id> --scope user --json` for each tombstoned plugin that is installed (`not_installed` counts as done);
  - an install answered `not_found` when the marketplace has a source and was not added in this run: the marketplace is added and the install tried once more (the shared `settings.json` may declare a marketplace the account never fetched).
- **Left alone:** plugins installed by hand that are not on the list (ASSUMED D194-hand-installed; shown as *On this account only* with **Add everywhere**), the CLI's own built-in plugins (`…@builtin`), project- and local-scope plugins.
- **When:** at start (only once the list has an entry, removals included: with an empty list no account is read and no CLI runs until Settings › Plugins is first opened, which reads the accounts for their hand-installed plugins), when the list changes (here, or merged from a paired computer), when an account is added, enabled or changes (`AccountService.onLocalChange`), when a paired computer comes online (the exchange, which reconciles what it brings), and on **Retry**.
- **One run at a time**, accounts one after another (so two CLIs never write the shared `settings.json` together); a change during a run makes it run once more after. It runs off every request path (a route only queues it).
- **Bounded:** every command goes through `runCommand` (`spawn(cmd, args, { shell: false })`, the configured `claude` command of D62's registry, cwd = the data folder) with a 60 s limit for reads and 5 min for `marketplace add` / `install` / `uninstall` (they clone and fetch), and an 8 MiB output cap.

Marketplaces are never removed by the reconciler (other plugins may use them; ASSUMED D194-marketplaces). Plugin options a plugin declares (`userConfig`, "N options not yet set") are not set by Switchboard: the developer sets them with `/plugin configure` (they live in the shared settings).

## Status

Each computer keeps its own status (`MachinePluginStatus`): per account, per list plugin `installed`, `pending`, `failed` (the CLI's message) or `needs-approval` (with the command), the account's hand-installed plugins, and an account-level error when its plugins could not be read at all (for example `node` missing). Paired computers report theirs in the exchange.

Settings › Plugins shows, for each plugin and each computer, **Installed on N of M accounts** (with *to do* / *installing…*, *offline, last known*, *An older Switchboard: not kept in sync*, *Not reported yet*), the problems by account with the CLI's message, **Retry** when something failed, and *Needs approval again* with **Approve this command**.

**Running agents** load plugins only when they start. After this computer installs or uninstalls something, Settings › Plugins shows: "Agents started before this pick it up when they restart (Pause + Start)." Switchboard never restarts agents for a plugin change.

## Settings › Plugins (v2)

`src/web/v2/settings/PluginsSection.tsx` (model: `plugins-model.ts`):

1. **Add a plugin:** a marketplace (`owner/repo`, a git URL or an https URL) → **Show its plugins** lists what it offers (`claude plugin list --available --json` after `claude plugin marketplace add`); pick one, or type `name@marketplace` (an empty marketplace field means one Claude Code already has).
2. **Look at it:** what the plugin contains (`claude plugin details <id>`: skills, agents, hooks, MCP and LSP servers, the token cost), or its install-time command with the checksum to approve.
3. **Install everywhere** adds it to the list.

Looking at plugins never touches an account: it runs in a scratch config folder Switchboard owns, `<dataDir>/plugin-catalog` (`CLAUDE_CONFIG_DIR` pointed there). The plugin is installed there **without** accepting any command, so a plugin that declares one reports it instead of running it; `plugin details` works only on an installed plugin, so a plugin with a command shows its components only once approved. When no source is given, the marketplace's source is looked up in the catalog folder and then in each account's `marketplace list`; a marketplace added from a local folder is refused (`422 local-marketplace`: a path means nothing on another computer).

## Paired computers

`POST /api/plugins/shared` (peer API, `PEER_API_ALLOW`; pairing is the trust, as D63-peer-routes and D98): every 60 s, at once when a computer comes online and shortly after a change (of the list, or after a reconcile run), each online computer gets this computer's list and status and answers with its own. Both merge the lists (last writer wins per entry) and keep the other's status; what a computer took is reconciled there and passed on to its other paired computers. A computer before D194 answers 403 / 404 and is shown as an older Switchboard. Without the peer header (this computer's own UI) the route answers 403 `peer-only`.

## Security

- Settings › Plugins' routes are local-only for devices (`DEVICE_REFUSED`: `/api/plugins…`, like the account routes): a phone never installs anything on a computer.
- Only the exchange is on the peer allow-list. It carries plugin ids, marketplace sources, approved checksums and commands, account names and install states: never a credential.
- Nothing reaches an argv that is not validated: plugin ids `[A-Za-z0-9._-]+@[A-Za-z0-9._-]+` (neither part starting with `-` or `.`), marketplace sources (`owner/repo[#ref]`, `https://` / `http://` / `ssh://` URLs without a user name or password, `git@host:path`; never a leading `-`, whitespace, a shell metacharacter or a local path), checksums (64 lower-case hex). The checks run when the list is read, when a request arrives and again in `PluginCliRunner`.
- Switchboard reads and writes plugin state only through the CLI's own commands: it never reads a credential, never hand-edits `installed_plugins.json` or `settings.json`.

## Routes

`docs/handoff/contracts/local-api.md` → *Plugins (D194)*: `GET /api/plugins`, `POST /api/plugins/catalog`, `POST /api/plugins/preview`, `POST /api/plugins`, `DELETE /api/plugins/{id}`, `POST /api/plugins/{id}/approve`, `POST /api/plugins/retry`, `POST /api/plugins/shared`.

## CLI shapes (observed with Claude Code 2.1.337, 2026-12-14)

Observed with `CLAUDE_CONFIG_DIR` pointing at a fresh temp folder (deleted afterwards), with the developer's example marketplace `DietrichGebert/ponytail` and a local probe marketplace declaring a command source. `plugin details` has no `--json`.

- `claude plugin list --json` → `[{ "id": "ponytail@ponytail", "version": "5.4.0", "scope": "user", "enabled": true, "installPath": "…", "installedAt": "…", "lastUpdated": "…", "projectEnabled": false, "hasUserConfig": true }, { "id": "cc-plugin-verbs@builtin", "version": "unknown", "scope": "user", "enabled": true, "displayName": "Spinner verbs", "summary": "…", "category": "interface", "defaultEnabled": true }]`
- `claude plugin list --available --json` → `{ "installed": [ …as above ], "available": [{ "pluginId": "ponytail@ponytail", "name": "ponytail", "description": "…", "marketplaceName": "ponytail", "source": "./" }, { "pluginId": "superpowers@anthropic-plugin-directory", …, "version": "7.1.0", "source": { "source": "url", "url": "…", "sha": "…" } }] }` (a marketplace the CLI has built in is listed without being added).
- `claude plugin marketplace list --json` → `[{ "name": "ponytail", "source": "github", "repo": "DietrichGebert/ponytail", "installLocation": "…" }]`
- `claude plugin marketplace add <source> --json` → last stdout line `{ "command": "marketplace-add", "outcome": "ok", "marketplace": "ponytail", "message": "… Successfully added marketplace: ponytail (declared in user settings)" }`; unreachable: `{ "command": "marketplace-add", "outcome": "failed", "message": "Fetching the marketplace from GitHub failed on both attempts. …", "failureCode": "error_not_found" }`, exit 1.
- `claude plugin install <id> --json` → `{ "command": "install", "outcome": "ok", "plugin": "ponytail@ponytail", "pluginId": "ponytail@ponytail", "scope": "user", "message": "Successfully installed plugin: … \n4 userConfig options not yet set — …", "unsetOptionCount": 4 }`; again: `"message": "Plugin \"ponytail@ponytail\" is already installed (scope: user)", "installedVersion": "5.4.0", "availableVersion": "5.4.0"`; installed but disabled: installs and enables it (`outcome: ok`); unknown plugin: `{ "outcome": "failed", "message": "Plugin \"nope\" not found in marketplace \"ponytail\"", "failureCode": "not_found" }`, exit 1.
- A command source without (or with a wrong) `--accept-command`: human lines first (`"cmdp" is installed by running a command from marketplace "cmdmk" on this machine:` / the command / `--accept-command does not name the command shown above …`), then `{ "command": "install", "outcome": "failed", "plugin": "cmdp@cmdmk", "scope": "user", "message": "… has not been reviewed yet, so it was not run. …", "failureCode": "command_source_refused", "shownCommand": { "kind": "command_source", "pluginId": "cmdp@cmdmk", "command": "echo hello", "mode": "copy", "catalogRevision": "sha256:…", "acceptCommandMatched": false, "sha256": "f691…2e51" } }`, exit 1. With the right sha inside a Claude Code session: `--accept-command is ignored inside a Claude Code session`, the same refusal with `"acceptCommandMatched": true`. With the right sha outside one, the command runs.
- `claude plugin uninstall <id> --json` → `{ "command": "uninstall", "outcome": "ok", … }`; not installed: `{ "outcome": "failed", "message": "Plugin \"…\" not found in installed plugins", "failureCode": "not_installed" }`, exit 1.
- `claude plugin enable <id> --json` when already enabled → `{ "outcome": "failed", "failureCode": "already_in_goal_state", "alreadyInGoalState": true }`, exit 1.
- Failed `--json` runs also print a `✘ Failed to …` line on stderr; Switchboard reads the last stdout line that is a JSON object with `outcome`.

## Tests

The fake CLI's `plugin` / `plugin marketplace` (`tools/fake-claude/plugins.ts`, `docs/fake-claude.md` → *Plugins*): state in the config folder, a catalog file (`FAKE_CLAUDE_PLUGIN_CATALOG`) whose command text sets the checksum, and failures by environment or per folder (`.fake-plugin-fail`: `node-missing`, `marketplace-unreachable`).

- `tests/core/plugins.test.ts`: validation, the merge (tombstones, last writer wins), the reconcile plan, the CLI JSON, progress.
- `tests/server/plugins/reconcile.test.ts`: two (and three) account folders, an uninstall that reaches all, approval and approval again, a new account catching up, per-account errors and Retry.
- `tests/server/peers/plugins.test.ts`: two Switchboards paired on loopback exchange the list and each reconciles.
- `tests/web/v2-plugins.test.ts`, `tests/e2e/v2-plugins.spec.ts`: Settings › Plugins.

## Later

Codex and OpenCode plugins (the list already carries `cli`); updating installed plugins to a newer version (`claude plugin update`); setting a plugin's options from Switchboard; removing marketplaces no list plugin uses.

## "Turn on the plugin …?" in open agents (2026-12-15)

Claude Code asks every session that was open when a plugin was installed: *Turn on the plugin `<id>`? It was installed while this session was open.* (an `AskUserQuestion` with `metadata.source` `mod_hot_reload`). For a plugin on the list (not removed), the developer already chose to have it everywhere, so the supervisor answers **Turn it on** itself (`sharedPluginTurnOn` in `src/core/plugins.ts`) and the chat shows *Turned on the plugin `<id>` (installed everywhere from Settings › Plugins)*. Any other plugin's question, and every other question, still goes to the developer. Tests: `tests/core/plugins.test.ts`.
