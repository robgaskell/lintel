# Releasing Lintel

Pushing a tag such as `v0.1.0` runs `.github/workflows/release.yml`. It builds every installer, signs the updates and creates one **draft** release. Nothing reaches users until you publish the draft.

You do not make the tag. When you merge the pull request that changes the version, `.github/workflows/tag.yml` tags it and starts the release.

## Before you release: write the release notes

The draft's notes are the version's section of `CHANGELOG.md`. The release script adds links to the README's install steps, the known issues, the code signing policy and the changes since the last version. Do not write those links yourself.

While you work, list each change under `## [Unreleased]`, in `### Added`, `### Changed` or `### Fixed`. To release, make these edits in the commit that changes the version (see "2. Make the new version" under "Testing the updater"):

1. Rename `## [Unreleased]` to the version and today's date, such as `## [0.2.2] - 2026-12-05`. A one-line summary under it is optional.
2. Add a new, empty `## [Unreleased]` above it.
3. At the bottom of the file, point `[Unreleased]` at `compare/v0.2.2...HEAD`. Add a line for the version, such as `[0.2.2]: https://github.com/robgaskell/lintel/compare/v0.2.1...v0.2.2`.

To preview the notes for the version in `src-tauri/tauri.conf.json`:

```sh
node scripts/release.mjs notes
```

It fails if the version has no section, the heading has no date, or the section is empty. The release's first job, `notices and version`, runs the same check before any build, so a tag with no notes stops there. A manual run of the workflow checks it too.

## The signing key and your approval

The key that signs the updates lives in the repository's `release` environment (**Settings > Environments > release**), as two secrets: `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`.

If they are still repository secrets (**Settings > Secrets and variables > Actions**), move them:

1. Add both secrets to the `release` environment. GitHub never shows a secret's value, so paste each one from your own copy of the key file and its password.
2. Keep the repository secrets for now. A secret in the environment wins over a repository secret with the same name, so the next tag run signs with the environment's copies.
3. Once one tag run has passed `sign the updates`, which signs and then checks every signature, delete the two repository secrets.

If you lose your own copy of the key, installed copies of Lintel can never update again. Keep it safe outside GitHub.

Only the `sign the updates` job of a tag run uses the environment. It waits for your approval (step 2). The environment accepts `v*` tags only.

A manual run on a branch (**Actions > Release > Run workflow**) is a dry run. On a `v*` tag it is a real release, like the run `tag.yml` starts. Tags older than `tag.yml` hold an older `release.yml`, where every manual run is a dry run. A dry run builds everything, signs with a throwaway key and checks each signature against that key. It uses no environment or secret, needs no approval and releases nothing. It does not test the real key: the tag run checks that before it creates the draft.

## 1. Merge the version pull request

Make the pull request as in "2. Make the new version" under "Testing the updater", and merge it. Then:

1. CI runs on the merge commit on `main`, and `tag.yml` starts too, because the commit changes `src-tauri/tauri.conf.json`.
2. If the tag `v<version>` does not exist yet, `tag.yml` waits up to 90 minutes for CI on that commit. If GitHub fails a CI job because no runner took it, `tag.yml` re-runs the failed jobs, up to twice.
3. When CI passes, `tag.yml` tags the commit and starts `release.yml` on the tag.

For other runs, `rerun.yml` re-runs jobs no runner took, once.

Merge nothing else until the release has started. A newer push to `main` cancels CI on the version commit, and `tag.yml` then stops with an error.

Set `new` to the version, such as `0.2.0`. The steps below use it:

```sh
new=0.2.0
```

### Once only: let GitHub Actions make tags

The **release tags** ruleset lets only admins create `v*` tags, so `tag.yml` fails at "Tag the commit" until you allow it:

1. Open **Settings > Rules > Rulesets > release tags**.
2. Untick **Restrict creations** and save. Update, deletion and force-push stay blocked, so a tag, once made, cannot be moved or removed.

### If no tag appears

If `tag.yml` failed, its error says why. Fix the cause, then run it again on `main` (**Actions > Tag > Run workflow**). It tags `main`'s newest commit once CI passes on it.

To tag by hand instead, tag `main`'s merge commit, never the pull request branch's last commit. The release stops unless `ci.yml` succeeded on the exact commit you tag, so check it first. Two kinds of commit have no CI run of their own:

- a commit pushed together with later ones (only the last commit of a push is checked)
- a commit that changes only `docs/` or `.md` files

```sh
git fetch origin
sha=$(git rev-parse origin/main)
gh run list --workflow ci.yml --commit "$sha" --status success   # must list a run
git tag "v$new" "$sha"
git push origin "v$new"
```

If that lists nothing, run CI on it and wait for it to pass. This works while the commit is still the newest on `main`:

