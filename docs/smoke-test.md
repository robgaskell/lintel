# Smoke test: Windows and Linux

Run once, after the v0.1.0 tag, with builds installed from its draft release (see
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
- [ ] Windows and Linux: `lintel missing.md notes.bin` from a terminal shows no dialog. The window's status bar says "Could not open 2 files: missing.md, notes.bin", and hovering over it shows why.
- [ ] Windows and Linux: `lintel <folder>` opens nothing and shows no message.
- [ ] Windows: open `Notes.md`, then run `lintel notes.md` (the same file in different letter case) from a terminal. Lintel shows one tab for it, not two.

## Command-line tool and default app (M5.2)

- [ ] Windows: Install command-line tool, then `lintel x.md` in a new terminal works. Make default opens the Default apps settings page.
- [ ] Linux: Install command-line tool, then in a new terminal `command -v lintel` prints `~/.local/bin/lintel` (expanded), and `lintel x.md` returns to the prompt at once. Closing that terminal leaves Lintel open.
- [ ] Linux: after Make default, `xdg-mime query default text/markdown` prints `Lintel.desktop`, `ls ~/.local/share/applications/` lists no Lintel entry, and double-clicking a .md file opens it in Lintel.

## Printing (M7.1)

- [ ] Windows, before any File > Print since Lintel started: open a document and press Ctrl+P. As docs/known-issues.md says, Ctrl+P prints a blank page; use File > Print. Note whether it prints a blank page, the document, or something else. Then, with the cursor in the editor, press Ctrl+F and note whether WebView2's own find bar shows as well as Lintel's find panel (v0.2 Ruling 62).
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

## Keyboard and tabs on Windows (Rulings 62 and 182)

- [ ] Windows, with the cursor in the editor: type a word, wait two seconds, type a second word, then press Ctrl+Z once. Only the second word goes, not both. Ctrl+Shift+Z once brings back only that word.
- [ ] Windows, with the cursor in the editor: Ctrl+S saves, Ctrl+W closes the tab, and Ctrl+Q quits (asking first about unsaved edits).
- [ ] Windows (v0.2 Ruling 58), with the cursor in the editor: Ctrl+N, Ctrl+O, Ctrl+Shift+S, Ctrl+, , Ctrl+1/2/3, Ctrl+\\, Ctrl+Tab, Ctrl+Shift+Tab, Ctrl+Alt+F and Ctrl+Shift+Z (after a Ctrl+Z) each work once: one new document, one Open dialog, one Save As dialog, Settings, Edit/Split/Read, one new view on the right, the next and the previous tab, Find and Replace, and one redo.
- [ ] Windows: dropping a `.md` file from Explorer on the window opens it in a tab.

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
- [ ] Windows (v0.2 Ruling 56): open README.md, drag CLAUDE.md in from Explorer, choose Split Right from the tab menu, close CLAUDE.md, drag CLAUDE.md in again, then right-click README.md's tab. The menu works and Lintel does not hang.

## Updating (M8.3)

Run after v0.1.1 is published, on each system above with v0.1.0 installed (see "Testing
the updater" in docs/releasing.md).

- [ ] Windows and Linux: open Lintel 0.1.0. Once the update has downloaded, the status bar shows **Update ready: restart**, or **Settings > Updates > Check now** finds Lintel 0.1.1.
- [ ] Windows and Linux: with an unsaved edit, choose **Update ready: restart**. Lintel asks about the edit first, and **Cancel** keeps Lintel running with the update still ready.
- [ ] Windows: choose **Update ready: restart** and answer the prompt. The installer runs, and Lintel opens again as 0.1.1 (**Settings > Updates** shows **Lintel 0.1.1**) with the same windows and tabs.
- [ ] Linux: choose **Update ready: restart** and answer the prompt. The system asks for your password, as docs/known-issues.md says. After it, Lintel opens again as 0.1.1 with the same windows and tabs.
- [ ] Windows and Linux: on 0.1.1, **Settings > Updates > Check now** says Lintel is up to date.
