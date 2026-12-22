# Changelog

All notable changes to Lintel are listed here. The format follows
[Keep a Changelog 1.1.0](https://keepachangelog.com/en/1.1.0/), and Lintel uses
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

Each version's section becomes the notes of its GitHub release. See
[docs/releasing.md](docs/releasing.md).

## [Unreleased]

### Changed

- For maintainers: CI now runs on pull requests and on main only, not on every branch push. Each pull request had been running a second, Linux-only CI.

### Fixed

- For maintainers: the Rust tests of the Settings actions and of live reload no longer fail at random.

## [0.4.1] - 2026-12-20

A button in Files that opens the current file's folder, a visible selection on the cursor's line, and fixes found while taking the 0.4.0 screenshots.

### Added

- With no folder open, Files offers Open This File's Folder when the active tab is a saved file. It opens the folder the file is in, so you can see the files beside it.

### Changed

- With no folder open, Files shows its line and buttons in the middle of the panel.
- For maintainers: merging the pull request that changes the version now tags it and starts the release, once CI passes. CI and release jobs that no runner picked up are re-run by themselves.

### Fixed

- Pie chart slices take their colours from the theme's palette, and each stands out clearly from the page. In the dark theme the first slice was almost black.
- Right-clicking or double-clicking a row in Files or Outline no longer leaves part of its name selected.
- "0 lint warnings" in the status bar is shown in the bar's normal text colour, not the orange of a real warning.
- Recent files in an empty window show your home folder as `~` on macOS and Linux, as Recent folders in the sidebar already did.
- The Move to Trash question sits in the middle of the window. In a small window it scrolls, so all of it can be read.
- Clicking a row in Files on macOS no longer shows the keyboard focus ring on it.
- For maintainers: four front-end tests no longer fail now and then on a busy CI runner: the menu rebuild burst, the 5,000-row file tree, the spelling marks after a language change, and the KaTeX layout times.
- German: the notice about files missing from the last session now says „aus der letzten Sitzung“, as the one about a missing folder does.
- A click beside the Rename field in Files, on the blank part of its row, no longer closes the field and opens the file.
- In a small window, Recent folders in Files scroll inside the sidebar instead of running over the status bar.
- Hiding the sidebar while it has focus moves focus to the document, instead of leaving nothing focused.
- On macOS, right-clicking a misspelt word shows the spelling menu. The right-click selects the word, and Lintel took that as the cursor moving away, so no menu showed.
- The remote images banner in a narrow pane, such as Split in a small window, puts its buttons below its text, so none is cut off.
- The number on the button at the end of the tab strip is the number of tabs in that group, and its list shows them all. It used to count only the tabs out of view, so it changed as you scrolled the strip.
- If the folder open in Files is deleted, Files says "This folder is no longer there". On Windows it sometimes said instead that Lintel cannot watch the folder for changes.
- In Edit, a selection on the cursor's line now shows. The line's tint covered it, so a few words or a sentence looked unselected until the selection crossed a line break.

## [0.4.0] - 2026-12-15

### Added

- A sidebar with two views, Files and Outline, in place of the outline down the side of the window. Outline shows the document's headings as before. The sidebar stays when no document is open, and it folds to a narrow strip. View > Files (Cmd+Shift+E on macOS, Ctrl+Shift+E on Windows and Linux) and View > Outline (Cmd+Shift+O or Ctrl+Shift+O) show the sidebar in that view and move focus into it.
- Files shows the open folder as a tree you can use with the keyboard and a screen reader. It highlights the active tab's file, opening the folders above it, and shows ● after a file with unsaved changes.
- File > Open Folder…, File > Close Folder and recent folders. Open Folder… opens a folder in the sidebar's Files view, in place of any folder already open. File > Close Folder closes it. Open tabs stay either way, and the folder comes back when Lintel restarts. File > Open Recent, and Files when no folder is open, list the folders you opened last (5 unless Settings > Files > Recent files says otherwise); Clear Menu clears them along with the recent files.
- Folders opened from the command line (`lintel ~/notes`), a second launch or a drop on a window now open in the sidebar's Files view, with any files given alongside. A window opens one folder; the status bar says how many others were not opened.
- Files updates by itself when files or folders in the open folder are added, renamed or deleted outside Lintel. A folder opened by a network path (`\\server\share`), or one too large to watch, updates each time you return to its window instead. Some other network folders do not update by themselves; see known issues.
- New File and New Folder in the Files header make a Markdown file or a folder in the open folder. Type the name in the field that opens in the tree; `.md` is added to a name with no extension. A name that would not work on every computer, or that is already taken, is refused with the reason under the field. A new file opens in a tab. Press F2 on a row to rename a file or folder in the same way; open tabs follow, with any unsaved changes, in every window. A rename to the name of a file that is still open in a tab is refused.
- Move to Trash moves a file or folder from Files to the Trash, or the Recycle Bin on Windows. Lintel never deletes anything for good: if the move fails, it says why and the item stays where it was.
- Right-click a file or folder in Files for Open, Open to the Side, New File, New Folder, Rename…, Move to Trash, Reveal in Finder (Show in Explorer or Show in Folder) and Copy Path. Right-click the Files header or the space below the list for New File, New Folder and Collapse All. Shift+F10, or the Menu key on Windows and Linux, opens a row's menu from the keyboard.

### Changed

- View > Show Outline is now View > Show Sidebar, and the toolbar's Outline button is now its Sidebar button.

### Fixed

- On macOS with two windows, File > Open… no longer acts in the other window when you click a window and open the File menu at once.

## [0.3.0] - 2026-12-09

### Added

- Screen readers now name each editor and preview after its file, such as "notes.md, Markdown source" and "notes.md, preview". A second view of the same file adds "view 2", and the names follow Save As.
- A document window's title now names the active tab, such as "notes.md — Lintel", so screen readers, the taskbar and window switchers can tell windows apart. It is "Lintel" when no tab is open.
- The editor or preview that has focus now shows a thin accent line along its top, so you can see where your keys will go. The current-line highlight shows only in the editor that has focus.
- Each Settings section now shows its name as a heading at the top. Choosing a section in the sidebar moves focus to that heading, so a screen reader says where you are.
- A status bar notice with more to say, such as why a file did not open, is now a button. Press it to see the details in a panel above the status bar; Escape closes the panel. A broken lint config's error opens the same way; if that button goes while it has focus, such as when you fix the file, focus moves to the status bar. Before, these details showed only when you hovered.
- The Window menu now has the tab items from the tab's right-click menu, for the active tab: Pin Tab (Unpin Tab on a pinned tab), Close Other Tabs, Close Tabs to the Right, Close All Tabs, Open in New Window, Copy Path, and Reveal in Finder (Show in Explorer on Windows, Show in Folder on Linux), so you can reach them from the keyboard. An item that does not apply is greyed out, as in the right-click menu. After you close tabs from it, focus goes to the document shown, or to Open a file when no tab is left.
- Edit > Lint > Next Lint Problem (Cmd+' on macOS, F8 on Windows and Linux) moves the cursor to the next lint problem and opens its card, going back to the first problem after the last. With no problems, the status bar says "No more lint problems". If the document was not linted, it says why instead: "Lint is off", "This document was not linted" (too large, or lint failed) or "Lint has not finished". If you type, move the cursor or leave the editor while it waits for lint, it does nothing. Edit > Lint > Show Fixes at Cursor opens the card for the problem at the cursor, as Option+Enter (Alt+Enter on Windows and Linux) already did.
- Window > Focus Next Area (F6) and Focus Previous Area (Shift+F6) move focus between the window toolbar, the outline's current heading, the document (Open a file in a window with no tabs) and the status bar, skipping any that are hidden. When the status bar has no button, it takes focus itself and screen readers call it "Status bar"; a notice there stays while it has focus.
- The outline's resize edge can now take focus with Tab: Right Arrow widens the outline by 16 px and Left Arrow narrows it, and screen readers say its width in pixels.
- Screen readers now read a Mermaid diagram in the preview, print and exported HTML as one image. Its name is the diagram's `accTitle:` line and its description the `accDescr:` line (or an `accDescr { … }` block). A diagram without `accTitle` is called "Diagram".
- Screen readers now read the error message of a formula that cannot be drawn inline, not only the formula's source. The message still shows when you hover.
- A table, code block, diagram or display formula in the preview that is wider than its box can now take focus with Tab, so you can scroll it sideways with the arrow keys. A focus ring shows inside its edge. Screen readers call a wide table "Table" and a wide code block "Code"; a diagram or formula keeps its own name.
- Screen readers now name each tab by what it shows: the file name, then "pinned", "unsaved changes", and "updated", "deleted on disk" or "changed on disk" when they apply, such as "notes.md, pinned, unsaved changes". The name follows saving and Save As. Outline rows now say their level, such as "Goals, heading level 2", and show their whole heading on hover only when it is cut off.
- Each titled group in Settings, such as Theme, Accent colour and Rules, is now a heading under its section's heading, so a screen reader's list of headings shows them. They look the same as before. Screen readers call the colour sample under Appearance the "Preview" group.
- In Settings, screen readers now read a note after the switch's name: on the lint switch, that a folder's .markdownlint file overrides these rules; on Check for updates automatically, how often Lintel checks.
- A window with no tabs now has a heading "Lintel" that screen readers find and that does not show on screen.
- The formatting toolbar's buttons now show their shortcut in the tooltip, such as "Bold (⌘B)" ("Bold (Ctrl+B)" on Windows and Linux), as the window toolbar does. Screen readers read it after the button's name.
- The known issues page now has an Accessibility section: what this release does not fix yet, and what comes later.
- Settings > Appearance > Language chooses the language of menus and labels. "Match system" follows your computer's language. English and German so far.
- Lintel's menus, labels, dialogs and messages are available in German.
- The known issues page now lists what stays in English when you choose German, and CONTRIBUTING.md explains how to add a language.

### Changed

- Typing in a large file does less work on each key press: it no longer copies or encodes the whole document.
- Text fields, menus, buttons, colour pickers and the find bar's controls now have a darker edge, at least 3 to 1 against the page and the window's frame, so you can see where each one is. Custom colours get a 3 to 1 edge too, worked out from your text and background colours, when the text colour itself reaches 3 to 1 against the background.
- Links in the preview, in print and in exported HTML are now underlined, not only coloured.
- An image the preview cannot show now says why under its alt text, such as "Save the document to show relative images.", instead of only when you hover. A remote image blocked for privacy does not repeat the banner's sentence under each image; screen readers still read it. Screen readers read the alt text as its name and the reason as its description. In print and exported HTML the reason is always "Image not available", so no file path is printed or shared.
- The current search match now has a second sign as well as its brighter colour: a 2 px outline in the editor, and a 2 px outline or underline in Read.
- The Outline button shows a thin border while the outline is open, as well as its colour.
- A wide table now scrolls inside a box of its own, so screen readers read it as a table again, with its rows and columns. In print it shows in full.
- A diagram wider than the preview now shows at full size and scrolls sideways from its left edge, instead of shrinking to fit. Print and exported HTML still fit it to the page.
- The custom colours editor in Settings now says in plain words which colours are hard to tell apart, such as "The accent colour is too faint on the page." It checks the accent and the lint and spelling underlines as well as text, links and code, and screen readers read the list when it changes. It replaces the "Low contrast: hard to read" note. You can still save any colours.
- The close buttons of Find in the editor and in Read, and of the remote-images banner, are now at least 24 by 24 px, so they are easier to hit. The status bar's lint warnings count, Fix all and update buttons are at least 24 px tall.
- Long messages in the lint list, and the remote-images banner's text, now wrap onto more lines instead of being cut off. A lint message shows in full, so you no longer need to hover to see it.
- Counts of 1,000 or more now show a thousands separator, such as 1,234 words.
- For maintainers: a test now fails if English is written in the code, instead of the translation catalog, in page text, labels, titles, menu items, dialogs, announcements or errors. The top of src/lib/i18n/noInlineStrings.test.ts lists exactly which places it checks.

### Fixed

- Switching tabs by keyboard, by the Window menu or by clicking a tab, or closing the active tab, now puts focus in the document shown: its preview in Read (or its error message if it could not be shown), its editor otherwise.
- Closing a tab that is not active with Delete, Backspace or the tab menu's Close moves focus to the tab that takes its place, instead of losing it.
- Pressing Escape in the lint list, or its Close button, puts focus back on the lint warnings count in the status bar. Escape pressed elsewhere, such as in the editor or preview, still closes the list and puts focus in the document, as before.
- A window that opens with no tabs, or whose last tab closes, now puts focus on Open a file.
- In Settings, Check now, Install command-line tool and Make Lintel the default keep focus while they work, instead of losing it, and a second press does nothing until they finish. Restart now does the same while a document window asks about unsaved changes. When the update starts installing, focus moves from Restart now to the Updates heading, and back to Restart now if the install fails.
- While an update installs, Tab no longer reaches the controls under "Installing update…". If the install fails, focus goes back to where it was.
- Status bar notices no longer vanish at the first key or click. Shift, Ctrl, Alt, Cmd, mouse moves and clicks leave them alone. A click on the status bar's plain text gives the bar focus, and a notice then stays until focus leaves the bar. A notice now goes 10 seconds after your last key press, when you edit the document, when you press Escape (unless that Escape closes something else, such as Find or a list), or when the next notice comes. Screen readers read a notice's details after its text, one sentence per line.
- Screen readers now read the update, conflict and remote-image banners, the large-file notice, a preview that could not be shown, "Installing update…" and problems in Settings when they appear. A conflict or a problem is read at once, and each failed save in Settings is read, even with the same reason. The large-file notice and a preview that could not be shown name the file. A tab in the background stays quiet until you show it. A notice that comes twice is read twice, and a notice is still read while an update installs.
- Pinning or unpinning a tab, from its right-click menu or the Window menu, no longer loses keyboard focus when the tab moves. Focus stays in the document shown.
- In the lint and spelling cards, Space now presses the button that has focus, as Enter does. Before, it did nothing.
- Pressing Next Misspelling again while a spelling card has focus now leaves focus in the new card. Before, focus went back to the text, so Enter typed a new line instead of choosing a suggestion.
- On macOS, a lint or spelling card near the edge of a split group is no longer cut off at that edge. It happened after the document had been in a background tab or in Read. A card opened with the mouse also shows over a group whose editor has focus.
- On Windows and Linux, when a window stops responding while you quit or install an update, pressing Escape or closing the prompt now cancels. Before, it quit or installed anyway, and unsaved changes in that window could be lost. Quit Anyway and Install Anyway now come first in that prompt, so on Windows Enter presses them. On Linux, Enter may do the same, as docs/known-issues.md says.

## [0.2.4] - 2026-12-06

Spell checking in English (UK) and English (US).

### Added

- **Spell checking** in English (UK) and English (US). Misspelt words get a wavy underline: right-click one, or press Option+Enter (Alt+Enter on Windows and Linux), for suggestions, and Edit > Spelling > Next Misspelling (Cmd+; on a Mac, F7 on Windows and Linux) goes to the next one. Choose a document's language from the status bar; Settings > Spelling sets the default language, turns spelling off and removes saved words.

### Changed

- In Edit, text inside maths is no longer styled as Markdown: the b in `$a*b*c$` is not italic, and a `#` line inside a `$$` block is not a heading. This matches Read.

## [0.2.3] - 2026-12-05

Maths in the page, print and exports, two new ways to close tabs, and no more browser menu on right-click.

### Added

- **Maths.** Write a formula between `$` signs, or as a block between `$$` lines or in a
  `math` code block, and Read and Split draw it. Formulas also print, show in HTML export
  with no network, and go into Word export as equations you can edit. Find in Read skips
  text inside formulas.
- **Close Tabs to the Left and Close Tabs to the Right** in a tab's right-click menu. They
  close the tabs on that side of it in its group, leave pinned tabs open, and ask about
  unsaved changes first, as Close Others does. Each is greyed out when no tab is on its side.
- For contributors: a contributing guide, a security policy, a code of conduct, issue forms
  and a pull request template.
- A code signing policy, which also says what Lintel sends over the network. The README and
  each release's notes link to it.
- The README explains how to uninstall Lintel and remove its settings on each system.

### Changed

- For maintainers: a release stops before it builds anything if its tag is not on `main`.

### Fixed

- Right-clicking outside the editor, the tabs and text fields no longer shows the browser's
  own menu, with Back, Refresh, Save as and Print. Selected text can still be copied from
  the right-click menu.

## [0.2.2] - 2026-12-01

A small update: tick tasks in Read view, bigger find bars, and fixes for printing, the status bar and the lint list.

### Added

- **Tick tasks in Read view.** Clicking a task box in Read or Split's preview, or pressing Space on it, ticks or unticks the task in the document. This marks the document as changed but does not save it. One Undo puts it back.
- **Undo and Redo in Read view.** Edit > Undo and Redo, Cmd+Z and Shift+Cmd+Z (Ctrl+Z, Ctrl+Shift+Z and Ctrl+Y on Windows and Linux) act on the document in Read view, as they do in Edit.
- The lint list has a Close button at the right end of its header.

### Changed

- Both find bars are bigger: their fields, buttons and labels use 13px text, and fields and buttons are 28px tall.
- The find option "by word" is now called "whole word".
- The lint count comes first in the status bar, so it stays in the same place in Edit, Split and Read, and switching mode no longer puts Fix all where the count was. In a narrow window, some of the status text still shows.
- The update bar, the conflict bar and the buttons in Settings > Updates share one style.
- For maintainers: each release's notes come from its section in CHANGELOG.md.
- For maintainers: each release waits for the maintainer's approval before it is signed.

### Fixed

- With text selected in the editor, one Escape closes the lint list and keeps the selection. It used to take two.
- Windows: Ctrl+P opens one print dialog, not two. Ctrl+F, F5 and the zoom keys now reach only Lintel, not the built-in browser.
- Windows and Linux: when the browser starts a print itself, a document in Read or Split prints its drawn diagrams and loaded images, not diagram source text, when Lintel uses the light theme.
- Updated KaTeX in the lint checker to 0.18.10, which closes a security alert. Maths rendering and linting are unchanged.

## [0.2.1] - 2026-12-01

A small update: find in Read view, a clearer way to install updates, and fixes for printing and the lint list.

### Added

- **Find in Read view.** Cmd+F (Ctrl+F on Windows and Linux), or Edit > Find, opens a find bar over the preview. It shows a match count, moves with Enter and Shift+Enter, and highlights every match, with the current one stronger. It matches across bold and italic text, and skips the hidden part of a collapsed section.
- **Update bar.** When an update has downloaded, every window shows "Lintel 0.2.x is ready to install" with **Restart now** and **Later**. Settings > Updates has its own **Restart now** button.

### Changed

- The lint list stays open after you click an issue. The editor jumps to the line and keeps the cursor above the list while you type.
- After an update on macOS, Lintel comes back in front.
- After an update, Lintel reopens your windows and tabs without reopening the files it was first started with.

### Fixed

- Windows and Linux: Ctrl+P printed a blank page. It now prints the document, as File > Print does.
- The update link in the status bar could be pushed out of view by long status text.

**Updating from 0.2.0:** click "Update ready: restart" in the status bar. The new update bar appears from 0.2.1 onward.

## [0.2.0] - 2026-11-29

A bigger update: a window toolbar, split views of one document, a lint list, and tab dragging that works everywhere.

### Added

- **Window toolbar** with New, Open, Save, Undo, Redo, Split Right, Split Down and Outline. Turn it off with View > Show Toolbar.
- **Split shows the document twice.** Split Right and Split Down open a second view of the same document, even with only one tab open. Both views edit one document, with one undo history and one save. Each view keeps its own cursor and scroll position.
- **Lint list.** Click "N lint warnings" in the status bar for a list of every issue, with Fix and Fix all.
- **Lint card from the keyboard.** Option+Enter (Alt+Enter on Windows and Linux) opens the fixes for the issue at the cursor.
- **Drag a tab out** of the window to open it in a new window there, or onto another Lintel window to move it.
- **Image drops.** Dropping an image onto a document inserts a link to it, such as `![photo](images/photo.png)`.
- **Outline column** down the left of the window. You can collapse it to a thin rail or drag its edge to resize it, and Lintel remembers both for each window.
- Help > Lintel on GitHub.

### Changed

- About shows the version once and the project's address.
- Lintel reopens every view of every document after a relaunch.

### Fixed

- In an empty window, "Open a file", "Create one" and recent files now respond to the mouse.
- Tabs can be dragged within a strip, to another group and to a new split, on macOS, Windows and Linux.
- Dropping text files onto a window opens them again. A drop never pastes a file path as text.
- The Settings window scrolls in every section, so all 53 lint rules can be reached.

## [0.1.0] - 2026-11-28

First release of Lintel, a markdown reader and editor for macOS, Windows and Linux. This is
an early preview.

### Added

- Edit, Split (editor and preview side by side) and Read modes.
- Mermaid diagrams, code highlighting, front matter and an outline of headings.
- Markdown linting with quick fixes, set up in Settings or with a `.markdownlint` file.
- Tabs, split groups and several windows, all restored when you reopen Lintel.
- Print, and export to HTML or Word.
- Light and dark themes.
- A daily check for updates, which you can turn off in Settings > Updates.

[Unreleased]: https://github.com/robgaskell/lintel/compare/v0.4.1...HEAD
[0.4.1]: https://github.com/robgaskell/lintel/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/robgaskell/lintel/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/robgaskell/lintel/compare/v0.2.4...v0.3.0
[0.2.4]: https://github.com/robgaskell/lintel/compare/v0.2.3...v0.2.4
[0.2.3]: https://github.com/robgaskell/lintel/compare/v0.2.2...v0.2.3
[0.2.2]: https://github.com/robgaskell/lintel/compare/v0.2.1...v0.2.2
[0.2.1]: https://github.com/robgaskell/lintel/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/robgaskell/lintel/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/robgaskell/lintel/releases/tag/v0.1.0
