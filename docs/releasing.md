# Releasing Lintel

A tag such as `v0.1.0` runs `.github/workflows/release.yml`. It builds every installer,
signs the updates, and creates one **draft** release. Nothing reaches users until you
publish the draft.

## 1. Pick a commit whose CI passed

The release stops unless `ci.yml` succeeded on the exact commit you tag. Two kinds of
commit have no CI run of their own:

- a commit pushed together with later ones (only the last commit of a push is checked)
- a commit that changes only `docs/` or `.md` files

Check the commit, here `main`'s newest:

```sh
git fetch origin
sha=$(git rev-parse origin/main)
gh run list --workflow ci.yml --commit "$sha" --status success
```

If that lists nothing, run CI on it first and wait for it to pass. This works while the
commit is still the newest on `main`:

```sh
gh workflow run ci.yml --ref main
gh run watch "$(gh run list --workflow ci.yml --limit 1 --json databaseId --jq '.[0].databaseId')"
```

## 2. Tag it

The tag must be `v` followed by the `version` in `src-tauri/tauri.conf.json`. Set `new` to
that version once, such as `0.2.0`, and use it in steps 2 to 4:

```sh
new=0.2.0
git tag "v$new" "$sha"
git push origin "v$new"
```

## 3. Check the run

In the run on the Actions page, every job must pass: `notices and version`, the four
`build` jobs, `sign the updates` and `draft release`. The last step of `draft release`,
"Check there is one draft and its files verify", must pass. It checks that:

- there is exactly one release for the tag, and it is a draft
- the draft has 14 files: the `.dmg`, the macOS update archive, the `.exe`, two `.deb` and
  two `.rpm` packages, a `.sig` file for each of those six updates, and `latest.json`
- `latest.json` names all 10 platforms, and each signature matches its file, the app
  version, and the key in `tauri.conf.json`

To see the draft from a terminal:

```sh
gh release list
gh release view "v$new"
```

`gh release view` should find a draft by its tag. If it says the release is not found,
`gh release list` still shows it, and the draft is on the Releases page.

## If the draft release job fails

The signed files are kept with the run for 3 days. Within that time, fix the cause, delete
any draft the failed job left, and re-run only the failed job:

```sh
gh release delete "v$new" --yes    # only for the failed draft of the version being released
gh run rerun <run-id> --failed
```

After 3 days the files are gone. Re-run the whole workflow instead
(`gh run rerun <run-id>`), which builds and signs everything again.

## 4. Smoke test, then publish

Download the draft's builds (`gh release download "v$new"`, or from the Releases page) and
run `docs/smoke-test.md` with them.

Then check the draft's notes and publish it on the Releases page. Only then do the
download links in `latest.json` work, so installed copies of Lintel see the update only
after you publish.

## Testing the updater

The updater can only be tested once a release is published, because Lintel reads
`latest.json` from the newest published release. So test each release just after you
publish it: check that the version before it updates itself to the new one, before you
announce the release. If the update fails, people on the old version have no way to get a
fix except by downloading Lintel again.

Below, the old version is the one people have installed, such as `0.1.0`, and the new
version is the one you are releasing, such as `0.2.0`.

### 1. Install the old version

Install the old version from its published release on macOS, Windows and Linux, and open
it once on each.

### 2. Make the new version

Change the version from the old one to the new one in all three of these files:

- `src-tauri/tauri.conf.json` (`"version"`): the tag and `latest.json` must match it
- `src-tauri/Cargo.toml` (`version` under `[package]`)
- `package.json` (`"version"`)

Then update `src-tauri/Cargo.lock`, check that nothing else changed, and commit. Set `new`
to the new version first:

```sh
new=0.2.0
cargo check --manifest-path src-tauri/Cargo.toml
git diff --stat    # the three files and src-tauri/Cargo.lock only
git commit -am "Version $new"
git push origin main
```

Wait for CI to pass on that commit, then tag `v$new` and publish it with steps 1 to 4
above (`git tag "v$new" "$sha"`).

### 3. Check the update on each system

On each system where the old version is installed:

1. Open Lintel. It checks 10 seconds after it starts and downloads the update; the status
   bar then shows **Update ready: restart**. To check at once, open **Settings > Updates**
   and choose **Check now**.
2. Type in a document without saving, then choose **Update ready: restart**. Lintel asks
   about the unsaved change. Choose **Cancel**: Lintel keeps running and the update stays
   ready.
3. Choose **Update ready: restart** again and save the change. On Linux, enter your
   password when asked. Lintel installs the update and opens again with the same windows
   and tabs.
4. **Settings > Updates** shows **Lintel** and the new version, and **Check now** says
   Lintel is up to date.

If a step fails, do not announce the release: fix the cause and test again with the next
version.
