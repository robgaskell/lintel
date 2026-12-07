# Smoke test: Windows and Linux

Run once, after the v0.2.0 tag, with builds installed from its draft release (see
docs/releasing.md), on:

- Windows 10 or 11 (x64), with the `.exe`
- Ubuntu 24.04 arm64, with the `arm64` `.deb`
- an x64 Linux machine or VM, with the `amd64` `.deb`
- an RPM system such as a Fedora VM, with the `.rpm` for its architecture

"Linux" lines apply to every Linux system above. macOS is checked in each step as it is
built. Mark each line pass or fail, and note what happened on a fail.

## Installing (M8.2)

- [ ] Windows: run the `.exe` installer. If SmartScreen shows "Windows protected your PC", **More info > Run anyway** lets it run, as the README says. Lintel installs and opens.
- [ ] Ubuntu 24.04 arm64: `sudo apt install ./Lintel_*_arm64.deb` installs with no missing packages, and Lintel opens from the app list.
- [ ] Linux, after installing the package and before Install command-line tool: `grep MimeType /usr/share/applications/Lintel.desktop` lists `text/markdown`, and `command -v lintel` prints `/usr/bin/lintel`.
- [ ] x64 Linux: `sudo apt install ./Lintel_*_amd64.deb` installs with no missing packages, and Lintel opens and shows a `.md` file.
- [ ] RPM system: `uname -m` names the architecture. `sudo dnf install ./Lintel-*.aarch64.rpm` (on `aarch64`) or `sudo dnf install ./Lintel-*.x86_64.rpm` (on `x86_64`) installs, and Lintel opens.

## Opening files (M5.1)

- [ ] Windows and Linux: with Lintel running, `lintel <file>.md` from a terminal adds a tab and the terminal keeps focus. Double-clicking a .md file opens it in Lintel.
- [ ] Windows, `.exe` installer: give `.md` files another default app (for example Notepad), then install Lintel. Double-clicking a .md file still opens Notepad, and right-click > **Open with** lists Lintel. Opening with Lintel adds a tab. (So the double-click line above is checked with Lintel chosen as the default.)
- [ ] Windows, `.exe` installer: uninstall Lintel. `.md` files still open with Notepad, and **Open with** no longer lists Lintel.
- [ ] Windows and Linux: `lintel missing.md notes.bin` from a terminal shows no dialog. The window's status bar says "Could not open 2 files: missing.md, notes.bin". Click it: a panel above the status bar says why, one line per file.
- [ ] Windows and Linux: `lintel <folder>` opens nothing and shows no message.
- [ ] Windows: open `Notes.md`, then run `lintel notes.md` (the same file in different letter case) from a terminal. Lintel shows one tab for it, not two.

## Command-line tool and default app (M5.2)

- [ ] Windows: Install command-line tool, then `lintel x.md` in a new terminal works. Make default opens the Default apps settings page.
- [ ] Linux: Install command-line tool, then in a new terminal `command -v lintel` prints `~/.local/bin/lintel` (expanded), and `lintel x.md` returns to the prompt at once. Closing that terminal leaves Lintel open.
- [ ] Linux: after Make default, `xdg-mime query default text/markdown` prints `Lintel.desktop`, `ls ~/.local/share/applications/` lists no Lintel entry, and double-clicking a .md file opens it in Lintel.

## Printing (M7.1)

- [ ] Windows/Linux: Ctrl+P opens one print dialog showing the active document, not a blank page, also before any File > Print since Lintel started.
- [ ] Windows: with the cursor in the editor, press Ctrl+F. Only Lintel's find panel opens; WebView2's own find bar does not show (from 0.2.2).
- [ ] Windows and Linux: File > Print opens a dialog and prints a page. Note any failure in docs/known-issues.md.
- [ ] Windows and Linux: File > Export as PDF shows a hint, then the print dialog. The hint names the dialog's PDF option (Windows: "Microsoft Print to PDF"; Linux: "Print to File", then PDF), and choosing it saves a PDF. Note any other wording.
- [ ] Windows: if a printed page shows `tauri.localhost`, check that turning off headers and footers removes it.

## Unsaved edits (M7.1)

- [ ] Windows: type in a document without saving, then press F5 and then Ctrl+R. The window does not reload, and the unsaved edits are still there.

## HTML export (M7.2)

- [ ] Windows and Linux: File > Export as HTML… offers `<name>.html`. Change the name to one without `.html` and save. Note whether the saved file ends in `.html`; if it does not, add that to docs/known-issues.md.

## Word export (M7.3)

- [ ] Windows and Linux: File > Export as Word… offers `<name>.docx`. Change the name to one without `.docx` and save. Note whether the saved file ends in `.docx`; if it does not, add that to docs/known-issues.md.
- [ ] Windows and Linux: open the exported file in Word (on Linux, LibreOffice). It opens without a repair prompt, and a flowchart shows as a picture with its labels.

## Keyboard and tabs on Windows and Linux (Rulings 62 and 182)

