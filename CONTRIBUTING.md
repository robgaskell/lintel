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

## Translating Lintel

Lintel keeps all its words in one catalog for each language, in `src/lib/i18n/`. English is
`en.ts` and German is `de.ts`. Open an issue before you start a new language.

### Add a language

1. Copy `de.ts` to `<tag>.ts`, where `<tag>` is the language's tag, such as `fr` or `pt-BR`.
   The file exports one `LanguageInfo`: the `tag`, the `nativeName` (the language's name in
   itself, such as `Français`) and the `messages`.
2. Copy `de.rules.ts` to `<tag>.rules.ts`. It holds the lint rule descriptions and exports
   two objects, named after the tag: `<tag>Rules`, such as `frRules` (or `ptBRRules` for
   `pt-BR`), with your text, and `<tag>RulesFrom`, such as `frRulesFrom`, with the English
   each line was translated from.
   `<tag>.ts` spreads `<tag>Rules` into its messages, as `de.ts` does. Write this file by
   hand: `scripts/gen-lint-rules.mjs` writes only `en.rules.ts`.
3. Register the language in `src/lib/i18n/index.svelte.ts`: import it and add it to
   `registry`. Settings > Appearance > Language then lists it by its `nativeName`.
4. Add your language to the list in the "ships German" test in `i18n.test.ts`. Copy
   `de.test.ts` to `<tag>.test.ts` and change its German to your language.

### Keys and values

Each entry has a key, such as `'status.saved'`, and a value. Keep every key as English has
it and translate only the value. Do not add a key that `en.ts` lacks.

- **Placeholders.** `{title}` and other names in braces are filled in by Lintel, such as
  `'{title}, Vorschau'`. Keep the names as they are. You may move one or leave it out, but
  not add one English lacks.
- **Plurals.** A count has one form for each plural category, such as
  `{ one: '{n} Wort', other: '{n} Wörter' }`. `{n}` is the count, written the way your
  language writes numbers (1.234 in German). Give every form your language needs. In Node
  or a browser console, `new Intl.PluralRules('<tag>').resolvedOptions().pluralCategories`
  lists them. Polish, for example, needs `one`, `few`, `many` and `other`.
- **Markup.** Some sentences hold a part shown as a button, a link or bold text, marked like
  `<open>Open a file</open>`. Use the same names as English, with none left out and none
  added. `pnpm test` checks the names only, not how often each one appears, so use each name
  as often as English does. Translate the text between the marks, and move them where your
  sentence needs them.
- **Access keys.** In menu labels, `&` marks the letter that Alt and that letter choose on
  Windows and Linux, such as `'&Kopieren'`. macOS hides it. Use at most one `&` in a label,
  where English has one, and never give two items in one menu the same letter. **A real `&`
  must be written `&&`**, such as `'Suchen && Ersetzen'`. A single `&` turns the next letter
  into an access key and the `&` disappears.
- **Names that hold what a control shows.** A screen reader name must contain the words on
  screen, so voice control can find it. For example, the tab badge Aktualisiert is in the
  tab's name "notes.md, aktualisiert". These tests check it: `Tab.test.ts`,
  `Outline.test.ts`, `DocPane.test.ts`, `names.test.ts`, `StatusBar.test.ts`,
  `LintList.test.ts`, `Toolbar.test.ts`, `SpellingSection.test.ts`,
  `WindowSidebar.test.ts`, `FilesPanel.test.ts` and your copy of `de.test.ts`. In the
  first ten, add your tag to the list of languages. In `FilesPanel.test.ts`, the test that
  puts New File and New Folder before Collapse All picks German's Collapse All title by
  hand: add yours there too. `FileTree.test.ts` checks the German row names in two tests
  of their own ("label in name"): copy them for your language. Where a test
  lists the words each language shows, such as the tab badges in `Tab.test.ts`, add your
  language's words too.

### Run the checks

`pnpm test` runs every test. These are the ones a translator meets most:

- `src/lib/i18n/i18n.test.ts` fails when:
  - a key is missing or blank, which would show nothing or fall back to English
  - a value has the wrong shape, placeholders, markup or plural forms
  - `<tag>.rules.ts` lacks a rule
  - `<tag>RulesFrom` no longer matches the English in `en.rules.ts`. A changed English rule
    fails here until you check your line and copy the new English into `<tag>RulesFrom`.
- `<tag>.test.ts`, copied from `de.test.ts`, fails when two items in one menu share an
  access key, or a label has more than one `&`.

`en-XA` is a made-up language for tests only. It wraps every entry in ⟦…⟧ and makes it
40 % longer, so any English that is not in the catalog stands out. You cannot choose it in
the app. Run its checks with:

```
pnpm vitest run src/lib/i18n/window.xa.test.ts src/lib/i18n/settings.xa.test.ts
```

These tests run without a real screen, so they cannot show text that is cut off. To check
that your words fit, build Lintel as AGENTS.md says ("Running the app") and follow the
"Languages" section of [docs/smoke-test.md](docs/smoke-test.md).

## Licence

Lintel is released under the [MIT licence](LICENSE). By opening a pull request, you agree
that your change is released under the same licence.

Everyone taking part follows the [code of conduct](CODE_OF_CONDUCT.md).
