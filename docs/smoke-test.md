# Smoke test

Run before you publish each release. Use builds installed from the draft release (see docs/releasing.md), on:

- a Mac, with the `.dmg`
- Windows 10 or 11 (x64), with the `.exe`
- Ubuntu 24.04 arm64, with the `arm64` `.deb`
- an x64 Linux machine or VM, with the `amd64` `.deb`
- an RPM system such as a Fedora VM, with the `.rpm` for its architecture

Each line names the systems it covers. "Linux" means every Linux system above. A section that names an older build (such as 0.2.1) was first run on that build; run it again when a release changes what it covers. Mark each line pass or fail, and note what happened on a fail.

## Installing (M8.2)

- [ ] Windows: run the `.exe`. If SmartScreen shows "Windows protected your PC", choose **More info > Run anyway**, as the README says. Lintel installs and opens.
- [ ] Ubuntu 24.04 arm64: `sudo apt install ./Lintel_*_arm64.deb` installs with no missing packages. Lintel opens from the app list.
- [ ] x64 Linux: `sudo apt install ./Lintel_*_amd64.deb` installs with no missing packages. Lintel opens and shows a `.md` file.
- [ ] RPM system: `uname -m` names the architecture. `sudo dnf install ./Lintel-*.aarch64.rpm` (on `aarch64`) or `./Lintel-*.x86_64.rpm` (on `x86_64`) installs, and Lintel opens.
- [ ] Linux, after installing and before Install command-line tool: `grep MimeType /usr/share/applications/Lintel.desktop` lists `text/markdown`. `command -v lintel` prints `/usr/bin/lintel`.

## Opening files (M5.1)

- [ ] Windows and Linux: with Lintel running, `lintel <file>.md` in a terminal adds a tab, and the terminal keeps focus. Double-clicking a .md file opens it in Lintel.
- [ ] Windows, `.exe` installer: give `.md` files another default app (such as Notepad), then install Lintel. Double-clicking a .md file still opens Notepad. Right-click > **Open with** lists Lintel, and using it adds a tab. (Check the double-click line above with Lintel as the default.)
- [ ] Windows, `.exe` installer: uninstall Lintel. `.md` files still open in Notepad, and **Open with** no longer lists Lintel.
- [ ] Windows and Linux: `lintel missing.md notes.bin` shows no dialog. The status bar says "Could not open 2 files: missing.md, notes.bin". Click it: a panel above the status bar says why, one line per file.
- [ ] Windows and Linux: `lintel <folder>` opens the folder in the sidebar's Files, and the terminal keeps focus. (More checks: Sidebar, "Folders from outside".)
- [ ] Windows: open `Notes.md`, then run `lintel notes.md` (the same file in different letter case). Lintel shows one tab, not two.

## Command-line tool and default app (M5.2)

- [ ] Windows: Install command-line tool, then `lintel x.md` in a new terminal works. Make default opens the Default apps settings page.
- [ ] Linux: Install command-line tool. In a new terminal, `command -v lintel` prints `~/.local/bin/lintel` (expanded), and `lintel x.md` returns to the prompt at once. Closing that terminal leaves Lintel open.
- [ ] Linux: after Make default, `xdg-mime query default text/markdown` prints `Lintel.desktop`, and `ls ~/.local/share/applications/` lists no Lintel entry. Double-clicking a .md file opens it in Lintel.

## Printing (M7.1)

- [ ] Windows and Linux: Ctrl+P opens one print dialog showing the active document, not a blank page. Check this also before any File > Print since Lintel started.
- [ ] Windows: with the cursor in the editor, press Ctrl+F. Only Lintel's find panel opens, not WebView2's find bar (from 0.2.2).
- [ ] Windows and Linux: File > Print opens a dialog and prints a page. Note any failure in docs/known-issues.md.
- [ ] Windows and Linux: File > Export as PDF shows a hint, then the print dialog. The hint names the dialog's PDF option (Windows: "Microsoft Print to PDF"; Linux: "Print to File", then PDF). Choosing it saves a PDF. Note any other wording.
- [ ] Windows: if a printed page shows `tauri.localhost`, turning off headers and footers removes it.

## Unsaved edits (M7.1)

- [ ] Windows: type in a document without saving, then press F5 and Ctrl+R. The window does not reload, and the edits stay.

## HTML export (M7.2)

- [ ] Windows and Linux: File > Export as HTML… offers `<name>.html`. Save under a name without `.html`. Note whether the saved file ends in `.html`; if not, add that to docs/known-issues.md.

## Word export (M7.3)

- [ ] Windows and Linux: File > Export as Word… offers `<name>.docx`. Save under a name without `.docx`. Note whether the saved file ends in `.docx`; if not, add that to docs/known-issues.md.
- [ ] Windows and Linux: open the exported file in Word (Linux: LibreOffice). It opens with no repair prompt, and a flowchart shows as a picture with its labels.

## Keyboard and tabs on Windows and Linux (Rulings 62 and 182)

With the cursor in the editor:

- [ ] Windows: type a word, wait two seconds, type a second word, press Ctrl+Z once. Only the second word goes. Ctrl+Shift+Z once brings back only that word.
- [ ] Windows: Ctrl+S saves, Ctrl+W closes the tab, Ctrl+Q quits (asking first about unsaved edits).
- [ ] Windows and Linux, each on its own: each key works once, with this result.
  - Ctrl+N: one new document. Ctrl+O: one Open dialog. Ctrl+Shift+S: one Save As dialog.
  - Ctrl+, : Settings. Ctrl+1/2/3: Edit/Split/Read. Ctrl+\\ : one new view on the right.
  - Ctrl+Tab and Ctrl+Shift+Tab: next and previous tab. Ctrl+Alt+F: Find and Replace.
  - Ctrl+Shift+Z (after a Ctrl+Z): one redo.
- [ ] Windows and Linux: dropping a `.md` file from Explorer or the file manager on the window opens it in a tab.

## v0.2.0 features (v0.2 spec items 1 to 13a)

Windows and Linux unless a line says otherwise.

- [ ] Item 1: close every tab. On the empty page, with the mouse, click "Open a file": the Open dialog shows. Click "Create one": a new document opens. Close it, then click a file in the recent list: it opens in a tab.
- [ ] Item 2: open three documents.
  - Drag a tab to another place in its strip: it moves there.
  - Drag a tab to the right edge of the document: a shaded drop area shows, and on release the tab opens in a new group on that side.
  - Drag a tab onto the other group's tab strip: it moves into that group.
- [ ] Tab count (Windows, Linux and macOS): open 20 documents in one group, so some tabs are hidden, and select the last tab. The button at the right end of the tab strip shows 20. Scroll the strip to the first tab and back: it still shows 20. Click it: the list shows all 20 tabs, with the selected one marked. Close one tab: it shows 19. Close tabs until all fit: the button goes.
- [ ] Item 3: drop a non-text file, such as a `.zip`, on the window. Nothing opens, and a message says "Lintel opens UTF-8 text files only."
- [ ] Item 4: open Settings with Ctrl+, and scroll each section to its end with the mouse wheel. In Lint, the list scrolls to the last of the 53 rules.
- [ ] Item 5: a toolbar runs across the top of each document window, above the tab strips. Its buttons, in order: New, Open, Save, Undo, Redo, Split Right, Split Down, Sidebar. Hovering shows the name and shortcut, such as `Save (Ctrl+S)` and `Split Right (Ctrl+\)`; Split Down and Sidebar show the name only. Each button acts on the active tab. With no tab open, Split Right and Split Down are greyed out. Sidebar is pressed while the sidebar shows.
- [ ] Item 6: untick View > Show Toolbar. The toolbar and each pane's formatting buttons go, in every window; each pane's Edit/Split/Read switch stays. Quit and reopen: still hidden. Tick it again: they return.
- [ ] Items 7 and 8: the sidebar is one column at the left of the window, between the toolbar and the status bar, left of every group, with Files and Outline tabs at its top.
  - In Outline, click a tab in another group: the sidebar shows that tab's name and headings.
  - Press « at the top: the sidebar folds to a narrow strip.
  - Press » and drag its right edge: the pointer shows a resize arrow, and the width stops at about 160 px and 480 px.
  - Double-click the edge: the width returns to 210 px.
  - Drag it wider, fold it, quit and reopen: it is still folded, and unfolding shows your width.
  - View > Show Sidebar hides the sidebar completely.