- [ ] Windows, with the cursor in the editor: type a word, wait two seconds, type a second word, then press Ctrl+Z once. Only the second word goes, not both. Ctrl+Shift+Z once brings back only that word.
- [ ] Windows, with the cursor in the editor: Ctrl+S saves, Ctrl+W closes the tab, and Ctrl+Q quits (asking first about unsaved edits).
- [ ] Windows (v0.2 Ruling 58), with the cursor in the editor: Ctrl+N, Ctrl+O, Ctrl+Shift+S, Ctrl+, , Ctrl+1/2/3, Ctrl+\\, Ctrl+Tab, Ctrl+Shift+Tab, Ctrl+Alt+F and Ctrl+Shift+Z (after a Ctrl+Z) each work once: one new document, one Open dialog, one Save As dialog, Settings, Edit/Split/Read, one new view on the right, the next and the previous tab, Find and Replace, and one redo.
- [ ] Linux (v0.2 Ruling 58), with the cursor in the editor: the keys in the line above each work once, with the same results.
- [ ] Windows and Linux: dropping a `.md` file from Explorer or the file manager on the window opens it in a tab.

## v0.2.0 features (v0.2 spec items 1 to 13a)

- [ ] Windows and Linux (item 1): close every tab, so the window shows its empty page. With the mouse, click "Open a file": the Open dialog shows. Click "Create one": a new document opens. Close it, then click a file in the recent list: it opens in a tab.
- [ ] Windows and Linux (item 2): open three documents. Drag a tab to another place in its strip: it moves there. Drag a tab to the right edge of the document: a shaded drop area shows while you drag, and on release the tab opens in a new group on that side. Drag a tab from one group onto the other group's tab strip: it moves into that group.
- [ ] Windows and Linux (item 3): drop a file that is not text, such as a `.zip`, on the window. Nothing opens, and a message says "Lintel opens UTF-8 text files only."
- [ ] Windows and Linux (item 4): open Settings with Ctrl+, and scroll each section to its end with the mouse wheel. In Lint, the list scrolls down to the last of the 53 rules.
- [ ] Windows and Linux (item 5): a toolbar runs across the top of each document window, above the tab strips, with New, Open, Save, Undo, Redo, Split Right, Split Down and Outline in that order. Hovering a button shows its name and shortcut, such as `Save (Ctrl+S)` and `Split Right (Ctrl+\)`; Split Down and Outline show their name only. Each button acts on the active tab. With no tab open, Split Right and Split Down are greyed out. Outline is pressed while the outline shows.
- [ ] Windows and Linux (item 6): untick View > Show Toolbar. The toolbar and each pane's formatting buttons go, in every window, and each pane's Edit/Split/Read switch stays. Quit and reopen Lintel: they are still hidden. Tick it again: they come back.
- [ ] Windows and Linux (items 7 and 8): the outline is one column at the left of the window, between the toolbar and the status bar, left of every group. Click a tab in another group: the outline shows that tab's headings. Click the collapse button at the top of the column: it becomes a narrow rail with an expand button. Expand it and drag its right edge: the pointer shows a resize arrow, and the width stops at about 160 px and 480 px. Double-click the edge: the width goes back to 210 px. Drag it wider again, collapse it, then quit and reopen Lintel: the outline is still collapsed, and expanding it shows the width you set. View > Show Outline hides the column completely.
- [ ] Windows and Linux (item 9): put the cursor on a lint-underlined word whose issue has a fix, and press Alt+Enter. A lint card opens with focus on its first Fix button. Enter applies the fix, closes the card and leaves the cursor where it was. On another issue, press Alt+Enter, move between the card's buttons with Tab and Shift+Tab, then press Escape: the card closes with no change. After each, typing goes into the editor. With no issue at the cursor, Alt+Enter does nothing.
- [ ] Windows and Linux (item 9a): click "N lint warnings" in the status bar. A panel opens above the status bar, headed "N warnings, M fixable" with Fix all, and lists every issue sorted by line. Up and Down move between rows. Enter on a row moves the cursor to that issue and closes the panel. Open it again and press Escape: it closes.
- [ ] Windows and Linux (item 11): with one tab open, press `Ctrl+\` (`Cmd+\` on macOS). The tab stays, and a second view of the document opens in a new group on the right. View > Split Down opens a view below in the same way. Type in one view: the text shows at once in the other. Press Ctrl+Z in the other view: that typing goes. Both tabs show the document as unsaved, and one Ctrl+S saves it. Each view keeps its own cursor and scroll position.
- [ ] Windows and Linux (item 12): make an unsaved edit in a document shown in two views, then close one view. It closes with no prompt, and the other view keeps the edit. Close the last view: Lintel asks about the unsaved changes.
- [ ] Windows and Linux (item 13): open two windows, split a document in one, and scroll each view to a different place. Quit and reopen Lintel: every view is back in its group, each at its own scroll position.
- [ ] Windows and Linux (item 13a): Help > About Lintel shows the version 0.2.0 once, not "0.2.0 (0.2.0)" or "0.2.0 ()", and the address https://github.com/robgaskell/lintel (as plain text on Windows). Help > Lintel on GitHub opens that page in the browser.

## Dragging tabs between windows (v0.2 M5.2)

- [ ] Drag a tab out of the window onto the bare desktop and release: it opens in a new window whose top-left corner is at the pointer (on Windows, a few pixels off, where the window's invisible resize border is), moved in to stay on that screen. The tab is gone from the first window.
- [ ] With two Lintel windows open, drag a tab from one onto the other and release: the tab moves into the other window's active group, with its unsaved edits.
- [ ] macOS and Windows only: drag a tab out and release it over another app's window that covers a Lintel window: it opens in a new window, not in the covered one. On Linux it can move into the covered window, as docs/known-issues.md says.
- [ ] Windows, two screens with different scaling (say 100% and 200%): drag a tab out onto each screen in turn; the new window opens on that screen, near the pointer.
- [ ] Linux on X11: drag a tab onto a second window and out to the desktop, as above. On Wayland it opens in a new window wherever the system puts it, as docs/known-issues.md says.

## Image drops (v0.2 M5.3)

- [ ] Windows and Linux: open a saved document in Split. Drop a `.png` from Explorer or the file manager onto a line in the middle of the editor. A reference such as `![photo](photo.png)` goes on its own line at that line, not a line or more above or below it (v0.2 Ruling 44: Windows positions are divided by the scale factor, Linux positions are used as they are). On Windows, try this at 100% and at 150% or 200% scaling.
- [ ] Windows and Linux: drop the image on the preview side instead. The reference goes at the editor's cursor.
- [ ] Linux: select a word in the editor and drag it to another line. The word moves. Drag some text from another app into the editor: it is inserted.
- [ ] Windows: select a word in the editor and drag it to another line, then drag some text in from another app. Nothing changes in either case, as docs/known-issues.md says.

## Right-click menus (v0.2 M5.7)

- [ ] Windows and Linux (v0.2 Ruling 61): right-click a tab, then the editor. Each menu opens at the pointer, not above it. Choose Split Right from the tab menu, then click once on a tab's close mark: the tab closes on that first click.
- [ ] Windows and Linux (browser menu), in a document window and in Settings: right-click the lint list and an empty part of the window. No menu shows: no Back, Refresh, Reload, Save as or Print. Right-click a tab, then the editor: Lintel's own menus open. Right-click in a find field: Cut, Copy and Paste show. Select text in the preview and right-click it: a menu with Copy shows, and Copy copies the text.
- [ ] Windows (v0.2 Ruling 56): open README.md, drag CLAUDE.md in from Explorer, choose Split Right from the tab menu, close CLAUDE.md, drag CLAUDE.md in again, then right-click README.md's tab. The menu works and Lintel does not hang.
- [ ] Open four documents in one group and edit the fourth without saving. Right-click the first tab: Close Tabs to the Left is greyed out. Right-click the second tab and choose Close Tabs to the Right: Lintel asks about the edited one, and Cancel closes nothing. Choose it again and answer Don't Save: only the first two tabs stay. Choose Close Tabs to the Left on the second: only it stays.

## Updating (M8.3)

Run after v0.2.0 is published, on each system above with v0.1.0 installed (see "Testing
the updater" in docs/releasing.md). If the steps above replaced v0.1.0, install v0.1.0
again from its release first.

- [ ] Windows and Linux: open Lintel 0.1.0. Once the update has downloaded, the status bar shows **Update ready: restart**, or **Settings > Updates > Check now** finds Lintel 0.2.0.
- [ ] Windows and Linux: with an unsaved edit, choose **Update ready: restart**. Lintel asks about the edit first, and **Cancel** keeps Lintel running with the update still ready.
- [ ] Windows: choose **Update ready: restart** and answer the prompt. The installer runs, and Lintel opens again as 0.2.0 (**Settings > Updates** shows **Lintel 0.2.0**) with the same windows and tabs.
- [ ] Linux: choose **Update ready: restart** and answer the prompt. The system asks for your password, as docs/known-issues.md says. After it, Lintel opens again as 0.2.0 with the same windows and tabs.
- [ ] Windows and Linux: on 0.2.0, **Settings > Updates > Check now** says Lintel is up to date.

## v0.2.1 checks

Run on 0.2.1 builds, on Windows, Linux and macOS. "Cmd" is "Ctrl" on Windows and Linux.

- [ ] Windows, Linux and macOS (find in Read): switch to Read and press Cmd/Ctrl+F. A find bar opens and the count shows as you type. Enter and Shift+Enter move to the next and the previous match. Escape closes the bar. A match inside a closed `<details>` is not counted or made current; only its summary is searched.
- [ ] Windows and Linux (print): Ctrl+P opens one print of the active document, not a blank page. If two print dialogs show, note it. On Windows this is a failure from 0.2.2. On Linux it is a known issue: WebKitGTK may start its own print (docs/known-issues.md).
- [ ] Windows, Linux and macOS (lint list): open the lint list from the status bar and click a row. The list stays open and the cursor moves to that issue. Type in the editor: the cursor stays above the list, not hidden behind it. Escape closes the list.
- [ ] Windows, Linux and macOS (update bar): when an update is ready, a bar shows with **Restart now** and **Later**. **Later** hides it. **Restart now** asks about unsaved edits, then restarts into the new version.
- [ ] Windows, Linux and macOS: **Settings > Updates > Restart now** restarts the same way. With only Settings open and no document window, it says "Open a document window, then try again."
- [ ] macOS: after an update restarts Lintel, the app comes back in front of other windows.

Updating from 0.2.0 to 0.2.1 uses 0.2.0's status-bar link ("Update ready: restart"); the new update bar and coming to the front apply from 0.2.1 onward.

## v0.2.2 checks

Run on 0.2.2 builds, on Windows, Linux and macOS. "Cmd" is "Ctrl" on Windows and Linux.

- [ ] Windows, Linux and macOS (lint list): open the lint list. Its header has an × button at the right end. Clicking it closes the list and the cursor is back in the editor. Tab reaches the button and shows a focus ring.
- [ ] Windows, Linux and macOS (Escape): open the lint list, select some text in the editor and press Escape once. The list closes and the text stays selected. With the find panel open as well, the first Escape closes the find panel and the second closes the list.
- [ ] Windows, Linux and macOS (find bars): press Cmd/Ctrl+F in Edit, then in Read, in light and in dark. Both bars use larger text, with fields and buttons about 28px tall. The editor's option reads "whole word", not "by word".
- [ ] Windows, Linux and macOS (tasks): in Read, click a `- [ ]` task box. It ticks, the tab shows unsaved, and Edit shows `- [x]`. Press Space on a focused task box: it unticks. One Cmd/Ctrl+Z puts it back. The file on disk does not change until you save.
- [ ] Windows, Linux and macOS (status bar): open a document with lint warnings and switch between Edit, Split and Read. The warning count stays in the same place, and Fix all never shows where the count was. Narrow the window to its smallest: some of the status text still shows, and the count and update link stay whole.
- [ ] Windows, Linux and macOS (bars): the update bar, the conflict bar (change an open file in another app while it has an unsaved edit) and Settings > Updates look as in 0.2.1. Their buttons show a pointer cursor and a focus ring when tabbed to.
- [ ] Windows (browser keys), in a document window: Ctrl+P opens one print dialog. Ctrl+F opens only Lintel's find. F5 and Ctrl+R do not reload. Ctrl+plus, Ctrl+minus and Ctrl+0 do not zoom. In Settings, Ctrl+P, Ctrl+F, F5 and Ctrl+plus do nothing. If a check fails, add it to docs/known-issues.md and edit the draft release's notes before publishing.
- [ ] Windows and Linux (browser print): open a document with a Mermaid diagram and an image, in Read, with the light theme. Select some preview text, right-click it and choose Print, if the menu offers it (on Linux, Ctrl+P may also start one). The print shows the whole document over as many pages as it needs, with nothing cut off at the right or bottom, and the diagram and image drawn, not source text. Note in docs/known-issues.md whether the menu offers Print; right-clicking the preview with nothing selected shows no menu.
- [ ] Windows and Linux (shortcut echo): press Ctrl+S, then within 1 second choose File > Save. Note whether both ran (two saves) or only one. Do the same with Ctrl+N and File > New. Add the result to docs/known-issues.md.
- [ ] Windows, Linux and macOS (update): on 0.2.1, once 0.2.2 has downloaded, the update bar shows "Lintel 0.2.2 is ready to install" once in each window. **Restart now** restarts into 0.2.2, and the bar does not show again.

## Maths checks

Run on the first build with maths, on Windows, Linux and macOS. Open
examples/village-fete.md, with its `images` folder next to it. "Cmd" is "Ctrl" on Windows
and Linux.

- [ ] Windows, Linux and macOS (maths preview): in Read, in light and then in dark, the section "Sums in the tea tent" shows its inline formula, its `$$` block and its `math` block drawn, not as source with dollar signs. Each formula is the colour of the text around it. In Split, scroll the editor past the formulas: the preview keeps in step.
- [ ] Windows, Linux and macOS (find over a formula): in Read, press Cmd/Ctrl+F and type `m`. Words around the formulas, such as "metres", are highlighted. Nothing inside a formula is highlighted, not even the m in m². Enter and Shift+Enter step through the matches and never stop on a formula. Then type `frac`: no match is found, though the `math` block's source has it.
- [ ] Windows, Linux and macOS (maths print): File > Print and File > Export as PDF each show the three formulas drawn as in Read, not as source text.
- [ ] Windows, Linux and macOS (maths in HTML): File > Export as HTML…, then turn off the network and open the saved file in a browser. The three formulas show drawn, in KaTeX's fonts, with no missing letters or empty boxes.
- [ ] Windows, Linux and macOS (maths in Word): File > Export as Word…, then open the file in Word (on Linux, LibreOffice). It opens without a repair prompt. The inline formula sits in its line, and the other two each sit on a line of their own. Each is an equation you can click into and edit, not a picture or source text.
- [ ] Windows, Linux and macOS (maths in Edit): in Edit, type `$a*b*c$ and *d*`, then a blank line, then on four lines of their own `$$`, `# h`, `- l` and `$$`. The b is not italic but the d is, and `# h` and `- l` are not styled as a heading or a list.

