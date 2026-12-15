# Lintel

[![CI](https://github.com/robgaskell/lintel/actions/workflows/ci.yml/badge.svg)](https://github.com/robgaskell/lintel/actions/workflows/ci.yml)
[![Latest release](https://img.shields.io/github/v/release/robgaskell/lintel)](https://github.com/robgaskell/lintel/releases/latest)
[![MIT licence](https://img.shields.io/github/license/robgaskell/lintel)](LICENSE)

Lintel is a desktop app for reading and editing Markdown files, for macOS, Windows and
Linux. Each file opens in a tab, which you can show as the raw Markdown, the rendered page,
or both side by side. It checks your Markdown as you type and can fix what it finds.

![Lintel with the sidebar in Files showing the sample folder Puddingford Fete, beside cake-competition.md in Split view: the Markdown next to the rendered page, which shows a pie chart of votes for lemon, sponge and carrot cake](docs/images/lintel-split.png)

## What it does

- **Edit, Read and Split.** Show a tab as Markdown, as the rendered page, or both. Split
  Right and Split Down show the same document twice, so you can read one part while you
  edit another.
- **Lint as you type.** 53 rules, each with its fixes, and **Fix all**. Set them up in
  Settings or with a `.markdownlint` file.
- **Rich pages.** Mermaid diagrams, code highlighting and front matter.
- **Sidebar.** Open a folder to see its Markdown files as a tree, where you can make and
  rename files and folders or move them to the Trash. Or see the outline of the open
  document.
- **Maths.** Formulas between `$` signs, drawn on the page, in print and in exports.
- **Spelling.** English (UK) or English (US), with suggestions and your own saved words.
- **Task lists.** Tick a task in Read view and the document changes with it.
- **Find** in both Edit and Read.
- **Tabs and windows.** Split groups, several windows, and tabs you can drag between them.
  Lintel reopens them all as you left them, with each window's folder.
- **Print, and export** to HTML or Word.
- **Light and dark themes.**
- **English and German.** Menus, labels and messages in either language.
- **Live reload.** If another app changes an open file, Lintel shows the new version. If
  you have unsaved edits, it keeps them and lets you choose which version to keep.

To see all of it at once, download [examples/village-fete.md](examples/village-fete.md)
and its `images` folder, and open the file in Lintel.

## Install

Download the installer for your system from the
[Releases page](https://github.com/robgaskell/lintel/releases).

Lintel's installers are not signed by Apple or Microsoft, so the first time you open
Lintel your system warns you. The steps below get past that warning once. How releases are
built and signed is in the [code signing policy](CODE_SIGNING_POLICY.md).

### macOS (Apple silicon and Intel)

1. Open the `.dmg` file and drag Lintel to your Applications folder.
2. Open Lintel. macOS says it cannot check Lintel. Close that message.
3. Open **System Settings > Privacy & Security**. Near the bottom, next to the message
   about Lintel, click **Open Anyway**, then confirm.

### Windows 10 and 11 (x64)

1. Run the `.exe` installer.
2. If Windows shows "Windows protected your PC", click **More info**, then **Run anyway**.

The installer adds Lintel to **Open with** for `.md` and `.markdown` files. It does not
change the app those files open with by default.

### Linux (x64 and arm64)

Download the `.deb` (for Ubuntu, Debian and similar) or the `.rpm` (for Fedora and
similar) that matches your computer: `amd64` or `x86_64` for Intel and AMD, `arm64` or
`aarch64` for ARM. Then install it from the folder you downloaded it to:

```sh
sudo apt install ./Lintel_*_amd64.deb       # Intel or AMD
sudo apt install ./Lintel_*_arm64.deb       # ARM
# or
sudo dnf install ./Lintel-*.x86_64.rpm      # Intel or AMD
sudo dnf install ./Lintel-*.aarch64.rpm     # ARM
```

The packages are built on Ubuntu 22.04.

## The `lintel` command

`lintel notes.md` opens `notes.md` in Lintel from a terminal. If Lintel is already
running, the file opens in a new tab. `lintel ~/notes` opens the folder in the sidebar's
Files view.

To add the command on any system, open Lintel's Settings, go to **Files**, and choose
**Install command-line tool**. If the folder it uses is not on your PATH, Lintel says so.
The command returns to the prompt at once, and closing the terminal leaves Lintel open.

On Linux the package also puts the program itself at `/usr/bin/lintel`. Running that from
a terminal keeps Lintel attached to it: closing the terminal closes Lintel without asking
about unsaved changes. Use the installed command instead.

## Uninstall

### macOS

1. Quit Lintel, then drag it from your Applications folder to the Trash.
2. To remove your settings, recent files and saved windows too, delete these. In Finder,
   choose **Go > Go to Folder** and paste each path:
   - `~/Library/Application Support/com.robgaskell.lintel`
   - `~/Library/Caches/com.robgaskell.lintel`
   - `~/Library/WebKit/com.robgaskell.lintel`
   - `~/Library/Preferences/com.robgaskell.lintel.plist`

### Windows

1. On Windows 11, open **Settings > Apps > Installed apps**, choose **...** next to Lintel,
   then **Uninstall**. On Windows 10, open **Settings > Apps > Apps & features**, choose
   Lintel, then **Uninstall**. This also removes Lintel from **Open with**.
2. To remove your settings too, tick **Delete the application data** in the uninstaller.
   If you didn't, delete these folders. Paste each path into File Explorer's address bar:
   - `%APPDATA%\com.robgaskell.lintel`
   - `%LOCALAPPDATA%\com.robgaskell.lintel`

### Linux

```sh
sudo apt remove lintel      # installed from the .deb
sudo dnf remove lintel      # installed from the .rpm
```

To remove your settings too, delete `~/.config/com.robgaskell.lintel`,
`~/.local/share/com.robgaskell.lintel` and `~/.cache/com.robgaskell.lintel`.

### The `lintel` command

If you installed the command, delete it too: `~/.local/bin/lintel` on macOS and Linux, or
`%LOCALAPPDATA%\Microsoft\WindowsApps\lintel.cmd` on Windows.

## Updates

Lintel checks github.com for a new version 10 seconds after it starts and then once a day,
and downloads it in the background. When an update is ready, the status bar shows
**Update ready: restart**. Lintel asks about unsaved changes before it installs.

To stop these checks, open Lintel's Settings, go to **Updates**, and turn off **Check for
updates automatically**. **Check now** still checks when you ask.

## Privacy

Lintel has no telemetry. It reaches the network only for the update check above and for
web images you choose to load. The update check carries nothing about you or your files.
Spelling is checked on your computer; your text is not sent anywhere.
The details are in the [code signing policy](CODE_SIGNING_POLICY.md#privacy).

## Known issues

See [docs/known-issues.md](docs/known-issues.md).

## Support Lintel

Lintel is free. If it helps you, you can leave a tip on [Ko-fi](https://ko-fi.com/robgaskell).
Tips go first towards Apple's yearly fee to sign the Mac app, so it opens without a warning.

## Contributing

Bug reports, ideas and pull requests are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) says
where each one goes. To report a security problem, see [SECURITY.md](SECURITY.md).

## Releasing

Maintainers: see [docs/releasing.md](docs/releasing.md) and the
[code signing policy](CODE_SIGNING_POLICY.md).

## Licence

Lintel is released under the MIT licence. The licences of the software it includes are in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
