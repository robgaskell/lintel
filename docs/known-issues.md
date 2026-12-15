# Known issues

## Windows: after uninstalling, .md files may open with nothing

After Lintel has updated itself, uninstalling it may leave `.md` and `.markdown` files
linked to Lintel's file type, which the uninstaller has removed. If they then open with
nothing, choose their app again in **Windows Settings > Apps > Default apps**.

## Linux: one file can open in two tabs on a case-insensitive drive

On Linux, a drive that ignores letter case, such as a USB stick formatted as FAT or exFAT,
lets one file be opened as `Notes.md` and as `notes.md`. Lintel then opens it in two tabs,
and saving one can overwrite edits made in the other. Open each file with one spelling.

## Files does not highlight a linked Markdown file

When a file in the open folder is a symbolic link to a Markdown file, Files lists it. If you
open it, its tab knows it by the file it links to, so Files does not highlight its row as
the active file and does not show ● when it has unsaved changes.

## Quitting or logging out during an update

While an update installs, Lintel stays open when its last window is closed. It cannot
refuse a quit from the Dock, a log out or a shut down, and on macOS these end the install
part way. Wait for Lintel to relaunch first. If Lintel then does not open, download it
again from the GitHub releases page.

## Windows and Linux: Enter in the "not responding" prompt quits anyway

If a Lintel window stops responding while you quit or install an update, Lintel asks
whether to go on anyway. On Windows, Quit Anyway (or Install Anyway) is the first button,
so Enter presses it. On Linux, Enter may do the same. Escape or closing the prompt cancels.
Lintel cannot make both Enter and Escape cancel in this prompt, so Escape was chosen.

## Saving breaks hard links and drops Finder tags

Lintel saves by writing a new file and moving it over the old one, so a failed save never
leaves half a file. If the file has hard links, they keep the old text: the save separates
them. Symbolic links are fine, because Lintel saves to the file they point to.

For the same reason, on macOS a save drops the file's Finder tags and any other extended
attributes, because the new file does not have them. Add the tags again after saving.

## macOS: File > Open shows Markdown files only

On macOS the Open dialog lists only `.md` and `.markdown` files, because it has no way to
switch to "All files". To open another text file, drop it on the Lintel window.

## macOS: some ways of quitting skip the unsaved changes prompt

Quit from the Dock, logging out, or a script's `quit` command closes Lintel at once, without
asking about unsaved changes, and those changes are lost. Quit from the Lintel menu or with
Cmd+Q to be asked first.

## Windows and Linux: shutting down or logging out skips the unsaved changes prompt

On Windows, shutting down, restarting or signing out closes Lintel at once, without asking
about unsaved changes, and those changes are lost. On Linux, logging out can do the same.
Save your documents, or quit Lintel, first.

## A damaged settings file is replaced with defaults

If Lintel's `settings.json` cannot be read, Lintel starts with the default settings and
keeps no copy of the damaged file. Settings are also written straight into the file, not
through a temporary file, so a crash while saving them can damage it. Documents are never
affected.

If one value in `settings.json` is wrong, for example after a typo while editing the file
by hand, Lintel resets the whole group that value belongs to. For example, a wrong value in
the lint settings also resets your own lint rules.

The same goes for `session.json`, where Lintel keeps the windows and tabs to reopen. If it
cannot be read, Lintel starts without them and replaces the file the next time it quits.

## Linux: installing an update asks for your password

On Linux an update installs a new `.deb` or `.rpm` package, which needs administrator
rights. When you choose **Update ready: restart**, your system asks for your password before
the update installs.

## Linux: "All files" in the Open dialog needs a dot in the name

On Linux the Open dialog's "All files" filter lists only names with a dot in them, such as
`notes.txt`. To open a file such as `README`, drop it on the Lintel window.

## Windows: images and links with a drive letter do not work

Image and link paths that start with a drive letter, such as `C:\pictures\chart.png`, are not
supported. The image shows its alt text and the link does nothing. Use a path relative to
the document instead, such as `pictures/chart.png`.

An image dropped on an untitled document, or from a different drive than the document's,
gets such a path, such as `D:/pictures/chart.png`. Save the document on the image's drive
first, then drop the image again.

## Windows: images on network drives do not show

On Windows, Lintel does not read images from network locations, including mapped drives
such as `Z:`. A document stored on a network drive shows its images as alt text. Copy the
document and its images to a local folder to see them.

## Open in New Window loses undo history and scroll position