## Spelling checks

Run on the first build with spelling, on Windows, Linux and macOS. Use a new document with no
front matter, and set Settings > Spelling > language to English (UK) unless a check says otherwise.

- [ ] Windows, Linux and macOS (underline): in Edit, type `the colur and the colour`. About a third of a second after you stop typing, `colur` gets a wavy underline in its own colour, not lint's, and `colour` does not. Check it in the light and the dark theme. In Split, the editor half shows the underline and the preview does not; Read shows none. Paste 300 lines of text with a misspelt word at the end, then scroll to the end: the word is underlined soon after the scroll stops. Turn Settings > Spelling > Check spelling off: every underline goes at once; turn it on and they come back. Turning lint off does not remove them.
- [ ] Windows, Linux and macOS (Automatic follows the system language): set the language to Automatic. With the system language set to English (United States), type `the color and the colour`: `colour` is underlined. Change the system language to English (United Kingdom) and restart Lintel: `color` is underlined instead. On Linux, note in docs/known-issues.md what the system language setting gave.
- [ ] Windows, Linux and macOS (right-click suggestions): type `I saw teh cat`, put the cursor at the start of the line, then right-click `teh`. The menu's first line says `teh` is not in the dictionary, then up to 5 suggestions with `the` among them, then Add to Dictionary and Ignore, then Undo, Redo and the usual items. Choose `the`: the word becomes `the`, and one Cmd/Ctrl+Z brings `teh` back. Right-click a word spelt right, or the empty space past the end of a line that ends in `teh`: the usual menu shows, with no spelling items. Type `Lintell's`, right-click it and choose Add to Dictionary: neither `Lintell's` nor `Lintell` is underlined any more. Right-click `teh` again and choose Ignore: its underline goes in this document only. In a second window, type `teh`, right-click it and choose Add to Dictionary: the underline goes in both windows. Right-click several misspelt words in a row and choose a suggestion from the last: it is applied, so no click is lost. On Windows and Linux, put the cursor in `teh` and press the Menu key or Shift+F10: the menu shows the spelling items for `teh`.
- [ ] Windows, Linux and macOS (Alt+Enter card): put the cursor in a misspelt word and press Alt+Enter (Option+Enter on a Mac). A card opens at once, headed Spelling, saying the word is not in the dictionary, with Add to Dictionary and Ignore; the suggestions appear in it a moment later, and focus moves to the first. Tab and Shift+Tab move round the buttons, each with a visible focus ring; Enter on a suggestion replaces the word and puts the cursor after it; Escape closes the card with no change. With a screen reader on (VoiceOver, Narrator or Orca), the card is read as "Spelling at the cursor" and each suggestion as "Replace with …". Turn lint off and repeat: the card still opens at once. A suggestion one letter long, such as `a`, has a button at least as wide as it is tall.
- [ ] Windows, Linux and macOS (both marks on one word): with lint on, type a line of text, a blank line, then `**Teh cat**` alone in its own paragraph. Lint marks the whole bold line (emphasis used as a heading) and spelling marks `Teh`, so `Teh` shows both wavy underlines, each in its own colour, one below the other. Put the cursor on it and press Alt+Enter (Option+Enter on a Mac): the card names both the spelling problem and the lint rule.
- [ ] macOS (Next Misspelling): type `teh cat wrold`, then put the cursor at the start. Edit > Spelling > Next Misspelling shows Cmd+; beside it. Press Cmd+; with focus in the editor: `teh` is selected and its card opens. Press Escape, then Cmd+; again: `wrold` is selected; once more and it wraps to `teh`. Paste 300 lines of text, type `zebar` at the end, put the cursor at the start and press Cmd+;: the editor scrolls to `zebar` and opens its card. In Read, Cmd+; does nothing. With Settings focused, it does nothing.
- [ ] Windows and Linux (Next Misspelling): repeat the macOS check with F7, which Edit > Spelling > Next Misspelling shows beside it. Each press moves once, never two words, and holding F7 down moves only once. F7 opens no browser prompt, such as caret browsing on Windows. Choose the menu item with the mouse too: it moves once.
- [ ] Windows, Linux and macOS (Next Misspelling notices): in a document with no misspelt words, press Cmd+; (F7 on Windows and Linux): the status bar says "No more misspelt words" and the cursor stays where it was. Turn Settings > Spelling > Check spelling off and press it again: the status bar says "Spelling is off". With a screen reader on (VoiceOver, Narrator or Orca), each notice is read out. Press it twice in a row with nothing misspelt: the second notice is read out too.
- [ ] Windows, Linux and macOS (status bar language picker): in a document with no front matter, the status bar shows English (UK). Click it: a list opens just above the bar with English (UK), English (US) and Use the app default, and focus is on Use the app default. Choose English (US): the document starts with `---`, `lang: en-US`, `---`, the status bar shows English (US) and says Unsaved, `color` is no longer underlined, and one Cmd/Ctrl+Z takes the block away again. Press Tab until the language has a visible focus ring, then press Enter: the list opens; Up and Down move with a visible ring; Escape closes it and focus is back on the language. Open it with Space and choose Use the app default: the `lang:` line goes, and the block with it if nothing else was in it. In a document with `title: Notes` in its front matter, choosing a language adds `lang:` under `title:` and leaves `title:` as it was; Read, Print and File > Export > HTML show no `lang` row in the front matter card. Type `lang: de` into the front matter: the status bar says English (UK) and that `de` is not understood. Open the list and choose Use the app default, which is checked: the list closes and `lang: de` stays. Switch to Read and choose English (US): the front matter changes there too. Click outside the open list: it closes. At a window 480 px wide, with lint warnings and an update ready, the language and the update link stay whole and nothing overlaps. With a screen reader on (VoiceOver, Narrator or Orca), the button is read as "Spelling language: English (UK)" and the list items as choices, with the one in force checked. While an update installs, the language button is dimmed and does nothing. With `lang: en-GB # UK spelling` in the front matter, choosing English (US) keeps the comment. In a document whose front matter ends with `...` instead of `---`, choosing a language changes nothing and the status bar says "Could not set the language. Add or change the lang: line by hand.".
- [ ] Windows, Linux and macOS (picker hidden while spelling is off): turn Settings > Spelling > Check spelling off. The status bar language goes in every open window, and comes back when you turn Check spelling on. While it is off, the app's language can still be set in Settings > Spelling.
- [ ] Windows, Linux and macOS (Settings > Spelling): open Settings > Spelling. In a new profile, Check spelling is on and the language list shows Automatic, with English (UK) and English (US) as the other choices. With a document showing `colour` open, choose English (US): `colour` is underlined in the open editor at once, with no restart. Your words lists each saved word with a Remove button. With Settings still open, choose Add to Dictionary on `Lintell` in a document window: `Lintell` appears in the list at once. Press its Remove button: it leaves the list, `Lintell` is underlined again in every open window, and focus moves to the next word's Remove button, or the one before if it was last. Remove every word: the list says "You have no saved words. Add to Dictionary saves a word here." and focus is on that message. With a screen reader on (VoiceOver, Narrator or Orca), the switch is read as "Check spelling", the list as "Language", and each button as "Remove “…” from your words".
- [ ] Windows, Linux and macOS (target size): with the web inspector, check that every spelling button is at least 24 by 24 px: each button in the Alt+Enter card, the status bar language and each item in its list, and in Settings > Spelling the Check spelling row and each Remove button.
- [ ] Windows, Linux and macOS (keyboard only): without touching the mouse or trackpad, use every spelling action: Next Misspelling; the Alt+Enter card's suggestions, Add to Dictionary and Ignore; the status bar language and its list; and in Settings > Spelling, Check spelling, the language list and each Remove button. Each control shows a visible focus ring that nothing covers, and focus never drops to the window itself.