- [ ] Item 9: put the cursor on a lint-underlined word whose issue has a fix, and press Alt+Enter. A lint card opens with focus on its first Fix button. Enter applies the fix, closes the card and leaves the cursor where it was. On another issue, press Alt+Enter, move between the buttons with Tab and Shift+Tab, then press Escape: the card closes with no change. After each, typing goes into the editor. With no issue at the cursor, Alt+Enter does nothing.
- [ ] Item 9a: click "N lint warnings" in the status bar. A panel opens above the status bar, headed "N warnings, M fixable" with Fix all, listing every issue sorted by line. Up and Down move between rows. Enter on a row moves the cursor to that issue, and the panel stays open. Escape closes it.
- [ ] Item 11: with one tab open, press `Ctrl+\` (`Cmd+\` on macOS). The tab stays, and a second view opens in a new group on the right. View > Split Down opens a view below in the same way. Type in one view: the text shows at once in the other. Ctrl+Z in the other view removes that typing. Both tabs show unsaved, and one Ctrl+S saves. Each view keeps its own cursor and scroll position.
- [ ] Item 12: make an unsaved edit in a document shown in two views, then close one view. It closes with no prompt, and the other view keeps the edit. Close the last view: Lintel asks about the unsaved changes.
- [ ] Item 13: open two windows, split a document in one, and scroll each view to a different place. Quit and reopen: every view is back in its group, at its own scroll position.
- [ ] Item 13a: Help > About Lintel shows the version 0.2.0 once, not "0.2.0 (0.2.0)" or "0.2.0 ()", and the address https://github.com/robgaskell/lintel (plain text on Windows). Help > Lintel on GitHub opens that page in the browser.

## Dragging tabs between windows (v0.2 M5.2)

- [ ] Drag a tab out onto the bare desktop and release. It opens in a new window with its top-left corner at the pointer (on Windows, a few pixels off, where the window's invisible resize border is), moved in to stay on that screen. The tab is gone from the first window.
- [ ] With two Lintel windows open, drag a tab from one onto the other. It moves into the other window's active group, with its unsaved edits.
- [ ] macOS and Windows: drag a tab out and release it over another app's window that covers a Lintel window. It opens in a new window, not in the covered one. On Linux it can move into the covered window (docs/known-issues.md).
- [ ] Windows, two screens with different scaling (say 100% and 200%): drag a tab out onto each screen in turn. The new window opens on that screen, near the pointer.
- [ ] Linux on X11: drag a tab onto a second window and out to the desktop, as above. On Wayland it opens in a new window wherever the system puts it (docs/known-issues.md).

## Image drops (v0.2 M5.3)

- [ ] Windows and Linux: open a saved document in Split. Drop a `.png` from Explorer or the file manager onto a line in the middle of the editor. A reference such as `![photo](photo.png)` goes on its own line at that line, not a line or more above or below. On Windows, try 100% and 150% or 200% scaling.
- [ ] Windows and Linux: drop the image on the preview side instead. The reference goes at the editor's cursor.
- [ ] Linux: select a word in the editor and drag it to another line: it moves. Drag text from another app into the editor: it is inserted.
- [ ] Windows: do the same two drags. Nothing changes in either case (docs/known-issues.md).

## Right-click menus (v0.2 M5.7)

- [ ] Windows and Linux: right-click a tab, then the editor. Each menu opens at the pointer, not above it. Choose Split Right from the tab menu, then click once on a tab's close mark: the tab closes on that first click.
- [ ] Windows and Linux, in a document window and in Settings: right-click the lint list and an empty part of the window. No menu shows (no Back, Refresh, Reload, Save as or Print). Right-click a tab, then the editor: Lintel's own menus open. Right-click in a find field: Cut, Copy and Paste show. Select text in the preview and right-click it: a menu with Copy shows, and Copy copies the text.
- [ ] Windows: open README.md, drag CLAUDE.md in from Explorer, choose Split Right from the tab menu, close CLAUDE.md, drag it in again, then right-click README.md's tab. The menu works and Lintel does not hang.
- [ ] Open four documents in one group and edit the fourth without saving.
  - Right-click the first tab: Close Tabs to the Left is greyed out.
  - Right-click the second tab, choose Close Tabs to the Right: Lintel asks about the edited one, and Cancel closes nothing.
  - Choose it again and answer Don't Save: only the first two tabs stay.
  - Choose Close Tabs to the Left on the second: only it stays.

## Updating (M8.3)

Run after v0.2.0 is published, on each system above with v0.1.0 installed (see "Testing the updater" in docs/releasing.md). If the steps above replaced v0.1.0, reinstall it from its release first.

- [ ] Windows and Linux: open Lintel 0.1.0. Once the update has downloaded, the status bar shows **Update ready: restart**, or **Settings > Updates > Check now** finds Lintel 0.2.0.
- [ ] Windows and Linux: with an unsaved edit, choose **Update ready: restart**. Lintel asks about the edit first, and **Cancel** keeps Lintel running with the update still ready.
- [ ] Windows: choose **Update ready: restart** and answer the prompt. The installer runs, and Lintel opens as 0.2.0 (**Settings > Updates** shows **Lintel 0.2.0**) with the same windows and tabs.
- [ ] Linux: choose **Update ready: restart** and answer the prompt. The system asks for your password (docs/known-issues.md). Lintel then opens as 0.2.0 with the same windows and tabs.
- [ ] Windows and Linux: on 0.2.0, **Settings > Updates > Check now** says Lintel is up to date.

## v0.2.1 checks

Windows, Linux and macOS, on 0.2.1 builds. "Cmd" is "Ctrl" on Windows and Linux.

- [ ] Find in Read: switch to Read and press Cmd/Ctrl+F. A find bar opens and the count shows as you type. Enter and Shift+Enter move to the next and previous match. Escape closes the bar. A match inside a closed `<details>` is not counted or made current; only its summary is searched.
- [ ] Print, Windows and Linux: Ctrl+P opens one print of the active document, not a blank page. If two print dialogs show, note it. On Windows that is a failure from 0.2.2. On Linux it is a known issue: WebKitGTK may start its own print (docs/known-issues.md).
- [ ] Lint list: open it from the status bar and click a row. The list stays open and the cursor moves to that issue. Type in the editor: the cursor stays above the list. Escape closes the list.
- [ ] Update bar: when an update is ready, a bar shows **Restart now** and **Later**. **Later** hides it. **Restart now** asks about unsaved edits, then restarts into the new version.
- [ ] **Settings > Updates > Restart now** restarts the same way. With only Settings open and no document window, it says "Open a document window, then try again."
- [ ] macOS: after an update restarts Lintel, the app comes back in front of other windows.

Updating from 0.2.0 to 0.2.1 uses 0.2.0's status-bar link ("Update ready: restart"). The update bar and coming to the front apply from 0.2.1.

## v0.2.2 checks

Windows, Linux and macOS, on 0.2.2 builds, unless a line says otherwise. "Cmd" is "Ctrl" on Windows and Linux.

- [ ] Lint list close button: open the lint list. Its header has an × button at the right end. Clicking it closes the list, and focus returns to the status bar's lint warnings count. Tab reaches the button and shows a focus ring.
- [ ] Escape: open the lint list, select text in the editor and press Escape once. The list closes and the text stays selected. With the find panel open as well, the first Escape closes the find panel and the second closes the list.
- [ ] Find bars: press Cmd/Ctrl+F in Edit, then in Read, in light and dark. Both bars use larger text, with fields and buttons about 28px tall. The editor's option reads "whole word", not "by word".
- [ ] Tasks: in Read, click a `- [ ]` task box. It ticks, the tab shows unsaved, and Edit shows `- [x]`. Press Space on a focused task box: it unticks. One Cmd/Ctrl+Z puts it back. The file on disk does not change until you save.
- [ ] Status bar: open a document with lint warnings and switch between Edit, Split and Read. The warning count stays in place, and Fix all never shows where the count was. Narrow the window to its smallest: some status text still shows, and the count and update link stay whole.
- [ ] Bars: the update bar, the conflict bar (change an open file in another app while it has an unsaved edit) and Settings > Updates look as in 0.2.1. Their buttons show a pointer cursor and, when tabbed to, a focus ring.
- [ ] Windows, browser keys, in a document window: Ctrl+P opens one print dialog. Ctrl+F opens only Lintel's find. F5 and Ctrl+R do not reload. Ctrl+plus, Ctrl+minus and Ctrl+0 do not zoom. In Settings, Ctrl+P, Ctrl+F, F5 and Ctrl+plus do nothing. If a check fails, add it to docs/known-issues.md and edit the draft release's notes before publishing.
- [ ] Windows and Linux, browser print: open a document with a Mermaid diagram and an image, in Read, with the light theme. Select preview text, right-click it and choose Print, if the menu offers it (on Linux, Ctrl+P may also start one). The print shows the whole document over as many pages as it needs, with nothing cut off at the right or bottom, and the diagram and image drawn, not source text. Note in docs/known-issues.md whether the menu offers Print. Right-clicking the preview with nothing selected shows no menu.
- [ ] Windows and Linux, shortcut echo: press Ctrl+S, then within 1 second choose File > Save. Note whether both ran (two saves) or one. Repeat with Ctrl+N and File > New. Add the result to docs/known-issues.md.
- [ ] Update: on 0.2.1, once 0.2.2 has downloaded, the update bar shows "Lintel 0.2.2 is ready to install" once in each window. **Restart now** restarts into 0.2.2, and the bar does not show again.

## Maths checks

Windows, Linux and macOS, on the first build with maths. Open examples/village-fete.md, with its `images` folder next to it. "Cmd" is "Ctrl" on Windows and Linux.

- [ ] Preview: in Read, in light then dark, the section "Sums in the tea tent" shows its inline formula, `$$` block and `math` block drawn, not as source with dollar signs. Each formula is the colour of the text around it. In Split, scroll the editor past the formulas: the preview keeps in step.
- [ ] Find: in Read, press Cmd/Ctrl+F and type `m`. Words around the formulas, such as "metres", are highlighted. Nothing inside a formula is, not even the m in m². Enter and Shift+Enter step through the matches and never stop on a formula. Type `frac`: no match, though the `math` block's source has it.
- [ ] Print: File > Print and File > Export as PDF each show the three formulas drawn, not as source text.
- [ ] HTML: File > Export as HTML…, turn off the network, open the saved file in a browser. The three formulas show drawn, in KaTeX's fonts, with no missing letters or empty boxes.
- [ ] Word: File > Export as Word…, open the file in Word (Linux: LibreOffice). It opens with no repair prompt. The inline formula sits in its line, and the other two each on a line of their own. Each is an equation you can click into and edit, not a picture or source text.
- [ ] Edit: type `$a*b*c$ and *d*`, a blank line, then on four lines `$$`, `# h`, `- l`, `$$`. The b is not italic but the d is, and `# h` and `- l` are not styled as a heading or list.

