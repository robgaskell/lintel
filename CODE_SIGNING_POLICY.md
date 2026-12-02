# Code signing policy

Free code signing provided by [SignPath.io](https://about.signpath.io), certificate by
[SignPath Foundation](https://signpath.org)

## What is signed

Lintel's Windows installer is signed with the SignPath Foundation certificate. Windows
shows "SignPath Foundation" as its publisher.

The macOS and Linux builds are not signed this way. Every update, on every system, is also
signed with Lintel's own update key, and Lintel installs an update only if that signature
checks out.

## How a release is built and signed

1. Each release is built from a tag on `main` by
   [`release.yml`](.github/workflows/release.yml), on GitHub-hosted runners. Nothing is
   built on a personal computer.
2. The signing step waits until the approver below approves that release.
3. The signed files are published on the [Releases page](https://github.com/robgaskell/lintel/releases).

## Team roles

- Committers and reviewers: [robgaskell](https://github.com/robgaskell). A change from
  anyone else is merged only after a committer reviews it in a pull request.
- Approvers: [robgaskell](https://github.com/robgaskell).

Everyone with these roles uses two-factor authentication on GitHub and SignPath.

## Privacy

Lintel has no telemetry. It reaches the network in only two cases:

- **Update check.** Lintel downloads `latest.json` from github.com 10 seconds after it
  starts and then once a day, and downloads an update when there is one. The request
  carries nothing about you or your files. Like any web request, it shows GitHub your IP
  address. To turn it off, open Settings > Updates and turn off **Check for updates
  automatically**.
- **Web images.** A document's images from the web load only when you choose to load them.

GitHub's handling of these requests is covered by the
[GitHub General Privacy Statement](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement).