## Accessibility checks

Run on the first build with the accessibility pass, on the platform each part names. Open a
saved file called `notes.md` in Split unless a check says otherwise.

### Keyboard only

Use no mouse or trackpad. Each control you reach shows a visible focus sign that nothing covers.

- [ ] Focus line (macOS, Windows and Linux): in Split, with the editor focused, a 2 px accent line runs along the top of the editor and the cursor's line is highlighted. Press Tab until the preview has focus: the line moves to the top of the preview, and the editor shows no active line. Press Shift+Tab until the editor has focus: the line moves back. Press Shift+Tab until a toolbar button has focus: neither pane shows the line. In Edit only the editor shows it, and in Read only the preview. Repeat in the dark theme. For this check only, also use the mouse: click in the preview, then in the editor, and the line follows each click.
- [ ] Focus line with Find open (macOS, Windows and Linux): in Split, with the editor focused, open Find (Cmd+F, Ctrl+F on Windows and Linux). The line stays along the top of the editor, above the search panel, while the active-line highlight goes. Press Escape: the highlight comes back.
- [ ] Editor cards over the preview (macOS, Windows and Linux): in Split, put the cursor on a misspelt word near the right edge of the editor and press Option+Enter (Alt+Enter on Windows and Linux). The suggestions card shows in full, over the preview where it reaches it, not under the preview's text.
- [ ] Focus line when you switch apps: with the editor focused, switch to another app (Cmd+Tab, Alt+Tab on Windows and Linux). On Windows the line may stay; on macOS and Linux it may go. Either is fine. Switch back to Lintel: the line shows again on the pane that had focus.
- [ ] Focus after a tab change (macOS, Windows and Linux): open `notes.md` and `other.md` in Read, with `other.md` active. Press Tab until the `other.md` tab has focus, press Left, then Enter: `notes.md` shows and its preview has focus, with the focus line along its top. Move focus back to the `notes.md` tab, press Right, then Space: `other.md` shows and its preview has focus. Choose Window > Show Next Tab (Cmd+Shift+], Ctrl+Tab on Windows and Linux), then Show Previous Tab: each time the preview of the tab now shown has focus. Close the active tab (Cmd+W, Ctrl+W on Windows and Linux): the preview of the tab now shown has focus. Open a third document so there are three tabs, press Tab until a tab that is not active has focus, and press Delete: that tab closes and focus is on the tab that took its place (the next one, or the one before if it was last). Switch to Edit and repeat: each time the editor has focus. For this check only, also use the mouse: click a tab, and its preview (in Read) or editor (in Edit) has focus. Choose View > Split Right, click in the text of the other group's preview: that group becomes active, focus goes where you clicked, and any selection you make there stays.
- [ ] Lint list (macOS, Windows and Linux): in a document with lint warnings, press Tab until the status bar's lint warnings count has focus, then press Enter: the list opens with focus on its first row. Press Escape: the list closes and focus is back on the count, with a visible focus ring. Open it again, press Tab to its Close button and press Enter: focus is back on the count. Choose a row so the editor has focus, then press Escape there: the list closes and focus stays in the editor. In Read, open the list, click in the preview and press Escape: the list closes and focus stays in the preview.
- [ ] Empty window (macOS, Windows and Linux): close every tab with Cmd+W (Ctrl+W on Windows and Linux): focus is on Open a file, and Enter shows the Open dialog.
- [ ] Settings sections (macOS, Windows and Linux): open Settings (Cmd+, on macOS, Ctrl+, on Windows and Linux). Nothing in the section has focus yet. Press Tab until **Files** in the sidebar has focus and press Enter: focus moves to the "Files" heading at the top of the section, which shows an accent ring. Press Shift+Tab until **Files** has focus again and press Space: focus moves to the heading again. Press Tab: focus moves to the first control in Files.
- [ ] Busy buttons in Settings (macOS, Windows and Linux): in Settings > Updates, press Tab until **Check now** has focus and press Enter. While "Checking for updates…" shows, the button's text is grey, it keeps its focus ring, and pressing Enter or Space again starts no second check. In Settings > Files, do the same with **Install command-line tool**: it keeps focus until the result shows, and a second Enter does nothing.
- [ ] Restart now in Settings (macOS, Windows and Linux): when an update is ready, open Settings > Updates, press Tab until **Restart now** has focus and press Enter. While "Installing Lintel" and the new version number show, focus is on the "Updates" heading, not lost. If the install fails and Restart now comes back, focus is on Restart now again.
- [ ] Notices stay (macOS, Windows and Linux): run `lintel missing.md notes.bin` from a terminal (on macOS, install the tool first from Settings > Files) so the status bar says "Could not open 2 files: missing.md, notes.bin". Press Shift, Ctrl, Alt and Cmd on their own, move the mouse and click in the editor's margin: the notice stays. Press an arrow key every few seconds for 20 seconds: it stays, then goes about 10 seconds after the last press. Show it again and type a letter in the editor: it goes. Show it again and press Escape in the editor: it goes. Show it again, open Find (Cmd+F, Ctrl+F on Windows and Linux) and press Escape: Find closes and the notice stays. Show it again, open the spelling language list in the status bar and press Escape: the list closes and the notice stays.
- [ ] Notice details (macOS, Windows and Linux): with that notice showing, press Tab until the notice has focus (a ring shows round it) and press Enter: a panel opens above the status bar with focus in it, listing why each file did not open on its own line. Press Escape: the panel closes, focus is back on the notice, and the notice stays. Press Escape again: the notice goes and focus is in the editor. Close every tab, show the notice again, Tab to it and press Escape: the notice goes and focus is on Open a file. Show it again, open the panel and press Tab: the panel closes. Leave focus on the notice for over 10 seconds: it stays, and goes about 10 seconds after focus moves away. With the lint list open, open the panel and press Escape: only the panel closes.
- [ ] Lint config details (macOS, Windows and Linux): next to `notes.md`, save a `.markdownlint.json` that holds `{ "MD004": }`. The status bar says "Lint config error: .markdownlint.json". Press Tab until it has focus and press Enter: a panel above the status bar shows the error. Escape closes it and focus is back on the status text.
- [ ] While an update installs (macOS, Windows and Linux): when an update is ready, choose **Update ready: restart**. While "Installing update…" shows, press Tab and Shift+Tab several times: focus reaches nothing under the overlay, and a screen reader reads nothing under it. If the install fails, the overlay goes and focus is back where it was before, or in the document.