```sh
gh workflow run ci.yml --ref main
gh run watch "$(gh run list --workflow ci.yml --limit 1 --json databaseId --jq '.[0].databaseId')"
```

A tag you push starts the release itself. The tag must be `v` plus the `version` in `src-tauri/tauri.conf.json`, and it must be on `main`. The release stops before any build if it is not. If `tag.yml` made the tag but did not start the release, start it with `gh workflow run release.yml --ref "v$new"`.

## 2. Approve signing, then check the run

Each release waits for your approval before it signs.

1. When the four `build` jobs have passed, open the run on the Actions page and choose **Review deployments**.
2. Tick `release` and choose **Approve and deploy**. Only then does `sign the updates` start and read the signing key.

Approve within 3 days of the builds. The workflow keeps the built files for 3 days (`retention-days: 3`), and signing needs them. After that, re-run the whole workflow (`gh run rerun <run-id>`) and approve the new run. If the run is still waiting for approval, cancel it first (`gh run cancel <run-id>`), as `gh run rerun` cannot re-run it.

Every job in the run must pass: `notices and version`, the four `build` jobs, `sign the updates` and `draft release`. The last step of `draft release`, "Check there is one draft and its files verify", checks that:

- there is exactly one release for the tag, and it is a draft
- the draft has 14 files: the `.dmg`, the macOS update archive, the `.exe`, two `.deb` and two `.rpm` packages, a `.sig` file for each of those six updates, and `latest.json`
- `latest.json` names all 10 platforms, and each signature matches its file, the app version, and the key in `tauri.conf.json`

To see the draft from a terminal:

```sh
gh release list
gh release view "v$new"
```

`gh release view` should find a draft by its tag. If it says the release is not found, `gh release list` still shows it, and the draft is on the Releases page.

## If the draft release job fails

The signed files are kept with the run for 3 days. Within that time, fix the cause, delete any draft the failed job left, and re-run only the failed job:

```sh
gh release delete "v$new" --yes    # only for the failed draft of the version being released
gh run rerun <run-id> --failed
```

After 3 days the files are gone. Re-run the whole workflow instead (`gh run rerun <run-id>`). It builds and signs everything again, and signing waits for your approval again.

## 3. Smoke test, then publish

1. Download the draft's builds (`gh release download "v$new"`, or from the Releases page) and run `docs/smoke-test.md` with them.
2. Check the draft's notes, which come from `CHANGELOG.md`. If they need a change, edit the draft and fix `CHANGELOG.md` on `main` too.
3. Publish the draft on the Releases page. Only then do the download links in `latest.json` work, so installed copies of Lintel see the update only after you publish.

## Testing the updater

Test each release just after you publish it, before you announce it: check that the version before it updates itself to the new one. The updater can only be tested once a release is published, because Lintel reads `latest.json` from the newest published release. If the update fails, people on the old version can only get a fix by downloading Lintel again.

Below, the old version is the one people have installed, such as `0.1.0`. The new version is the one you are releasing, such as `0.2.0`.

### 1. Install the old version

Install the old version from its published release on macOS, Windows and Linux, and open it once on each.

### 2. Make the new version

`main` is protected, so the new version goes in by pull request. Start a branch from the newest `main` before you change anything. Set `new` to the new version first:

```sh
new=0.2.0
git fetch origin
git switch -c "release/v$new" origin/main
```

Change the version from the old one to the new one in all three files:

- `src-tauri/tauri.conf.json` (`"version"`): the tag and `latest.json` must match it
- `src-tauri/Cargo.toml` (`version` under `[package]`)
- `package.json` (`"version"`)

Turn `## [Unreleased]` in `CHANGELOG.md` into the new version, as in "Before you release: write the release notes". Then update `src-tauri/Cargo.lock`, check that nothing else changed, and open a pull request:

```sh
cargo check --manifest-path src-tauri/Cargo.toml
git diff --stat    # the three files, CHANGELOG.md and src-tauri/Cargo.lock only
git commit -am "Version $new"
git push -u origin "release/v$new"
gh pr create --base main --title "Version $new" --body "Version $new"
```

Merge it when CI passes, then follow steps 1 to 3 above.

### 3. Check the update on each system

On each system where the old version is installed:

1. Open Lintel. It checks 10 seconds after it starts and downloads the update. The status bar then shows **Update ready: restart**. To check at once, open **Settings > Updates** and choose **Check now**.
2. Type in a document without saving, then choose **Update ready: restart**. Lintel asks about the unsaved change. Choose **Cancel**. Lintel keeps running and the update stays ready.
3. Choose **Update ready: restart** again and save the change. On Linux, enter your password when asked. Lintel installs the update and opens again with the same windows and tabs.
4. **Settings > Updates** shows **Lintel** and the new version, and **Check now** says Lintel is up to date.

If a step fails, do not announce the release. Fix the cause and test again with the next version.