## Spelling checks

Windows, Linux and macOS, on the first build with spelling. Use a new document with no front matter, and set Settings > Spelling > language to English (UK) unless a check says otherwise. "Screen reader" means VoiceOver, Narrator or Orca.

- [ ] Underline: in Edit, type `the colur and the colour`. About a third of a second after you stop typing, `colur` gets a wavy underline in its own colour, not lint's, and `colour` does not. Check light and dark themes.
  - Split: the editor half shows the underline, the preview does not. Read shows none.
  - Paste 300 lines of text with a misspelt word at the end, then scroll to the end: the word is underlined soon after the scroll stops.
  - Turn Settings > Spelling > Check spelling off: every underline goes at once. Turn it on: they return. Turning lint off does not remove them.
- [ ] Automatic follows the system language: set the language to Automatic. With the system language English (United States), type `the color and the colour`: `colour` is underlined. Change the system language to English (United Kingdom) and restart Lintel: `color` is underlined instead. On Linux, note in docs/known-issues.md what the system language setting gave.
- [ ] Right-click suggestions: type `I saw teh cat`, put the cursor at the line start, right-click `teh`.
  - The menu starts with a line saying `teh` is not in the dictionary, then up to 5 suggestions with `the` among them, then Add to Dictionary and Ignore, then Undo, Redo and the usual items.
  - Choose `the`: the word becomes `the`. One Cmd/Ctrl+Z brings `teh` back.
  - Right-click a correct word, or the empty space past the end of a line ending in `teh`: the usual menu, no spelling items.
  - Type `Lintell's`, right-click it, choose Add to Dictionary: neither `Lintell's` nor `Lintell` is underlined.
  - Right-click `teh` and choose Ignore: its underline goes in this document only.
  - In a second window, type `teh`, right-click it, choose Add to Dictionary: the underline goes in both windows.
  - Right-click several misspelt words in a row and choose a suggestion from the last: it is applied, so no click is lost.
  - Windows and Linux: put the cursor in `teh` and press the Menu key or Shift+F10: the menu shows the spelling items.
- [ ] Alt+Enter card: put the cursor in a misspelt word and press Alt+Enter (Option+Enter on a Mac).
  - A card opens at once, headed Spelling, saying the word is not in the dictionary, with Add to Dictionary and Ignore. Suggestions appear a moment later, and focus moves to the first.
  - Tab and Shift+Tab move round the buttons, each with a visible focus ring.
  - Enter on a suggestion replaces the word and puts the cursor after it. Escape closes the card with no change.
  - With a screen reader on, the card is read as "Spelling at the cursor" and each suggestion as "Replace with …".
  - With lint off, the card still opens at once.
  - A one-letter suggestion, such as `a`, has a button at least as wide as it is tall.
- [ ] Both marks on one word: with lint on, type a line of text, a blank line, then `**Teh cat**` alone in a paragraph. Lint marks the whole bold line (emphasis used as a heading) and spelling marks `Teh`, so `Teh` shows both wavy underlines, each in its own colour, one below the other. With the cursor on it, Alt+Enter (Option+Enter on a Mac) opens a card that names both the spelling problem and the lint rule.
- [ ] Next Misspelling, macOS: type `teh cat wrold`, put the cursor at the start. Edit > Spelling > Next Misspelling shows Cmd+; beside it.
  - Cmd+; in the editor: `teh` is selected and its card opens.
  - Escape, then Cmd+;: `wrold` is selected. Once more: it wraps to `teh`.
  - Without Escape, Cmd+; while the card has focus: `wrold` is selected and focus is in its new card, not the text.
  - Paste 300 lines, type `zebar` at the end, put the cursor at the start, press Cmd+;: the editor scrolls to `zebar` and opens its card.
  - In Read, or with Settings focused, Cmd+; does nothing.
- [ ] Next Misspelling, Windows and Linux: repeat the macOS check with F7 (shown beside Edit > Spelling > Next Misspelling). Each press moves once, never two words, and holding F7 moves only once. F7 opens no browser prompt, such as caret browsing on Windows. The menu item, chosen with the mouse, moves once.
- [ ] Next Misspelling notices: in a document with no misspelt words, press Cmd+; (F7 on Windows and Linux). The status bar says "No more misspelt words" and the cursor stays. Turn Check spelling off and press it again: the status bar says "Spelling is off". With a screen reader on, each notice is read out, and a second press in a row with nothing misspelt is read out too.
- [ ] Status bar language picker: in a document with no front matter, the status bar shows English (UK).
  - Click it: a list opens just above the bar with English (UK), English (US) and Use the app default, with focus on Use the app default.
  - Choose English (US): the document starts with `---`, `lang: en-US`, `---`. The status bar shows English (US) and Unsaved. `color` is no longer underlined. One Cmd/Ctrl+Z removes the block.
  - Press Tab until the language shows a focus ring, then Enter: the list opens. Up and Down move with a visible ring. Escape closes it and focus returns to the language.
  - Open it with Space and choose Use the app default: the `lang:` line goes, and the block with it if nothing else was in it.
  - With `title: Notes` in the front matter, choosing a language adds `lang:` under `title:` and leaves `title:` as it was. Read, Print and File > Export > HTML show no `lang` row in the front matter card.
  - Type `lang: de` into the front matter: the status bar says English (UK) and that `de` is not understood. Open the list and choose Use the app default (checked): the list closes and `lang: de` stays.
  - In Read, choose English (US): the front matter changes there too.
  - Click outside the open list: it closes.
  - At a window 480 px wide, with lint warnings and an update ready, the language and the update link stay whole and nothing overlaps.
  - With a screen reader on, the button is read as "Spelling language: English (UK)" and the list items as choices, the one in force checked.
  - While an update installs, the language button is dimmed and does nothing.
  - With `lang: en-GB # UK spelling` in the front matter, choosing English (US) keeps the comment.
  - If the front matter ends with `...` instead of `---`, choosing a language changes nothing and the status bar says "Could not set the language. Add or change the lang: line by hand."
- [ ] Picker hidden while spelling is off: turn Check spelling off. The status bar language goes in every open window, and returns when you turn it on. While it is off, the language can still be set in Settings > Spelling.
- [ ] Settings > Spelling: open it.
  - In a new profile, Check spelling is on, and the language is Automatic, and the list also offers English (UK) and English (US).
  - With a document showing `colour` open, choose English (US): `colour` is underlined in the open editor at once, with no restart.
  - Your words lists each saved word with a Remove button. With Settings open, choose Add to Dictionary on `Lintell` in a document window: it appears in the list at once.
  - Press its Remove button: it leaves the list, `Lintell` is underlined again in every open window, and focus moves to the next word's Remove button (the one before, if it was last).
  - Remove every word: the list says "You have no saved words. Add to Dictionary saves a word here." and focus is on that message.
  - With a screen reader on, the switch is read as "Check spelling", the list as "Language", and each button as "Remove “…” from your words".
- [ ] Target size: with the web inspector, every spelling button is at least 24 by 24 px: each button in the Alt+Enter card, the status bar language and each item in its list, and in Settings > Spelling the Check spelling row and each Remove button.
- [ ] Keyboard only: without mouse or trackpad, use every spelling action: Next Misspelling; the Alt+Enter card's suggestions, Add to Dictionary and Ignore; the status bar language and its list; and in Settings > Spelling, Check spelling, the language list and each Remove button. Each control shows a visible focus ring that nothing covers, and focus never drops to the window itself.

## Accessibility checks

Run on the first build with the accessibility pass, on macOS, Windows and Linux unless a check names one. Use a saved `notes.md` in Split unless told otherwise. A key in brackets is the Windows and Linux key: Cmd+F (Ctrl+F).

### Keyboard only

No mouse. Every control you reach shows a visible focus sign that nothing covers.