When a tab moves to another window, its text, unsaved changes and cursor line move with it,
but its undo history and scroll position do not. Undo in the new window starts from the move.

## Linux and Windows: some folder changes are noticed late

On Linux, if the folder of an open document is deleted and another program puts it back,
Lintel does not notice until you save that document or open a file from the folder. On
Windows, if the folder of an open document is renamed (and probably if it is moved to the
Recycle Bin), the tab shows "Deleted on disk" only after something else changes in that
folder.

The Files tree in the sidebar is affected the same way. If the open folder itself is deleted
and put back, or renamed, the tree may not show it until you open the folder again.

## Network folders that are not UNC paths may not update

A folder on a network mount that is not a UNC path, such as NFS, or SMB under `/Volumes`
on macOS, may send no change events. Its tree in Files does not update by itself. Collapse
and expand a folder to refresh it. For items at the top of the open folder, choose File >
Close Folder and open the folder again. A folder opened by a UNC path (`\\server\share`) is not
watched at all; its tree updates each time you return to its window.

## Linux: a folder with many sub-folders updates only when you return to the window

Linux limits how many folders one user can watch, and Lintel watches every folder inside the
open folder. That includes folders Files does not show, such as `.git` and `node_modules`, so a
small project with a large `node_modules` can use up the limit. Lintel then says the folder is
too large to watch, and updates its tree each time you return to its window. Each window with
the folder open uses its own share of the limit.

## A network folder that stops answering can leave a read stuck

If a network folder's server stops answering while Lintel lists it, Lintel stops waiting
after 5 seconds and says the folder took too long. A folder inside the one being listed
that stops answering is shown without being checked for Markdown files. The stuck read may
stay in the background until the system gives up on the server, and keeps one of Lintel's
threads busy until then. Lintel does not read that folder again while it is stuck. Move to
Trash on a folder there also stops waiting after 5 seconds, and then asks without saying how
many Markdown files the folder holds.

## Rename can replace a file made at the same instant on some drives

Rename in Files never replaces an item that already has the new name. On a drive without a
safe rename, such as a FAT drive or some SMB or NFS network shares, Lintel checks the name
and then renames. If another program makes a file with that name in that same instant, the
rename can replace it. On other drives Lintel never replaces one.

## Move to Trash cannot be undone in Lintel

To get back an item that Files moved to the Trash, open the Trash (the Recycle Bin on
Windows) and restore it there. On some macOS versions the Trash offers no Put Back for an
item Lintel moved there; drag it out of the Trash instead. On Linux, an item on another
drive goes to that drive's own trash folder. Where the drive has none Lintel can use, the
item is copied into your home Trash and then removed from the drive, which can take a while
for a large folder.

Move to Trash closes the item's tabs only in the window you used it in. A tab of a trashed
file in another window stays open, marked "Deleted on disk", with its text kept.

## The Files menu from the keyboard opens at the mouse pointer

Shift+F10, and the Menu key on Windows and Linux, open a row's menu in Files at the mouse
pointer, not next to the row, as the editor's menu does.

On macOS, Shift+F10 does not open the editor's menu: the web view sends no menu event for it,
so right-click or Control-click in the editor instead.

## Windows and Linux: the Files menu's key hints

On Windows the Files menu shows F2 and Delete next to Rename… and Move to Trash, but pressing
them while the menu is open does nothing. Linux shows no keys there. Both keys still work on a
row in the tree.

## Lint is off for very large files

Lintel does not lint documents over 1,000,000 bytes (about 1 MB), so typing stays quick. The
status bar then shows no lint count.

## Lint config files Lintel does not read

Lintel reads the nearest `.markdownlint.json`, `.markdownlint.jsonc`, `.markdownlint.yaml`
or `.markdownlint.yml`. It does not read `.markdownlint-cli2.*` files, `.markdownlintrc`,
or `.markdownlint.cjs` and `.mjs` files, which would run code. It also ignores an `extends`
key, which could point anywhere, and the status bar's lint area says so. Lintel can
therefore report different issues from the markdownlint command line on the same files.

## Lint can misread maths after a block that ends on a line of text

The preview ends a `$$` block at a line that ends with `$$`, such as `b$$`. The linter ends
one only at a line that is `$$` by itself. After such a block, the linter can read later
formulas as Markdown, warn about them, and change their text on Fix All. It can also stop
warning for the rest of the document. Put the closing `$$` on a line of its own.

## A code fence in front matter turns the text after it into code