### Contrast and cues

Check in the light and the dark theme.

- [ ] Control edges (macOS, Windows and Linux): open Find in the editor (Cmd+F, Ctrl+F on Windows and Linux) and in Read, open the spelling language list in the status bar and a lint card's buttons, and in Settings look at the choice buttons, the selects, the font size box, the colour pickers and a word's Remove button in Spelling. Each has a clear grey edge you can see against the page and the window's frame. Show the update, conflict and remote-images banners: Later, Keep my edits, Load images and Always load have the same edge, and Load images and Always load are at least 24 px tall.
- [ ] Links (macOS, Windows and Linux): in Read, a link is underlined before you point at it. Print the document (Cmd+P, Ctrl+P on Windows and Linux) and export it as HTML: links are underlined in both.
- [ ] Current match (macOS, Windows and Linux): in a document with three matches for a word, open Find in the editor and press Enter: the current match has a 2 px outline as well as its brighter fill, and the others have none. Check that the outline does not hide the edges of the letters. Do the same in Read: the current match has a 2 px underline where the webview paints with the CSS Highlight API, or a 2 px outline where it has none. Write down, for each platform, which one Read showed: Highlight underline or `<mark>` outline. The check fails if the current match differs from the others only by colour.
- [ ] Outline button (macOS, Windows and Linux): press the Outline button in the toolbar: while the outline shows, the button has a thin grey border round its fill. Press it again: the border goes, and the button and its neighbours do not move.