- [ ] Focus line: in Split with the editor focused, a 2 px accent line runs along the top of the editor and the cursor line is highlighted. Tab to the preview: the line moves to the preview top, the editor shows no active line. Shift+Tab back: it returns. Shift+Tab to a toolbar button: no line. Edit shows it on the editor only, Read on the preview only. Repeat in dark. Mouse: click the preview, then the editor; the line follows.
- [ ] Focus line with Find: in Split, editor focused, open Find (Cmd+F). The line stays above the search panel and the active-line highlight goes. Escape: the highlight returns.
- [ ] Editor cards over the preview: in Split, cursor on a misspelt word near the editor's right edge, Option+Enter (Alt+Enter): the card shows in full over the preview. View > Split Down: cursor on a lint warning on the top group's last line, Option+Enter: the card shows in full over the lower group's tabs and editor, and stays when the pointer rests in the lower group. Switch the top group to Read and back to Edit, reopen: still in full. Click the lower editor, rest the pointer on a warning near the top group's bottom: its card shows in full over the lower group. Repeat with Split Right and a misspelt word near the left group's right edge. Cards stay under the lint list and status bar popups.
- [ ] Focus line when you switch apps: with the editor focused, switch to another app (Cmd+Tab (Alt+Tab)). The line may stay (Windows) or go (macOS, Linux). Switch back: it shows on the pane that had focus.
- [ ] Focus after a tab change: open `notes.md` and `other.md` in Read, `other.md` active. Tab to the `other.md` tab, Left, Enter: `notes.md` shows, its preview focused, focus line on top. Focus the `notes.md` tab, Right, Space: `other.md` shows, preview focused. Window > Show Next Tab (Cmd+Shift+] (Ctrl+Tab)) and Show Previous Tab: the shown tab's preview has focus. Close the active tab (Cmd+W (Ctrl+W)): same. Open a third doc, Tab to an inactive tab, Delete: it closes and focus is on the tab that took its place (next, or previous if it was last). Repeat in Edit: the editor has focus. Mouse: click a tab; its preview (Read) or editor (Edit) has focus. Split Right, click text in the other group's preview: that group is active, focus is where you clicked, your selection stays.
- [ ] Lint list: with lint warnings, Tab to the status bar's warnings count, Enter: the list opens with focus on its first row. Escape: it closes, focus on the count with a visible ring. Reopen, Tab to Close, Enter: focus on the count. Choose a row, then Escape in the editor: the list closes, focus stays in the editor. In Read, open the list, click the preview, Escape: the list closes and focus stays in the preview.
- [ ] Empty window: close every tab (Cmd+W (Ctrl+W)): focus is on Open a file; Enter shows the Open dialog.
- [ ] Window menu tab items: open `notes.md`, `other.md` and a new untitled doc (Cmd+N (Ctrl+N)); Cmd+Shift+[ (Ctrl+Shift+Tab) until `notes.md` is active. Open the Window menu by keyboard (Ctrl+F2 on macOS, Fn+Ctrl+F2 on some Mac keyboards; Alt or F10 on Windows; F10 on Linux). After Show Next Tab and Show Previous Tab it lists Pin Tab, Close Other Tabs, Close Tabs to the Right, Close All Tabs, Open in New Window, Copy Path and Reveal in Finder (Show in Explorer on Windows, Show in Folder on Linux). Pin Tab: the tab pins and moves left, focus stays in its editor, the menu reads Unpin Tab. Copy Path, paste elsewhere: the full path of `notes.md`. Reveal: the file manager shows `notes.md`.
- [ ] Greyed-out Window menu items: untitled doc active: Copy Path and Reveal are grey. Last tab in its group active: Close Tabs to the Right is grey; drag another tab to its right and it is on. Paste over 10 MB into a doc: "Open in New Window (too large)", grey, as in the tab's right-click menu. macOS only: with Settings focused, a tab item does nothing.
- [ ] Closing tabs from the Window menu: `notes.md` active in Edit, focus on a toolbar button. Close Tabs to the Right: those tabs close (an unsaved one asks first), focus is in the `notes.md` editor. Same with Close Other Tabs. Unpin `notes.md`, Close All Tabs: all close, focus on Open a file. Open in New Window on a tab: it moves to a new window.
- [ ] Next Lint Problem: document with warnings on lines 2 and 5, cursor on line 3. Edit > Lint (just before Spelling) lists Next Lint Problem, Cmd+' (F8), and Show Fixes at Cursor, Option+Enter (Alt+Enter). Press Cmd+' (F8) in the editor: cursor to line 5, card open, focus on its first Fix. Escape, press again: wraps to line 2. Without Escape, press again with focus in the card: cursor to line 5, focus on the new card's first Fix, Enter applies it (types no newline). Add a trailing space to line 4, press at once from line 3: goes to line 4. Windows and Linux: one move per F8 press, holding F8 moves once, no browser prompt. The menu item with the mouse moves once. In Read, and with Settings focused: nothing. No warnings: status bar "No more lint problems", cursor stays, and the screen reader (VoiceOver, Narrator, Orca) reads it. Lint off: "Lint is off". Paste over 1 MB: "This document was not linted".
- [ ] Show Fixes at Cursor: cursor on a lint-underlined word, Edit > Lint > Show Fixes at Cursor: the card opens with focus on its first Fix. Escape, Option+Enter (Alt+Enter): opens once; a screen reader reads once "Lint issues at the cursor", the message, "Fix". Windows and Linux: holding Alt+Enter opens once; Alt+keypad Enter works. A misspelt word opens the spelling card. In Find, type a word in the document, Alt+Enter in the find field: next match selected, no card. In an open card, Alt+Enter does nothing.
- [ ] Space in cards: lint card on a fixable problem, Tab to Fix, Space: applied once, card closes. Spelling card, Space on a suggestion: word replaced once, no second click on key-up. Holding Space, Shift+Space or Ctrl+Space on a button: nothing.
- [ ] Moving between areas: Edit, document with lint warnings, toolbar shown, sidebar in Outline, editor focused. F6 (on Mac laptops with a media-key top row, Fn+F6): focus goes to the status bar's warnings count, then toolbar New, then the outline's current heading (Enter goes to that heading), then the editor, each with a visible focus sign. Shift+F6 reverses it (on those Mac laptops, Fn+Shift+F6); Window > Focus Next Area and Focus Previous Area show F6 and Shift+F6 and do the same. Sidebar hidden (View > Show Sidebar) or toolbar off: F6 skips it. Sidebar folded: stops on the strip's button for the current mode. No headings, or in Files: stops on the sidebar's selected tab. Read: stops on the preview, focus line on top. No warnings: lands on "0 lint warnings". Lint off in Settings and a document with no spelling language shown: lands on the status bar, ring inside its edge, screen reader says "Status bar"; turn lint back on. From a tab or the formatting toolbar, F6 goes to the status bar. Notice (run `lintel missing.md`; macOS: install the tool first in Settings > Files): F6 to the warnings count, Tab to the notice: it stays while focused; Escape clears it, focus to the editor. With focus on the count, Escape clears it, focus stays on the count. Wait on the count: it goes after 10 seconds. All tabs closed: F6 cycles New, the sidebar's selected tab, Open a file, and the notice if shown; focus on the notice keeps it, and when it goes focus is on Open a file. Settings focused: nothing. Windows and Linux: one move per press, no focus to browser parts, no browser prompt. Windows: holding F6 moves once. Linux: a held F6 may repeat through areas (docs/known-issues.md).
- [ ] Resizing the sidebar: Tab to the sidebar's edge (accent bar with ring on its right edge). Screen reader: "Resize sidebar" and the width, such as "210 pixels". Right Arrow widens 16 px, Left narrows 16 px; stops at 160 px and 480 px, or the widest a narrow window allows. In a narrow window already narrowing it, Right Arrow does nothing, and widening the window shows your set width. Close and reopen the window: width kept.
- [ ] Wide tables, code and diagrams: save a document with, in order: a 12-column table; the same table as HTML (`<table><tr><td>…</td></tr></table>`, 12 cells); a code block with one 300-character line; a Mermaid `graph LR` with 15 nodes in a row; a display formula (`$$`, then `x_1 + x_2 + x_3` on to `x_40`, then `$$`, on three lines); a 2-short-column table; a short code block; Mermaid `graph TD; A-->B`; a wide table whose last cell holds `$\frac{$`. In Read at about 800 px, Tab from the preview. Focus stops only on: wide table, HTML table, long code block, wide diagram, wide formula, last wide table, in that order. The page does not scroll sideways, even with the broken formula. A screen reader names the wide formula by its maths, not "Table" or "Code". Each stop has a 2 px accent ring inside its edge, uncut. Right and Left Arrow scroll each sideways; the table scrolled fully left shows its first column in full. The short table, short code and small diagram are not stops; the small diagram is centred. The wide diagram is full size, labels as large as the small diagram's, scrolls, and fully left shows its left edge. Widen until the wide table fits: not a stop; narrow: a stop again. With focus on it, widen until it fits: focus stays, and after you Tab away it is no longer a stop. Dark theme: ring shows, wide diagram still a stop. Print (Cmd+P (Ctrl+P)): no ring, wide diagram fits the page width, every wide-table column on the page (else note platform, engine and cut columns). Export HTML: wide table scrolls in its box, wide diagram fits the width.
- [ ] Settings sections: open Settings (Cmd+, (Ctrl+,)); nothing in the section is focused. Tab to **Files** in the sidebar, Enter: focus on the "Files" heading with an accent ring. Shift+Tab back to **Files**, Space: heading again. Tab: first control in Files.
- [ ] Busy buttons in Settings: Settings > Updates, Tab to **Check now**, Enter. While "Checking for updates…" shows: grey text, focus ring kept, Enter or Space starts no second check. Settings > Files, **Install command-line tool**: keeps focus until the result shows; a second Enter does nothing.
- [ ] Restart now in Settings: with an update ready, Settings > Updates, Tab to **Restart now**, Enter. While "Installing Lintel" and the new version show, focus is on the "Updates" heading. If the install fails and Restart now returns, focus is on it.
- [ ] Notices stay: run `lintel missing.md notes.bin` (macOS: install the tool first in Settings > Files): status bar "Could not open 2 files: missing.md, notes.bin". Shift, Ctrl, Alt, Cmd alone, mouse moves, a click in the editor margin: stays. An arrow key every few seconds for 20 seconds: stays, goes about 10 seconds after the last press. Show it again before each step: a typed letter or Escape in the editor clears it; Find (Cmd+F (Ctrl+F)) then Escape closes Find and the notice stays; spelling language list then Escape closes the list and the notice stays.
- [ ] Notice details: with that notice, Tab to it (ring) and Enter: a panel opens above the status bar with focus in it, each file's reason on its own line. Escape: panel closes, focus on the notice, notice stays. Escape again: notice goes, focus in the editor. With every tab closed, re-show, Tab to it, Escape: notice goes, focus on Open a file. Re-show, open the panel, Tab: panel closes. Focus on the notice over 10 seconds: stays, goes about 10 seconds after focus leaves. With the lint list open, open the panel, Escape: only the panel closes.
- [ ] Lint config details: next to `notes.md`, save `.markdownlint.json` holding `{ "MD004": }`. Status bar: "Lint config error: .markdownlint.json". Tab to it, Enter: a panel above the status bar shows the error; Escape closes it, focus on the status text. With focus on the status text, change the file elsewhere to `{}` and return: the text is gone and focus is on the status bar, ring inside its edge.
- [ ] While an update installs: with an update ready, choose **Update ready: restart**. While "Installing update…" shows, Tab and Shift+Tab repeatedly: focus reaches nothing under the overlay, and a screen reader reads nothing under it. If the install fails, the overlay goes and focus returns to where it was, or the document.

### Contrast and cues

Check in the light and the dark theme.

- [ ] Control edges: each has a clear grey edge visible against the page and the window frame: Find in the editor (Cmd+F (Ctrl+F)) and in Read; the status bar's spelling language list; a lint card's buttons; in Settings the choice buttons, selects, font size box, colour pickers, and a word's Remove button in Spelling. In the update, conflict and remote-images banners, Later, Keep my edits, Load images and Always load have the same edge; Load images and Always load are at least 24 px tall.
- [ ] Links: in Read, links are underlined before you point at them. Print (Cmd+P (Ctrl+P)) and HTML export: underlined in both.
- [ ] Current match: document with three matches; Find in the editor, Enter: the current match has a 2 px outline plus brighter fill, the others none, and the outline does not hide letter edges. In Read: a 2 px underline (CSS Highlight API) or a 2 px outline (`<mark>` fallback). Record which each platform showed. Fail if the current match differs only by colour.
- [ ] Sidebar button: with the sidebar shown, the toolbar's Sidebar button has a thin grey border round its fill. Press it: sidebar hides, border goes, View > Show Sidebar unticked, the button and its neighbours do not move. Press again: both return.
- [ ] Close buttons: in Find in the editor (Cmd+F (Ctrl+F)) and in Read, click just inside each corner of a 24 px square round the top-right ×: each click closes the bar. Narrow the pane until the controls wrap: the × covers none. Remote-images banner: same on its ×; each click keeps images blocked and closes the banner.
- [ ] Status bar targets: with fixable lint warnings, click just above and just below the text of the warnings count and of Fix all: each works. Same with Update ready: restart when an update is ready. Tab to each: the focus ring shows whole.
- [ ] Pie charts: open examples/village-fete.md in Read. Every slice of the cake vote ("Lemon drizzle" first) stands out from the page and shows its percentage. Change the theme's accent colour in Settings: slices change at once. Set that theme's background to #767676: every percentage still reads, in black or white.
- [ ] Lint count colour: one lint warning: "1 lint warning" in orange. Fix it: "0 lint warnings" in the bar's grey, no move or size change. Tab to it: ring shows whole.
- [ ] Text that wraps: at about 500 px wide, a long lint message in the lint list shows whole on more lines, no "…". The remote-images banner, in Read and Split, wraps its text and keeps its buttons whole, below the text when narrow.
- [ ] Formatting shortcuts: point at each formatting toolbar button. Tooltips: "Bold (⌘B)", "Italic (⌘I)", "Heading (⇧⌘H)", "Link (⌘K)", "Bulleted list (⇧⌘8)", "Task list (⇧⌘9)", "Insert table (⇧⌘T)", "Code block (⇧⌘C)". Windows and Linux: "Bold (Ctrl+B)", "Heading (Ctrl+Shift+H)" and so on. Each shortcut in the editor does what its button does.

### Screen readers

Run every check with VoiceOver (macOS), Narrator (Windows) and Orca (Linux). Pass: the reader says the quoted text, once, with the same names and order on all three, except where a check notes a difference. On Orca, buttons are "push button". Moving through content: VoiceOver VO-Right; Narrator scan mode (Caps Lock+Space), Caps Lock+Right Arrow, H for headings; Orca browse mode, Down Arrow, H for headings.

- [ ] Names: editor "notes.md, Markdown source"; preview "notes.md, preview". View > Split Right: "notes.md, Markdown source, view 2"; again: "view 3". Save As `other.md`: all names say `other.md`, cursor stays. New untitled doc: "Untitled-1, Markdown source" and "Untitled-1, preview" (or its tab's number).
- [ ] Names after a view closes: `notes.md` in Split, Split Right twice. Previews: "notes.md, preview", "notes.md, preview, view 2", "notes.md, preview, view 3". Close the middle view: last editor "notes.md, Markdown source, view 2", preview "notes.md, preview, view 2". Close the first too: the one left is "notes.md, Markdown source" and "notes.md, preview", with no number. Split Right: the new view takes the lowest free number, so it has none, and the existing one becomes "notes.md, Markdown source, view 2" and "notes.md, preview, view 2". Quit and reopen with two views, close the first: the one left has no number.
- [ ] Window title: `notes.md` active: "notes.md — Lintel", and the Window menu lists it. Open `other.md` in a second tab and switch to it: "other.md — Lintel". Save As `renamed.md`: "renamed.md — Lintel". All tabs closed: "Lintel". Settings: "Settings". To hear the title: VoiceOver VO-F2; Narrator Narrator+T; Orca Where Am I. Windows: taskbar and Alt+Tab show the same titles. Linux: title bar and window switcher do.
- [ ] Notices: run `lintel missing.md notes.bin`: "Could not open 2 files: missing.md, notes.bin", then each reason as its own sentence (fail if names or reasons run together or are missing). Move to the notice: its text and "collapsed" (macOS may say "pop-up button"). Open its panel (VoiceOver: VO-Space): the notice text as the dialog name, then the reasons. Escape: the notice text, collapsed. Repeat with the lint config status: its error when the panel opens.
- [ ] Settings heading (VoiceOver only): Settings, **Editor** in the sidebar: "Editor, heading level 2". First control: in the group "Editor".
- [ ] Settings group headings and hints: Settings > Appearance; group titles (Theme, Accent colour, Preview, Remote images) keep their size, weight and spacing. Headings list (VoiceOver rotor VO-U; others H): "Appearance" level 2; Theme, Accent colour, Preview, Remote images level 3. **Custom…**: "Light palette" and "Dark palette" level 4. Colour sample under Preview: in the group "Preview". Level 3: "Default mode for new tabs" (Editor), "Your words" (Spelling, with a saved word), "Rules" (Lint). Lint switch, after its name: "Documents in a folder with a .markdownlint file use that file's rules instead." Updates, Check for updates automatically: "Lintel checks GitHub once a day and downloads an update in the background."
- [ ] Empty window heading: all tabs closed: only the centred Open a file card, no "Lintel" text on screen. Headings: "Lintel" level 1, then "Recent" level 2 when there are recent files.
- [ ] Read when it appears: focus in the editor; each text is read when it appears, without moving to it. Fail if missed, read twice, or (where "at once") delayed until a long sentence ends. (1) `lintel missing.md` twice: "Could not open 1 file: missing.md" both times. (2) Type in `notes.md` unsaved, change and save it elsewhere: at once "notes.md changed on disk while you have unsaved edits."; with `notes.md` in two views (Split Right): once. (3) Remote images **Ask**, open a doc with `![x](https://example.com/x.png)`: "This document has remote images. They were blocked to protect your privacy." (4) Open a Markdown file over 2 MB (`big.md`): "big.md is a large file: preview is off. Switch to Split or Read to render it." Open `notes.md` too, quit with `notes.md` active, reopen: nothing about `big.md` until you switch to its tab, then that sentence. Quit with `big.md` active, reopen: that sentence as the window opens. (5) Update ready: "Lintel", the version, "is ready to install." Restart now: "Installing update…", also while the overlay is up. (6) Change a setting while the settings file is read-only: at once, why it could not be saved; change another: again. (7) After the update banner's Later, move through the window's end: no "is ready to install" left.
- [ ] Wide content: the document from "Wide tables, code and diagrams", in Read, Tab to each stop. Wide table: "Table" (group or region), then rows and columns. Long code block: "Code". Wide diagram: its earlier name, such as "Diagram, image", and no move into its shapes. Short table: a table, no "Table" region.
- [ ] Palette problems: Settings > Appearance, **Custom…** after the swatches. Default colours: no problem list read. Light palette: set Accent to a pale grey such as #BBBBBB: without moving, "Some colours are hard to tell apart:", then as separate items, once each: "The accent colour is too faint on the page.", "The accent colour is too faint on the toolbar and status bar.", "Text on accent-coloured buttons is hard to read." The lead-in shows above the same three lines as a list; no ratio such as "to 1". Accent picker: the same lead-in and list as its description after its name, with a pause between items (fail on "on the page The accent colour" run together). Link picker: no description. Drag across greys in the Accent colour panel for a few seconds: the list changes about 0.5 s after you stop and is read once. **Restore default colours**: accent and list stay. **Blue** swatch: list goes, nothing read. Quit and reopen Settings: colours saved.
- [ ] Images, diagrams and maths errors: Remote images **Ask**. Save: `Before ![A chart](https://example.com/c.png) after.`; `![Gone](gone.png)` (no such file); `Half $\frac{1}{$ done.`; a Mermaid block starting `graph TD`, `accTitle: Sales`, `accDescr: By month`; a second Mermaid block with no `accTitle`. In Read: "A chart" shows only alt text (the banner says once that remote images are blocked); "Gone" shows alt text plus a smaller grey line giving why it could not be read. Find (Cmd+F (Ctrl+F)) `privacy` matches only the banner; `month`: no match. Move through: "A chart, image", then "Remote images are blocked to protect your privacy."; "Gone, image", then its reason; the formula as its source, then the KaTeX error; first diagram "Sales, image", then "By month", with no move into its shapes or labels; second "Diagram, image". Fail if any reason, error or description is read twice (for example when the pointer rests on the formula). Copy from `Before` to the end and paste as plain text into TextEdit, Notepad or a Linux text editor (on Linux the copy is made in WebKitGTK): no KaTeX error, no "By month". Print to PDF: each image box shows alt text and "Image not available", no file path or read error. HTML export: each image shows and reads "Image not available" with its alt text as name, such as "A chart, image" (check macOS in Safari with VoiceOver); first diagram "Sales, image", then "By month".
- [ ] Tab names and outline rows: open `notes.md` and `other.md`. Pin `notes.md`, type unsaved: tab "notes.md, pinned, unsaved changes"; its tab panel has the same name. Save: "notes.md, pinned". Save As `renamed.md`: "renamed.md, pinned". Drag into a new right split: unchanged. `other.md` in the background, changed and saved elsewhere: "other.md, updated"; deleted on disk: "other.md, unsaved changes, deleted on disk", as its dot shows. A file typed in then changed elsewhere: ends "unsaved changes, changed on disk". Drag unsaved `other.md` to the front: "other.md, unsaved changes". Pin both, unpin the first: the moved tab keeps its full name. Save or revert, quit, reopen: same names, on-screen titles unchanged. Document with `# Intro` and `## Goals`, sidebar in Outline: "Intro, heading level 1", "Goals, heading level 2". Hover a fitting row: no tooltip; narrow until cut off: hover shows the whole heading; add a word, hover: new text. Narrow the window to hide tabs: the tab-strip end button is named by the count, such as "5 tabs"; its list shows file names as before.
- [ ] Formatting shortcuts: Bold button: "Bold, button", then the shortcut (VoiceOver: after a short pause; Narrator and Orca: as its description, "Bold (Ctrl+B)"). Fail if the name itself includes the shortcut. Same on Insert table.
- [ ] Lint card and lint list: three lines `# Notes`, `First line ` and `Second line ` (last two end in one space). Cursor on line 2, Option+Enter (Alt+Enter): "Lint issues at the cursor, dialog" (VoiceOver may say "web dialog"), the rule message such as "Trailing spaces", "Fix, button". Cmd+' (F8) without Escape: line 3's card, same way. Escape: back in the text. F6 to the status bar count: such as "2 lint warnings, button, collapsed". Enter: "Lint warnings, dialog", then "Ln 2", "MD009 no-trailing-spaces", its message, "button"; Down Arrow: next row the same. Tab on a fixable row: "Fix MD009 on line 2, button". Escape: focus on the count, collapsed. Fail if a card or row is read twice or lacks its message.

## Sidebar

Setup: two documents open in one window. Run every check on macOS, Windows and Linux unless it names an OS. "File manager" means Finder, Explorer or your Linux file manager.

- [ ] Open Folder by menu: with no folder open, File > Close Folder is greyed out. Hide the sidebar, choose File > Open Folder…: the folder picker opens. Cancel: nothing changes. Choose it again and pick `notes`.
  - Pass: sidebar shows unfolded in Files with the `notes` tree, View > Show Sidebar is ticked, Close Folder is enabled, both tabs stay open.
  - A second window has Close Folder greyed out until it has a folder.
  - The Files panel's Open Folder… button opens the picker in `notes`.
  - Focus a tree row, choose Close Folder. Pass: Files says "No folder open.", focus is on Open Folder…, tabs stay, Close Folder is greyed out.
  - Pass: "No folder open." and its buttons sit in the middle of the panel.
  - With a saved file active, Files also shows Open This File's Folder under Open Folder…; hovering it shows the folder's path. Click it. Pass: Files shows that folder's tree. With an unsaved tab active, the button is not there. German: "Ordner dieser Datei öffnen".
  - German: "Ordner öffnen …", "Ordner schließen".
- [ ] Folders from outside: with Lintel running and the sidebar hidden, run `lintel ~/notes` in a terminal. Pass: sidebar shows unfolded in Files with `notes`, the terminal keeps focus, `notes` is first in recent folders.
  - Windows and Linux: quit Lintel, run `lintel ~/notes a.md`. Pass: `a.md` in a tab, `notes` in Files.
  - Running, `lintel a.md ~/notes ~/other`. Pass: opens `a.md` and `notes`; status bar says "Lintel opens one folder per window. 1 folder was not opened." (German: "Lintel öffnet einen Ordner pro Fenster. 1 Ordner wurde nicht geöffnet.").
  - macOS: `lintel ~/notes` and a drop of `notes` on the Dock icon should open it. If not, write it down.
  - Two windows: drop a file and the folders `notes` and `other` on the second. Pass: it opens the file and `notes`, says 1 folder was not opened, first window unchanged. A drop of only files opens them with no message.
  - In every step above the focus stays where it was, not in the sidebar, except: with focus on a tree row, `lintel ~/other` moves it to the first row of the `other` tree.
  - Quit with `notes` open and the sidebar folded in Outline, then run `lintel ~/other` as Lintel starts. Pass: `other` opens, sidebar unfolded in Files.
- [ ] Recent folders: open `a`, `b`, `c`, `d`, `e`, `f`, `notes` in turn, then File > Close Folder.
  - Pass: Files shows "Recent folders" under Open Folder…: `notes` first, 5 folders, each name over its path. Home folders show as `~/…` on macOS and Linux; Windows shows full paths.
  - Pass: File > Open Recent shows recent files, a line, the same 5 folders with full paths ending in `/` (`\` on Windows), a line, Clear Menu.
  - Click `d` in Files: it opens and is first in both lists.
  - Close the folder, set Settings > Files > Recent files to 2: both lists show 2 folders. At 0: no heading or list, no Open Recent. Set back to 5.
  - Open a folder in a second window, switch back with Cmd+` (macOS) or Alt+Tab. Pass: it is first in the first window's list.
  - Open `notes`, rename `c` in a file manager, switch back. Pass: File > Open Recent no longer lists `c`, though a folder is open.
  - Replace folder `d` with a file `d`, switch back. Pass: `d` goes and never opens as a folder.
  - Restart with a folder open. Pass: order kept. Open Recent > Clear Menu: both lists empty.
  - Keyboard: Tab from Open Folder… reaches Open This File's Folder, if shown, then each recent folder with a 2 px accent ring. A screen reader reads "Recent folders" and each entry's name and path. German heading: "Zuletzt geöffnete Ordner".
- [ ] Files tree order: open a folder `notes` that holds `todo.md`, `README.md` and `drafts` (with `chapter-2.md`, `chapter-10.md`, `Chapter-3.md`). Pass: folders before files; numbers count as numbers and case is ignored, so in `drafts` the order is `chapter-2.md`, `Chapter-3.md`, `chapter-10.md`.
- [ ] Files active file: open `drafts/chapter-10.md` and `todo.md`, close `drafts`, cursor in `todo.md`. Switch to the `chapter-10.md` tab. Pass: `drafts` opens, `chapter-10.md` is highlighted and in view, cursor stays in the editor. Type without saving: ● shows after its name; Save: it goes.
- [ ] Files after outside changes: open `notes` and `drafts` in the tree. Use a file manager.
  - Add `new.md` to `drafts`. Pass: it shows within about a second without switching windows. Rename to `newer.md`, then delete: the tree follows.
  - Add folder `ideas` with `idea.md` in `notes`: `ideas` shows. Add `x.md` inside a new `.git` or `node_modules`: nothing shows.
  - Open `notes` in a second window: both trees update.
  - Delete `notes`: Files says "This folder is no longer there.".
  - Linux: `sudo sysctl fs.inotify.max_user_watches=16`, open a folder with more than 16 sub-folders. Pass: status bar says "This folder is too large to watch. Lintel updates the list when you return to the window." once; an outside add shows only after you switch away and back. Restore the limit.
  - Windows: open a folder by UNC path (`\\server\share`). Pass: no notice; an outside add shows when you return to the window.
- [ ] Rename: `notes` holds `todo.md`, `ideas.md`, `plan.md` and `drafts` (with `chapter-2.md` and `old/a.md`). Open `notes` in two windows; open `drafts` and `old` in the first. Do the steps in the first window, moving focus with the arrow keys.
  - Field: on `chapter-2.md` press F2. Pass: field named "Rename chapter-2.md", `chapter-2` selected; Left, Right, Home, End and typing stay in it. Escape: nothing renamed, focus on the row.
  - Other window's unsaved tab: in the second window open `drafts/chapter-2.md` and type without saving. In the first, F2, select all, `chapter-1`, Enter. Pass: row shows `chapter-1.md`, selected with focus; screen reader says "Renamed to chapter-1.md.". Second window: tab named `chapter-1.md` with ● and edits, tree shows it. Save there: written as `chapter-1.md`, no "Deleted on disk".
  - This window's unsaved tab: open `ideas.md`, type, F2, `thoughts`, Enter. Pass: tab `thoughts.md` keeps ● and edits.
  - Refused names: on `todo.md` F2, `notes.txt`. Pass: "A Markdown file name ends in .md or .markdown." under the field, read with the field; Enter renames nothing. Then `plan`: "There is already an item called plan.md here.". Escape: focus on `todo.md`.
  - Unchanged: F2 on `todo.md`, click the editor. Pass: field closes, nothing renamed.
  - Case only: F2, `Todo`, Enter. Pass: `Todo.md`, also on APFS and NTFS.
  - Folder: on `drafts` F2, `final`, Enter. Pass: `final` stays open with `old` open; second window's `chapter-1.md` tab follows; Open Recent lists nothing under `drafts`, and lists those files under `final`, in the same places.
  - Header: Tab to Collapse All, press F2. Pass: nothing happens. The header has no Rename button.
  - German: choose Deutsch in Settings. On `Todo.md` F2. Pass: field named "Todo.md umbenennen". Escape.
- [ ] New File and New Folder: open `notes`.
  - Header: New File and New Folder come before Collapse All, each at least 24 by 24 px.
  - New File. Pass: field "Name of the new file" is the first tree row, with focus; clicking moves the caret, dragging selects. `ideas`, Enter: `ideas.md` appears, opens in the active group, row selected.
  - Select `drafts`, New Folder. Pass: field opens at the root. `empty`, Enter: `empty` listed with no Markdown, row selected with focus. Delete it in a file manager: row goes.
  - New File, `notes.txt`, Enter. Pass: "A Markdown file name ends in .md or .markdown." under the field, read with the field; nothing made.
  - Try `todo`, `con`, `CON .md`, `a:b`, `.hidden`, `node_modules`, a name ending in a space. Pass: each shows its reason; a screen reader reads it only on Enter.
  - Escape closes the field; focus returns to New File.
  - Field with `notes.txt`, click the editor: closes, nothing made. Field with `later`, click the editor: `later.md` made and opens.
  - Outside Lintel make folder `images` holding only a picture. New Folder, `images`, click the editor. Pass: field closes, status bar says "There is already an item called images here.", focus stays in the editor.
  - New File, type `draft`, then switch to Outline, fold or hide the sidebar. Pass: nothing made; when Files shows again no field, focus unchanged.
  - Folder with no Markdown: New File opens the field above "No Markdown files in this folder.". Rename the open folder outside Lintel: both buttons greyed out.
  - German: "Neue Datei", "Neuer Ordner".
- [ ] Move to Trash: `notes` holds `todo.md`, `plan.md`, `drafts` (with `chapter-2.md`, `chapter-10.md`). Open `notes` in two windows. First window: open `drafts`, open `drafts/chapter-2.md`, type without saving. Second: open `drafts/chapter-10.md`. Do the steps in the first, moving focus with the arrow keys.
  - Prompt: Delete on `plan.md`. Pass: prompt "Move “plan.md” to the Trash?" ("…to the Recycle Bin?" on Windows) covers the window; focus on Cancel with a 2 px ring; Tab and Shift+Tab stay on its two buttons; click the editor and press Cmd+W or Ctrl+W: nothing happens. Escape: nothing moved, focus on `plan.md`. Delete, Enter: nothing moved.
  - Over lint list: open the lint list from the status bar, F6 to a tree row, Delete. Pass: prompt and dimmed backdrop cover the lint list. Escape.
  - macOS: Cmd+Backspace on `plan.md` opens the prompt; Escape. Windows and Linux: Ctrl+Backspace does nothing.
  - Folder: Delete on `drafts`. Pass: "It holds 2 Markdown files. 1 is open with unsaved changes. Its tab closes and the changes are lost.". Tab, Enter on Move to Trash (Move to Recycle Bin on Windows). Pass: `drafts` leaves the tree, focus on `plan.md`, `chapter-2.md` tab closes with no Save prompt, screen reader says "Moved drafts to the Trash.". Second window: `chapter-10.md` tab stays and says "Deleted on disk". `drafts` is in the Trash (Recycle Bin on Windows); restore it there: it returns closed.
  - German: choose Deutsch in Settings. Delete on `todo.md`. Pass: "„todo.md“ in den Papierkorb verschieben?" with "Abbrechen" and "In den Papierkorb verschieben". Escape.
- [ ] No trash on a network drive: move a file from a network-drive folder to the Trash. It must never be deleted outright.
  - macOS: SMB share under `/Volumes` (no Trash). Pass: status bar says "Could not move … to the Trash or Recycle Bin:" plus the reason; file still there; tab open. If it moved, write down where.
  - Windows: share with no Recycle Bin. Pass: same.
  - Linux: NFS or SMB mount. Pass: file goes to the mount's trash (`.Trash-1000` or similar) or is copied to your home Trash and removed from the mount (docs/known-issues.md), and can be restored. If it cannot move: same message, file still there.
- [ ] Files menus: `notes` holds `todo.md`, `plan.md`, `drafts` (with `chapter-2.md`). Open `notes` and `plan.md`.
  - Row menu: right-click `todo.md`. Pass: Open, Open to the Side, line, New File, New Folder, line, Rename…, Move to Trash (Move to Recycle Bin on Windows), line, Reveal in Finder (Show in Explorer on Windows, Show in Folder on Linux), Copy Path. No browser menu. On `drafts`, Open and Open to the Side are greyed out.
  - Hints: macOS shows F2 and ⌘⌫; Windows shows F2 and Delete; Linux may show none (write down what it shows). Menu closed: focus `todo.md`, F2, Escape, Delete (Cmd+Backspace on macOS), Escape. Pass: field and prompt each open once. Menu open: F2; write down whether anything happens.
  - Open: on `todo.md`: opens in the active group. Open to the Side on `chapter-2.md`: new group right of the active one.
  - Click the `plan.md` tab, Open to the Side on `plan.md`: second view in a new group to the right. Scroll it far down, Open to the Side on `todo.md`: its view starts where `todo.md`'s own view is.
  - Second window with `notes` and `README.md` open: in the first, Open to the Side on `README.md`. Pass: second window comes to the front with its tab; first opens nothing.
  - New File on `drafts`: field opens inside `drafts`. New Folder on `todo.md`: field at the root. Rename… on `todo.md`: field as with F2. Move to Trash: prompt opens. Escape each.
  - Reveal on `todo.md`: file manager shows `notes` with `todo.md` selected. On `drafts`: `notes` with `drafts` selected. Write down any file manager that selects nothing or opens `drafts` itself.
  - Copy Path on `drafts`, paste in the editor: full path of `drafts`.
  - Header: right-click the folder name, then the empty space below the rows. Pass: New File, New Folder, Collapse All; Collapse All closes `drafts`. Right-click inside the New File field: the field's own menu shows.
  - Keyboard: focus `todo.md`, Shift+F10 (and the Menu key if present). Pass: its menu opens once at the mouse pointer. Choose Copy Path with arrows and Enter. macOS: Shift+F10 in the editor opens no menu (docs/known-issues.md).
  - Prompt: Delete on `plan.md`, then right-click a row. Pass: no menu. Escape.
  - German: choose Deutsch in Settings. Row menu: "Öffnen", "Zur Seite öffnen", "Neue Datei", "Neuer Ordner", "Umbenennen …", "In den Papierkorb verschieben", "Im Finder zeigen" ("Im Explorer anzeigen" on Windows, "Im Ordner anzeigen" on Linux), "Pfad kopieren". Header: "Neue Datei", "Neuer Ordner", "Alle einklappen".
- [ ] Fold: with no folder open, press « at the top of the sidebar. Pass: a 40 px strip with Files, Outline and » buttons; the current mode's button is lit with a thin grey border.
  - Strip Files button: sidebar unfolds in Files, "No folder open.", focus on Open Folder….
  - Fold, press »: unfolds in the last mode.
  - Click « and » while typing: focus stays in the editor.
  - Tab to «, Space: focus moves to »; Space there moves it back.
- [ ] Mode tabs: Tab to the Outline tab. Left Arrow: Files selected with focus at once. Right Arrow, Home, End move and wrap. A screen reader names the list "Sidebar view" and each tab with its selected state.
  - Narrowest window (sidebar 160 px): both tabs show in full, no "…", in English and German ("Dateien", "Gliederung"); « may move below.
  - Files, no folder: Tab from the tabs reaches Open Folder… with a ring.
  - No tab open: Outline says "Open a document to see its outline."; the empty-window panel sits right of the sidebar, never over it.
- [ ] Hide: fold the sidebar, turn off View > Show Sidebar. Pass: strip goes, tab groups take the full width. Turn on: strip returns.
- [ ] View > Files and Outline: fold in Outline, turn off Show Sidebar.
  - View > Files: sidebar unfolded in Files, focus on Open Folder… (no folder), Show Sidebar ticked.
  - View > Outline: Outline shows, focus on the current heading.
  - In the editor, Cmd+Shift+E and Cmd+Shift+O (macOS) or Ctrl+Shift+E and Ctrl+Shift+O: each does the same once.
  - From Settings' menu bar, View > Files and Outline: nothing changes in the document window.
- [ ] Resize: drag the edge to about 300 px in Outline, select Files: width stays. Double-click the edge: back to 210 px. Narrow the window: sidebar narrows so tab groups keep at least 320 px.
- [ ] Folder after a restart: open `notes`, fold in Outline, quit, start. Pass: still folded in Outline; Files shows `notes`.
  - Close every tab in a second window that has a folder, quit, start: it returns with its folder.
  - Rename `notes` while Lintel is closed, start. Pass: status bar says "The folder notes from last session was not found."; Files says "No folder open."; F6 lands on Open Folder….
- [ ] Files tree keys: F6 until focus is in the sidebar: a tree row.
  - Down, Up, Home, End move between visible rows.
  - On `drafts`: Right opens it, Right again goes to its first file, Left goes back, Left again closes.
  - Enter opens a file, or opens or closes a folder.
  - Type "ch" quickly: next row starting "ch". Wait a second, "t": `todo.md`.
  - Click a file: opens. Click a folder or arrow: toggles.
  - Focused row shows a 2 px accent ring.
- [ ] F6 into the sidebar: in the editor, F6 and Shift+F6 cycle toolbar, sidebar, document, status bar. The sidebar stop is: Files with folder, the active tab's file row if shown, else the first row; Files with no folder, Open Folder…; Outline, the current heading (the Outline tab if no headings); folded, the strip's button for the current mode.
- [ ] Files tree with a screen reader (VoiceOver on macOS, Narrator on Windows, Orca on Linux): move into the tree. Pass: "Files in notes", a tree; each row read with name, level and place such as "2 of 4"; folders say expanded or collapsed; the active tab's file is selected and arrows do not change that. Unsaved row: "chapter-10.md, unsaved changes" (German: "chapter-10.md, nicht gespeicherte Änderungen").
- [ ] Delete in the editor: open `todo.md` from the tree, so its row is selected, with the cursor in the editor. Delete, and Cmd+Backspace (macOS) or Ctrl+Backspace: text only, no prompt, no file leaves the tree or goes to the Trash.
- [ ] Linux (IBus): Ubuntu with IBus running, Ctrl+Shift+E in the editor: sidebar shows Files. If IBus starts emoji input instead, the item keeps its shortcut; write it down for docs/known-issues.md.
- [ ] Row text: right-click a file row in Files, Escape; double-click another row, then an Outline heading. Pass: no name text stays selected. F2 on a row: mouse and Shift+Arrow still select text in the field.
- [ ] Recent files (macOS and Linux): close every tab. Pass: under Recent, a file in your home folder shows `~` or `~/…`; pointing shows the full path. On Windows both lists show full paths.
- [ ] Trash question: Move to Trash on a file in Files. Make the window as small as it goes (Windows: also 200% scaling). Pass: the question sits in the middle of the window; every part scrolls into view, also by dragging the scrollbar; text wraps; Cancel and Move to Trash stay whole.
- [ ] Focus ring: type in a document, click a file row. Pass: highlighted, no ring. Down Arrow: ring on the next row.
- [ ] Hiding a focused sidebar: focus a Files row, View > Show Sidebar. Pass: sidebar hides, editor has focus; with no tab open, Open a file has it.

## Languages

Setup: run on the first build with German, on macOS, Windows and Linux. Set your computer's language to English. Open saved `notes.md` in Split with a few lint warnings. In every check, look for cut-off or overlapping text at the first window size and at 480 px wide; write down the platform and where.

- [ ] Choose Deutsch: Settings > Appearance > Language > **Deutsch**. Pass: with no restart, Settings and all document windows change to German; the list says Sprache with Systemsprache, English, Deutsch.
- [ ] Menus (macOS): bar reads Lintel, Datei, Bearbeiten, Ansicht, Fenster, Hilfe. Pass: every Lintel item in every menu is German, including Ausschneiden, Kopieren, Einfügen. Items macOS adds (Dienste, some in Bearbeiten, Fenster, Hilfe) may stay English (docs/known-issues.md). Editor and tab right-click menus are German.
- [ ] Menus (Windows and Linux): bar reads Datei, Bearbeiten, Ansicht, Fenster, Hilfe; every item German. Press Alt (F10 on Linux) and open each menu. Pass: only Ausschneiden, Kopieren, Einfügen, Alles auswählen, Info (and on Windows Minimieren, Maximieren), and the same edit items in right-click menus, have an underlined letter; none share a letter in one menu; the letter runs the item. Editor and tab right-click menus are German. Menu shortcuts may say Ctrl (docs/known-issues.md); tooltips say Strg, such as "Speichern (Strg+S)".
- [ ] Status bar: shows warnings such as "2 Lint-Warnungen", Alle beheben, cursor such as "Z. 3, Sp. 7", word count, Gespeichert. Type a letter: Nicht gespeichert. Paste over 1,000 words: the count reads like "1.234 Wörter". Open the lint list from the count; on a warning press Option+Enter (Alt+Enter on Windows and Linux). Pass: list and card in German; markdownlint's bracketed detail stays English.
- [ ] A notice: in a document with no warnings, Cmd+' (F8 on Windows and Linux). Pass: status bar "Keine weiteren Lint-Probleme", read in German by VoiceOver, Narrator or Orca.
- [ ] Screen reader names: with VoiceOver, Narrator or Orca, pin `notes.md` and type without saving. Pass: tab "notes.md, angeheftet, nicht gespeicherte Änderungen"; sidebar tabs "Dateien" and "Gliederung" in "Seitenleistenansicht"; for `# Notizen` and `## Ziele`, outline rows "Notizen, Überschrift Ebene 1" and "Ziele, Überschrift Ebene 2"; editor "notes.md, Markdown-Quelltext".
- [ ] Settings: open Darstellung, Editor, Dateien, Lint, Rechtschreibung, Updates. Pass: every heading, label, button and hint is German.
- [ ] A dialog and Escape: type in `notes.md` without saving, close the tab (Cmd+W, Ctrl+W). Prompt asks about „notes.md“ with Speichern, Nicht speichern, Abbrechen. Escape. Pass on Windows and Linux: prompt closes, tab stays, text kept. macOS: write down what Escape does. Fail anywhere if Escape saves, closes the tab or loses text.
  - Replace prompt: with unsaved edits, change `notes.md` in another editor and save, then save in Lintel. Pass: Ersetzen and Abbrechen; Escape does not replace the file.
- [ ] Switch back: Settings > Darstellung > Sprache > **English**. Pass: with no restart, Settings, documents, menus and right-click menus are English.
- [ ] Match system: choose **Match system**: stays English. Set the computer to German, quit and reopen: German. Set it to a language Lintel lacks, such as French, reopen: English. Set the computer back to English.