If the front matter at the top of a file has a line that opens a code fence, such as
` ``` `, the editor treats the text after it as code, up to the next fence line. That text
is not highlighted as Markdown and its spelling is not checked.

## Formulas Lintel refuses to draw

Some formulas could freeze the window, so Lintel shows an error in their place, with the
reason:

- a formula that defines a macro, with `\def`, `\newcommand` or a similar command;
- a formula over 4,000 characters long;
- a formula nested more than 40 levels deep;
- a formula with a size past 10em, such as `\kern-11em` or `\raisebox{11em}{x}`.

## Some heading ids change from 0.2.2

Lintel makes a heading's id from its text, formulas included. For a heading whose formula
holds `<…>`, an entity such as `&amp;`, link syntax such as `[a](b)`, or underscores that
0.2.2 read as emphasis, such as `$a_b_c$`, the id differs from 0.2.2's. A link to that
heading written for 0.2.2 then goes nowhere. Update the link to the new id.

## Printing

### Windows: printed pages may show "tauri.localhost"

On Windows the print dialog may add a header and footer with the page's address,
`tauri.localhost`. Turn off the dialog's headers and footers option to remove them. This is
wry issue #1300.

### Linux: printing is not checked yet

File > Print and Export as PDF on Linux use WebKitGTK's print dialog, which has not been
tried yet. The release smoke test checks it.

### Windows and Linux: a print the browser starts

Ctrl+P and File > Print use Lintel's own print, which waits for diagrams and images. The
browser can still start a print of its own:

- On Linux, WebKitGTK may start one on Ctrl+P as well.
- On Windows, Lintel turns WebView2's keys off, so Ctrl+P no longer starts one. WebView2's
  own right-click menu now shows only in text fields and on selected text. Whether that
  menu still offers Print is not checked yet.

Lintel then fills the page with the active document at once, as the browser cannot wait. If
the document is in Read or Split, its preview shows the current text, and the app theme is
light, the print copies that preview, with its drawn diagrams and loaded images. A diagram
not drawn there yet prints as its source text, and an image still loading is missing.

Otherwise Lintel renders the document again. A Mermaid diagram already drawn in the light
theme prints drawn; any other diagram prints as its source text, and an image can be
missing. This happens:

- in Edit;
- just after an edit in Split, or a task ticked in Read, until the preview renders again;
- while the preview shows a render error;
- with the dark theme, including System when the computer is set to dark.

On Windows, Print from the preview's right-click menu in 0.2.2 printed its diagrams and
images correctly. Not yet checked on a real Linux machine. The release smoke test is to
check it.

### A wide formula is cut off when a browser prints an exported HTML file

Printing an exported HTML file from a browser cuts off a very wide formula at the right
edge of the page, as it already does for wide code blocks and tables.

## Word export

### Journey diagrams may lose their labels

Export as Word draws each Mermaid diagram as a picture. Most diagram types draw their labels
as plain text for this, but journey diagrams still use web-page labels, and their label text
may be missing from the picture in Word.

### Web images show as their alt text

Export as Word never downloads anything. An image from the web, written in Markdown or as
an HTML `<img>`, appears in the Word file as its alt text, not as a picture.

### A diagram's own flowchart settings are ignored

Export as Word draws diagram labels as plain text, and so ignores a diagram's own
`%%{init: ...}%%` settings for labels and for flowcharts (the `flowchart` key). A flowchart
that changes its own layout or curves this way can look different in Word from the preview.

### Links to emoji-only headings stay plain text

In Export as Word, a link to a heading whose text is only emoji or punctuation, such as
`# 🚀`, stays as plain text, because Word names that heading's bookmark differently.

### A formula inside a bare web address

A formula written straight after a web address that is not a link can come out differently
in Word. After `www.example.com/`, the preview draws `$x$` but Word keeps it as text. After
`http://` or `https://`, it is the other way round. Put a space between the address and the
formula.

### A formula with `\\|` in a table cell

In a table cell, a formula's `\|` is written `\\|`, because `\|` stands for a `|` in a cell.
The preview draws such a formula, but Word splits the cell there and shows the formula as
text. Write `\Vert` instead, which draws the same double bar.

### A link definition right above a `$$` block

A `$$` block on the line straight after a link definition, such as `[a]: https://example.com`,
is a display formula in the preview but an inline formula in Word. If the formula's first
line looks like a table's divider row, such as `|-|`, Word makes a table instead and the
formula is lost. Put a blank line between the definition and the `$$`.

## Exports: some links become plain text

