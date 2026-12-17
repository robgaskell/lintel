# Working on Lintel

Lintel is a desktop Markdown editor with a linter: Tauri 2 (Rust) around a Svelte 5 and CodeMirror 6 front end. It runs on macOS, Windows and Linux.

## Layout

- `src/` — the front end. `App.svelte` is a document window; `src/settings/` is the Settings window.
- `src/lib/` — `editor` (CodeMirror), `render` (preview, find in Read), `lint`, `layout` (dockview panes, sidebar, outline), `files` (the Files tree, its file actions and path helpers), `docs` (open documents), `os` (menus, keys, updater, print), `export`, `i18n` (translation catalogs), `spell`, `a11y`, `ui`, `theme`, `settings`.
- `src-tauri/src/` — the Rust side: windows, menus, files, session, updater, single-instance and startup. `folders.rs` lists folders and makes, renames and trashes their items; `folder_watch.rs` keeps the tree up to date; `watch.rs` does live reload; `trash.rs` moves items to the Trash.
- `scripts/` — release and third-party notice scripts, with their own tests.
- `docs/` — `releasing.md`, `smoke-test.md` and `known-issues.md`. Update them in the same commit as any change they describe.
- `CHANGELOG.md` — every change a user or maintainer would notice adds a line under `## [Unreleased]`, in plain words. Each release's notes are made from its section.

## Versions

Use the pinned versions: node 24.16.0, pnpm 12.21.0 (`packageManager` in package.json), Rust 1.97.1, and the `tauri` crate 2.12.7. The npm packages `@tauri-apps/cli` and `@tauri-apps/api` have their own numbers; use the exact versions in package.json. Do not add an npm package or a crate unless the task asks for it. A build with a different tool version proves nothing.

## Before every push

All of these must exit 0:

```
pnpm test
pnpm svelte-check
pnpm test:scripts
node scripts/notices.mjs --check
cd src-tauri && cargo test && cargo clippy --all-targets -- -D warnings
```

CI runs the same checks on macOS, Windows and Ubuntu for every pull request.

## Rules

- Work on a branch and open a pull request against `main`. Never push to `main` directly. A pull request merges only when CI passes and the maintainer has approved it.
- Only the maintainer starts a release: merging a version bump makes `tag.yml` tag it and run `release.yml`. Never make a tag or run `release.yml` yourself. Never read or print a secret, and never touch the signing key.
- CI must cost nothing: standard runners only, and no scheduled jobs apart from CodeQL's default setup.
- Never commit `docs/specs`, `docs/plans`, `docs/research` or `.plan-execution`. They are git-ignored on purpose; never use `git add -f`.
- Settings and session files from earlier versions must still load.
- Never widen the Content Security Policy (CSP) in `src-tauri/tauri.conf.json`. It controls which scripts, styles and network sources the app's web view may load. Add a Tauri capability permission only when the change needs it, and say why in the pull request.
- All new UI meets WCAG 2.2 AA: labelled controls, keyboard use, visible focus and targets at least 24 by 24 px.
- Keep code comments short. Comment only on a reason, a rule or a trap.
- Show every new test failing before you add the fix it guards.

## Traps already found

- No test may reach a real exit, restart or `open`. Updater and relaunch code goes through a trait with a fake in tests. A mutant once made `cargo test` relaunch its own binary in a loop for 11 hours. In test builds the real AppHandle exit and restart panic, so a change in tauri's mock cannot start a real relaunch.
- `emit_to` sent from inside a Rust event listener loses its target for Rust listeners. Route through a function, not a nested emit.
- macOS 14 and later only lets an app come to the front if the app in front gives way. For the update relaunch, the old run exits and frees the single-instance lock, then runs `/usr/bin/open -n <bundle>`. A one-shot marker file tells the new run it was relaunched. The real exit adapter in `updater.rs` (freeing the lock, `exit`, `open`) is never built into tests. After any change there, update a real build through a local feed and check that the app relaunches and comes to the front.
- Put helpers used only on macOS behind `#[cfg(target_os = "macos")]`, or clippy fails on Linux and Windows with dead code.
- Windows checks out CRLF. Tests that read source files must handle `\r\n`.
- Ctrl+P and File > Print use Lintel's own print. On Windows, `browser_keys.rs` turns WebView2's browser keys off, so WebView2 no longer prints, finds, reloads or zooms by itself. A print the browser still starts (WebKitGTK on Linux, a right-click menu) goes through `listenBrowserPrint`, which fills `.print-root` on `beforeprint`; `print.css` hides everything else.
- On Windows and Linux a shortcut can reach Lintel twice: once from the page and once as the native menu's echo. `runOncePerPress` in `src/lib/os/menuKeys.ts` lets each press run once. Keep that true for any new menu item with a shortcut.
- Only the preview in a document pane renders task boxes as clickable (`renderMarkdown(text, { interactiveTasks: true })`). Export and print must not, or they carry `data-task-offset`.
- jsdom has no CSS Highlight API and no `scrollIntoView`. Test both the Highlight path and the `<mark>` fallback.
- The preview's patch replaces its children, so anything holding preview DOM nodes must re-run after each patch.
- On macOS and Windows the `trash` crate moves items to the real Trash or Recycle Bin, even under a scratch `HOME`. Trash goes through the `Trasher` trait in `trash.rs`, whose real adapter is never built into tests. No test may reach the real Trash or Recycle Bin, or a real Finder or Explorer reveal: mock `@tauri-apps/plugin-opener` in front-end tests.

## Running the app

Build a debug bundle under its own app identifier, so it can never hand a launch to an installed Lintel through the single-instance lock:

```
pnpm tauri build --debug --bundles app --no-sign -c '{"identifier":"com.robgaskell.lintel.dev","bundle":{"createUpdaterArtifacts":false}}'
```

Launch the binary inside the bundle with a scratch `HOME`.

- Never touch an installed copy of Lintel.
- Do not change the system's default app for `.md` files or click "Make default".
- Never use Settings > Files > Install command-line tool in a dev build, or the installed `lintel` command. On macOS and Linux the script it writes opens the installed app, not the dev build; on Windows it would point the installed `lintel` command at the dev build.
- Drive a dev app by its process ID, never by the app's name, which can reach an installed Lintel.
- An agent driving the app takes screenshots of the Lintel window only, never the full screen.
- Before a build, check free disk space with `df -h`. Delete scratch `target/` and `node_modules` folders when you are done.