### VoiceOver (macOS)

- [ ] macOS (names): with VoiceOver on, move into the editor: VoiceOver says "notes.md, Markdown source". Move to the preview: it says "notes.md, preview". Choose View > Split Right: the new editor is "notes.md, Markdown source, view 2"; split again and the next is "view 3". Save As `other.md`: every name now says `other.md`, and the cursor stays where it was. In a new untitled document, the editor is "Untitled-1, Markdown source" and the preview "Untitled-1, preview" (or the number its tab shows).
- [ ] macOS (names after a view closes): open `notes.md` in Split and choose View > Split Right twice, so there are three views. The previews are "notes.md, preview", "notes.md, preview, view 2" and "notes.md, preview, view 3". Close the middle view: the last editor is now "notes.md, Markdown source, view 2" and its preview "notes.md, preview, view 2". Close the first view as well: the one left is "notes.md, Markdown source" and "notes.md, preview", with no number. Split Right again: the new view takes the lowest free number, so it is "notes.md, Markdown source" with no number, and the view that was already open becomes "notes.md, Markdown source, view 2" and "notes.md, preview, view 2". Quit and reopen Lintel with two views open, then close the first: the one left has no number.
- [ ] macOS (window title): with `notes.md` the active tab, VoiceOver says the window is "notes.md — Lintel" (VO-F2, describe the window, reads the title), and the Window menu lists that title. Open `other.md` in a second tab and switch to it: the title becomes "other.md — Lintel". Save As `renamed.md`: it becomes "renamed.md — Lintel". Close every tab: it is "Lintel". Open Settings: its title is still "Settings".
- [ ] macOS (notices): with VoiceOver on, run `lintel missing.md notes.bin`. Listen for "Could not open 2 files: missing.md, notes.bin", then each reason as its own sentence; the check fails if the file names or reasons run together or are missing. Move to the notice: listen for its text and "collapsed" (or "pop-up button"). Press VO-Space: listen for the notice text as the dialog's name, then the reasons. Press Escape: listen for the notice text again, now collapsed. Repeat with the lint config status: listen for its error when its panel opens.
- [ ] macOS (Settings heading): with VoiceOver on, open Settings and choose **Editor** in the sidebar: VoiceOver says "Editor, heading level 2". Move to the first control: VoiceOver says it is in the group "Editor".
- [ ] macOS (read when it appears): with VoiceOver on, and focus in the editor, check that each text below is read when it appears, without moving to it, and read once. The check fails if a text is not read, is read twice, or waits for VoiceOver to finish a long sentence when the check says "at once". (1) Run `lintel missing.md` twice: listen for "Could not open 1 file: missing.md" both times. (2) Type in `notes.md` without saving, then change it in another editor and save there: listen at once for "notes.md changed on disk while you have unsaved edits." Repeat with `notes.md` in two views (View > Split Right): listen for it once. (3) With Settings > Appearance > Remote images set to **Ask**, open a document holding `![x](https://example.com/x.png)`: listen for "This document has remote images. They were blocked to protect your privacy." (4) Open a Markdown file over 2 MB, say `big.md`: listen for "big.md is a large file: preview is off. Switch to Split or Read to render it." Open `notes.md` too, quit with both open and `notes.md` active, and reopen Lintel: listen for nothing about `big.md` until you switch to its tab, then for that sentence. Quit with `big.md` active and reopen: listen for that sentence as the window opens. (5) When an update is ready: listen for "Lintel" and the version, then "is ready to install." Choose Restart now and listen for "Installing update…", also while the overlay is up. (6) In Settings, make a change while Lintel's settings file is read-only: listen at once for why it could not be saved. Make another change: listen for it again. (7) After the update banner's Later, move through the end of the window: listen for no "is ready to install" left behind.
- [ ] macOS (palette problems): with VoiceOver on, open Settings > Appearance and press **Custom…** after the accent swatches so the palette editor shows. With the default colours, move past the colour pickers: listen for no list of problems. In the Light palette, set Accent to a pale grey such as #BBBBBB: listen, without moving, for "Accent on background: 1.9 to 1, needs 3 to 1", then "Accent on chrome" and "Background colour on accent" with their ratios, each as its own item, read once. Under the pickers, the same three lines show as a list. Move to the Accent picker: listen for the same list as its description; the Text picker has none. Press **Restore default colours**: the accent stays, so the list stays. Press the **Blue** accent swatch: the list goes, and VoiceOver reads nothing about it. Quit and reopen Settings: the colours you picked were saved.