In Export as HTML and Export as Word, a link to a network path (`\\server\share` or
`//server/share`), any `file:` address, or an address that is not `http`, `https` or
`mailto` keeps its text but is no longer a link. On Windows, opening such a link can send
your sign-in details to another computer. Links to other files by relative path stay. An
address with a double quote mark in it, or one that starts with a quote mark, also loses
its link, because Windows ignores the quotes.

### Links with a lone % lose their link

In Export as HTML and Export as Word, a web address with a `%` that is not followed by two
letters or digits of a `%` code, such as `https://example.com/?off=50%`, keeps its text but
is no longer a link. So does an address with `%25`, the code for `%` itself. Lintel cannot
be sure where such an address leads, so it leaves it as text.

## Dragging a group out of a window does nothing

Dragging a whole group out of its window, by the empty part of its tab strip, does nothing.
Drag its tabs out one at a time instead. Each one opens in the window you drop it on, or
in a new window if you drop it outside every Lintel window.

## Linux (Wayland): a tab dragged out always opens in a new window

On Wayland, Lintel cannot tell where on the screen a dragged tab was released. A tab
dragged out of its window opens in a new window, even if you released it over another
Lintel window. Wayland itself decides where that window appears, not Lintel.

## Linux: a tab dropped on another app's window can move into a Lintel window behind it

On Linux, Lintel cannot see other apps' windows, or which workspace a window is on. A tab
released over another app's window that covers a Lintel window moves into the covered
Lintel window, rather than opening in a new one. So does a tab released where a Lintel
window on another workspace would be. To open the tab in a new window, release it over
the bare desktop, or use **Open in New Window** in the tab's menu.

## Where a dragged-out tab opens on several screens is checked by hand only

A tab dragged out of its window should open at the pointer, on the screen you released it
on. With two or more screens, or screens with different scaling, only the release smoke
test checks this, not Lintel's automatic tests. If the new window opens on another screen
or far from the pointer, move it where you want it.

## macOS and Windows: dragging text into the editor does nothing

On macOS and Windows, Lintel takes every drag onto its window as a possible file drop, so
files can be dropped anywhere. Text dragged into the editor is not inserted: neither a
selection dragged to a new place in the same document nor text dragged from another app.
Use cut, copy and paste instead.

## Dragging an image from a web page does not insert it

Dropping an image file from Finder, Explorer or a file manager inserts a reference to it.
Dragging an image from a web page is different: the browser sends the image's web address,
not a file, and Lintel inserts nothing. Save the image to a file first, then drop the file.

## macOS and Linux: an image with a backslash in its name does not show

