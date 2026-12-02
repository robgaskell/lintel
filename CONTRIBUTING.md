# Contributing to Lintel

Thank you for helping. This page says where each kind of help goes. How the code is laid
out, the tool versions and the checks are in [AGENTS.md](AGENTS.md).

## Report a bug or ask for a feature

- **Bug:** open an [issue](https://github.com/robgaskell/lintel/issues/new/choose) with the
  bug form. Say your system, the Lintel version (from **About Lintel**) and the steps that
  show the problem. Check [known issues](docs/known-issues.md) first.
- **Feature:** open an issue with the feature form. Say what you are trying to do, not only
  the change you want.
- **Question:** ask in [Discussions](https://github.com/robgaskell/lintel/discussions).
- **Security problem:** do not open an issue. Follow [SECURITY.md](SECURITY.md).

## Change the code or the docs

1. For anything bigger than a small fix, open an issue first, so we can agree on the change
   before you spend time on it.
2. Fork the repository and make a branch from `main`.
3. Use the pinned versions and run every check in AGENTS.md ("Before every push"). Each must
   pass.
4. Add a test that fails without your change. Add a line under `## [Unreleased]` in
   [CHANGELOG.md](CHANGELOG.md) for anything a user would notice.
5. Open a pull request against `main` and fill in its template.

CI runs on macOS, Windows and Linux. A pull request from a first-time contributor waits for
the maintainer to approve its CI run. The maintainer reviews every pull request and merges it
as one squashed commit.

## Licence

Lintel is released under the [MIT licence](LICENSE). By opening a pull request, you agree
that your change is released under the same licence.

Everyone taking part follows the [code of conduct](CODE_OF_CONDUCT.md).