### Narrator (Windows)

- [ ] Windows (names): repeat the VoiceOver names check with Narrator. Narrator says the same names for the editor, the preview, a second and third view, after Save As and in an untitled document. Repeat the names after a view closes check: the numbers change the same way.
- [ ] Windows (notices): repeat the VoiceOver notices check with Narrator. Listen for the same things: the notice then each reason as a sentence when it appears, "collapsed" on the notice, and the dialog's name then the reasons when the panel opens.
- [ ] Windows (read when it appears): repeat the VoiceOver read when it appears check with Narrator. Listen for the same texts, each read once as it appears, the conflict and the Settings problem at once.
- [ ] Windows (window title): repeat the VoiceOver window title check with Narrator (Narrator+T reads the window title). The taskbar and Alt+Tab show the same titles, and Settings stays "Settings".
- [ ] Windows (palette problems): repeat the VoiceOver palette problems check with Narrator. Listen for the same three lines when the accent changes, each read once, and for the list as the Accent picker's description.

### Orca (Linux)

- [ ] Linux (names): repeat the VoiceOver names check with Orca. Orca says the same names for the editor, the preview, a second and third view, after Save As and in an untitled document. Repeat the names after a view closes check: the numbers change the same way.
- [ ] Linux (notices): repeat the VoiceOver notices check with Orca. Listen for the same things: the notice then each reason as a sentence when it appears, "collapsed" on the notice, and the dialog's name then the reasons when the panel opens.
- [ ] Linux (read when it appears): repeat the VoiceOver read when it appears check with Orca. Listen for the same texts, each read once as it appears, the conflict and the Settings problem at once.
- [ ] Linux (window title): repeat the VoiceOver window title check with Orca: use Orca's Where Am I to hear the title bar. The title bar and the window switcher show the same titles, and Settings stays "Settings".
- [ ] Linux (palette problems): repeat the VoiceOver palette problems check with Orca. Listen for the same three lines when the accent changes, each read once, and for the list as the Accent picker's description.
