# Desktop Restoration

The technical results for stages 01–12 were accepted on 10 December 2026. This checkpoint closes the Desktop restoration phase before separate Context Engine V2 (CE2) recovery and qualification work. The accepted Desktop code ends at `9912c51`. The last published checkpoint at the time of this handoff was `266e841`.

## Completed stages

| Stage | Checkpoint | Accepted technical result |
| --- | --- | --- |
| 01 · AGENTS.md | `53bd75e` | Read, generate, preview, edit, copy and export the document. Creating or replacing the root file requires native confirmation and narrowly scoped, single-use write authorization. |
| 02 · Projects and Scanners | `5e7e3f3` | Preserve the latest successful scan and readiness after restart. Detect environment templates from metadata, improve package-manager detection, report scan progress and recover READ on existing registrations. |
| 03 · Context Builder and Task Packs | `5503540` | Recover READ from Builder, copy the selected format and revision, and restore the centered Markdown preview, editor and document controls. |
| 04 · Git and scan comparison | `266e841` | Restore read-only Git status and diff summaries, Scope Review and Create from Changes. Persist structural scan comparison separately from Git. |
| 05 · Project Memory | `08ed5b9` | Isolate memory by project, restore search and validation, and include selected notes in Desktop Task Packs and revision snapshots. |
| 06 · Agents, Templates and Rules | `2468191` | Keep task-level agent selection distinct from the default, enforce template compatibility and instruction limits, and recover catalog loading and CRUD feedback. |
| 07 · Reports and Validation Lab | `accccf0` | Restore protected exports, independent data-source states and retries, consistent counts, and Validation Lab results scoped to the current project and manifest. |
| 08 · Settings | `3046bf5` | Preserve settings drafts through failures, persist Desktop shortcuts across restarts, and label unavailable capabilities accurately. |
| 09 · GitHub | `c9fde1e` | Restore Device Flow with encrypted token storage, public-repository linking by registration ID, and read-only Issues import into editable drafts with provenance. |
| 10 · Discord Rich Presence | `70e0a71` | Restore opt-in activity, trusted RPC payloads, reconnect handling, a session timer and bounded cleanup. Technical QA used simulated RPC. |
| 11 · Windows integrations | `d37a5a5` | Restore per-profile instance locking, acknowledged Quick Action delivery, explicit folder READ, opt-in notifications and localized Jump List registration. |
| 12 · Local MCP | `9912c51` | Restore the authorized stdio bridge, isolated SDK self-test, and Task Pack creation with per-request native approval. Historical explanations use the revision's saved Project Memory. Desktop owns SQLite. |

## CE2 boundary

The tracked trees under `server/src/contextEngineV2/` and `server/src/contextComposer/` are identical at the integrated baseline `b2e6be7`, the accepted Onboarding checkpoint `840c7d7`, the published Desktop checkpoint `266e841`, and the accepted Desktop tip `9912c51`. Git history shows no changes in either tree across stages 01–12. The two local historical pilot files are outside the checkpoints.

Desktop integration changed around those trees. In stage 12, `server/src/desktop/taskPackAnalysis.ts` binds a Desktop MCP review to current authorization, and `localTaskPacks.ts` rechecks it at publication. CE2 still decides whether automatic selection can proceed. A `v2_review_required` result opens the standard Context Review before the user can save a revision. The isolated GitHub and MCP scenarios exercised that path. Automatic generation and Scope Review still require product acceptance after CE2 qualification.

## Deferred acceptance and technical debt

- **Authoring.** Complete manual acceptance of Context Builder generation, Scope Review, Project Memory, Agents, Templates and Rules after CE2 qualification. Continue Project Memory V2 and intelligent authoring after that qualification.
- **Local storage.** Root AGENTS.md writes use TxF on supported local NTFS volumes and fail safely when transactions are unavailable. Removing that dependency is separate work. Protected Reports export saves a new file to a fixed local NTFS volume outside protected app and project paths. Complete manual Reports acceptance before expanding analytics.
- **Git.** Verify Git reading on large repositories and add worktree support. A clean scan inventory indicates no detected structural changes. File contents and Git Working Tree state are separate.
- **Settings.** Complete manual Settings acceptance. Revisit Selector under CE2, AI providers and secure API key storage, profile backup, recovery and reset, and the Desktop update system. Shortcuts previously kept in temporary storage may need to be reassigned.
- **GitHub.** Complete manual Device Flow with a real account. Repository support is public-only and legacy links require relinking. Desktop has no issue write, Git init or origin-edit operation. Audit possible historical OAuth token exposure across prior storage, backups, logs and Git history separately.
- **Discord.** Verify real presence display, timer and cleanup. Custom Rich Presence image assets still require verification.
- **Windows.** Verify banners, Jump List, protocol registration, packaged launch, opening from File Explorer and the taskbar indicator on an installed build. Resolve the mixed-language startup toast in Toast System V2.
- **MCP.** Complete manual acceptance with a real Codex client and audit the bridge lifecycle and authorization before release. Local MCP and Task Pack creation start disabled. Creation writes to ContextForge storage and grants no project write access.