On macOS and Linux a file name can contain `\`. Dropping such an image writes a correct
reference, and other Markdown apps show the image. Lintel's own preview reads `\` as a
folder separator, so it shows the alt text instead. Rename the file without the backslash.

## macOS and Linux: right-click menus open when you release the button

The tab menu and the editor menu open when you let go of the right button, not when you
press it. So you cannot press, drag to a menu item and release to choose it: click the item
once the menu is open. If the window loses focus before you let go, no menu opens.

## Windows and Linux: a menu click just after its shortcut can be dropped

A shortcut such as Ctrl+S often reaches the menu too, and Lintel runs it once. When a
shortcut does not reach the menu, a click on the same menu item within 1 second is
dropped. So is the shortcut, if you press it within 1 second of the menu click. Wait a
moment, then try again. On Windows, File > New followed at once by Ctrl+N opens one
document, not two; with a short pause it opens two. Other shortcuts are not checked yet.

## Going back from 0.2.0 to 0.1.0 can leave a blank tab

If you go back to 0.1.0 by reinstalling it, a document that was open only in a second view
(you split it, then closed the first view) shows as a blank tab. Close it with Cmd+W or
Ctrl+W. The file is not changed. The updater never goes backwards, so reinstalling is the
only way back.

## Going back to 0.3.0 or earlier resets the outline

If you open Lintel 0.3.0 or earlier after this version, the outline shows at its defaults (visible, unfolded, 210 px); tabs and layout still restore.

## Front matter that ends with `...` is not recognised

Lintel reads front matter only between two `---` lines. A block closed with `...`, as Pandoc
allows, shows as text, and the status bar language picker will not change it. Close the
block with `---` instead.

## What stays in English

Lintel's own menus, labels, dialogs and messages are in English and German. Choose the
language in Settings > Appearance > Language. These stay in English, or follow your
computer's language, whichever language you choose:

- markdownlint's detail on a lint warning, the part in square brackets, such as
  "[Expected: h2; Actual: h3]". The rule's description before it is translated.
- Error messages from the maths and diagram libraries (KaTeX and Mermaid), and from the
  front matter reader, such as "at line 2, column 5".
- An error that comes from a library or from the system, after Lintel's own words. For
  example, the reason a settings file could not be read, why an update check failed, or why
  a file did not open.
- Insert table writes `Column 1` and `Column 2` into your document.
- Windows and Linux: dialogs the system draws, such as Open, Save and Print, follow your
  computer's language.
- macOS: the Open, Save and Print panels, the items in the Services submenu and the other
  items macOS adds to Lintel's menus may stay in English, even on a Mac set to German. Lintel
  does not yet tell macOS that it has a German version.
- Windows and Linux: the shortcut beside a menu item is drawn by the system, so it may say
  Ctrl and Shift while Lintel's tooltips say Strg and Umschalt.
- macOS: in a German prompt, such as Save or Replace, Escape does nothing. It does not press
  Abbrechen (Cancel). Cmd-D may not press Nicht speichern (Don't Save). macOS gives these
  keys to buttons by their English names. Click the button instead. Escape never saves,
  replaces or quits.
- A status bar notice that is showing when you change the language keeps the old language
  until it goes.
- Spelling still uses English (UK) or English (US) dictionaries. There is no German
  dictionary yet.
- Lintel's logs, this documentation, the README, the changelog, the release notes and the
  website.

If your computer is set to Swiss German, Lintel uses its German. That German writes ß,
which Swiss German does not use, and writes numbers as 1.234, not 1'234.

Lintel has no other languages yet, and no right-to-left languages.

## Accessibility

Lintel's accessibility work comes in two parts. These are the gaps the first part leaves.

### A screen reader's read-all stops near the screen in the editor

The editor (CodeMirror) builds only the lines on screen and a few around them. When a
screen reader reads the whole editor from the cursor, it stops at the last line built. To
hear the whole document, read it in Read, where the preview holds all of it, or move down
the editor line by line.

### Linux: Orca reads less in the editor

On Linux, Lintel runs in WebKitGTK, whose support for editable text is weaker than that of
macOS and Windows. Orca may say less in the editor than VoiceOver or Narrator do, as you move
or type. Read shows the same text in the preview.

### Coming in part 2

- Zooming the whole window, so the toolbar, tabs and status bar grow with the text.
- Reflow: using Lintel in a window 320 px wide without scrolling sideways.
- Resizing panes, reordering tabs within a group, and moving tabs between groups from the keyboard.
- Windows High Contrast themes.
- Underlined access keys in the menus on Windows and Linux.

### The sidebar's edge is a narrow drag target

The edge you drag to resize the sidebar is 4 px wide, and there is no way to resize it with
single clicks. From the keyboard, press Tab until the edge has focus, then use the Left and
Right Arrow keys.

### F6 does not stop on the update banner

F6 and Shift+F6 skip the banner that says an update is ready. Press Tab to reach its buttons.

### Linux: holding F6 down may move focus more than once

GTK may repeat a held F6, so focus can move on through several areas. Press F6 once for each
move.

### Each wide table or code block is a landmark

A table or code block wider than its box is a region of its own, called "Table" or "Code",
so you can scroll it from the keyboard. A screen reader's list of landmarks shows one entry
for each, which can make the list long.

### Two files with the same name sound the same to a screen reader

Two open files with the same name in different folders, such as `a/notes.md` and
`b/notes.md`, get the same editor, preview and tab names. A window whose active tab is
one of them has the same title, "notes.md — Lintel", as a window showing the other. Hover a
tab to see its full path.

### The conflict banner's buttons have a faint edge on its tint

In the banner that says a file changed on disk while you have unsaved edits, the edge of
Keep my edits is 2.81 to 1 against the banner's amber tint in the light theme and 2.43 to 1
in the dark theme, below the 3 to 1 Lintel uses elsewhere. The button's text names it, and
the edge is at least 3 to 1 against the page and the window's frame.

### A custom palette can hide the focus ring on a wide code block

The ring on a wide code block that has focus is drawn in the accent colour on the code
background. The custom colours editor checks the accent against the page and the window's
frame, but not against the code background, so it gives no warning when the two are close.
The default palettes pass.

### Focus on a wide diagram or table can drop to the page

If the preview redraws while a wide diagram, table or code block has focus, focus goes to
the page. This happens when the theme changes, for example when macOS turns dark at sunset,
when the file changes on disk, or when you allow remote images. Press Tab to reach the block
again.
