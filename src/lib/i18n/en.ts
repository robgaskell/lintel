import { enRules } from './en.rules';
import type { Catalog } from './types';

/**
 * The English source catalog, which every other language is checked against. Keys are stable
 * ids, never the English text. Each full sentence is one entry with named values such as `{title}`.
 */
export const en = {
  // Accessibility: names and sentences a user hears.
  'a11y.editorName': '{title}, Markdown source',
  'a11y.editorNameOfView': '{title}, Markdown source, view {view}',
  'a11y.previewName': '{title}, preview',
  'a11y.previewNameOfView': '{title}, preview, view {view}',
  'a11y.windowTitle': '{title} — Lintel',
  'a11y.windowTitleNoTab': 'Lintel',
  // The empty window's hidden h1, so a screen reader's heading list has a top.
  'a11y.emptyWindowHeading': 'Lintel',
  // Print and export mount a preview with no document to name.
  'a11y.preview': 'Preview',
  // Read through the announcer when each appears (spec item 5).
  'a11y.updateReady': 'Lintel {version} is ready to install.',
  'a11y.changedOnDisk': '{fileName} changed on disk while you have unsaved edits.',
  'a11y.remoteImagesBlocked': 'This document has remote images. They were blocked to protect your privacy.',
  'a11y.largeFilePreviewOff': 'Large file: preview is off. Switch to Split or Read to render it.',
  // Spoken versions name the doc, since a pane may show beside others.
  'a11y.largeFilePreviewOffIn': '{title} is a large file: preview is off. Switch to Split or Read to render it.',
  'a11y.renderErrorIn': '{title} could not be shown. {error}',
  'a11y.installingUpdate': 'Installing update…',
  // F6 can land on the bar itself when it holds only text (Ruling 2).
  'a11y.statusBar': 'Status bar',
  'a11y.focusNextArea': 'Focus Next Area',
  'a11y.focusPreviousArea': 'Focus Previous Area',
  'a11y.sidebarWidth': '{px} pixels',
  // A diagram's name when its source has no accTitle line.
  'a11y.diagram': 'Diagram',
  // An image box's reason in print and export, which must not name a local path (Ruling 133).
  'a11y.imageNotAvailable': 'Image not available',
  // The names of a wide table's and code block's scroll regions.
  'a11y.table': 'Table',
  'a11y.code': 'Code',
  // Outline rows are links, not headings, so the name carries the level.
  'a11y.outlineRow': '{text}, heading level {level}',
  // A tab's name is its title, then these states, joined by commas (spec item 1).
  'a11y.tabPinned': 'pinned',
  'a11y.tabUnsaved': 'unsaved changes',
  'a11y.treeUnsaved': '{name}, unsaved changes',
  'a11y.tabUpdated': 'updated',
  'a11y.tabDeletedOnDisk': 'deleted on disk',
  'a11y.tabChangedOnDisk': 'changed on disk',
  // dockview's live region says these as a tab opens or closes.
  'a11y.tabOpened': '{title} opened',
  'a11y.tabClosed': '{title} closed',

  // Lint menus and notices (spec item 8).
  'lint.lintMenu': 'Lint',
  'lint.nextLintProblem': 'Next Lint Problem',
  'lint.showFixes': 'Show Fixes at Cursor',
  // Notices from Next Lint Problem when it moves nowhere (Ruling 110).
  'lint.noMoreProblems': 'No more lint problems',
  'lint.lintOff': 'Lint is off',
  'lint.notLinted': 'This document was not linted',
  'lint.lintUnfinished': 'Lint has not finished',
  // Each rule's description: generated from markdownlint by scripts/gen-lint-rules.mjs (spec item 9).
  ...enRules,
  // markdownlint's detail, such as "Expected: dash; Actual: asterisk", stays English (spec item 9).
  'lint.issueWithDetail': '{description} [{detail}]',
  // The lint card.
  'lint.card.label': 'Lint issues at the cursor',
  'lint.card.fromSettings': 'Rule from Lintel settings',
  'lint.card.setBy': 'Rule set by {source}',
  'lint.card.fix': 'Fix',
  'lint.card.turnOff': 'Turn off this rule',
  'lint.card.turnOffFailed': 'Could not turn off {rule}: {error}',
  // A lint config file's state in the status bar. `{problem}` is the JSON parser's own words.
  'lint.config.error': 'Lint config error',
  'lint.config.errorIn': 'Lint config error: {name}',
  'lint.config.notRules': 'Expected a set of rules, such as MD013: false.',
  'lint.config.extendsNotFollowed': '{name}: extends is not followed',
  'lint.config.loop': 'The file refers to itself in a loop.',
  'lint.config.jsonError': '{problem} on line {line}.',

  // Settings > Appearance > Language (spec item 4). Each language is listed by its own name.
  'settings.languageLabel': 'Language',
  'settings.languageAuto': 'Match system',

  // The Settings window (M2.5). Each surface has its own keys (Ruling 41).
  'settings.windowTitle': 'Settings',
  'settings.sectionsLabel': 'Settings sections',
  'settings.section.appearance': 'Appearance',
  'settings.section.editor': 'Editor',
  'settings.section.files': 'Files',
  'settings.section.lint': 'Lint',
  'settings.section.updates': 'Updates',
  // `{error}` is the reason as Rust or the store gave it.
  'settings.loadError': 'Could not load settings: {error}',
  'settings.saveError': 'Could not save: {error}',
  'settings.notLoadedNotSaved': 'Settings could not be loaded, so this change was not saved. Restart Lintel to try again.',

  'settings.theme.heading': 'Theme',
  'settings.theme.light': 'Light',
  'settings.theme.dark': 'Dark',
  'settings.theme.system': 'Match system',
  'settings.accent.heading': 'Accent colour',
  'settings.accent.blue': 'Blue',
  'settings.accent.teal': 'Teal',
  'settings.accent.violet': 'Violet',
  'settings.accent.orange': 'Orange',
  'settings.accent.pink': 'Pink',
  'settings.accent.custom': 'Custom…',
  'settings.readingFont': 'Reading font',
  'settings.editorFont': 'Editor font',
  // The other fonts are listed by their family names, which stay as they are.
  'settings.font.system': 'System',
  'settings.font.systemMono': 'System mono',
  'settings.textSize': 'Text size: {size} px',
  'settings.preview.heading': 'Preview',
  // Sample content in the preview box. `<link>` shows in the link colour, `<code>` as code.
  'settings.preview.title': 'Field notes',
  'settings.preview.sample':
    'Spotted <strong>three herons</strong> by the river this morning. Photos are in the <link>trip album</link>, filed under <code>2026-11</code>.',
  'settings.remoteImages.heading': 'Remote images',
  'settings.remoteImages.ask': 'Ask',
  'settings.remoteImages.load': 'Always load',
  'settings.remoteImages.block': 'Always block',

  'settings.palette.lightHeading': 'Light palette',
  'settings.palette.darkHeading': 'Dark palette',
  'settings.palette.sample': 'Text, a <link>link</link> and <code>code</code>',
  'settings.palette.background': 'Background',
  'settings.palette.text': 'Text',
  'settings.palette.accent': 'Accent',
  'settings.palette.link': 'Link',
  'settings.palette.codeBackground': 'Code background',
  'settings.palette.restore': 'Restore default colours',

  'settings.defaultMode.heading': 'Default mode for new tabs',
  'settings.defaultMode.edit': 'Edit',
  'settings.defaultMode.split': 'Split',
  'settings.defaultMode.read': 'Read',

  'settings.recentLimit': 'Recent files to show',
  // `{file}` and `{menu}` are the File and Open Recent menu names (Ruling 62).
  'settings.recentLimitHint': '0 hides {file} > {menu}.',
  'settings.cli.lead': 'Open Markdown files in Lintel from a terminal',
  'settings.cli.install': 'Install command-line tool',
  'settings.defaultApp.lead': 'Open .md and .markdown files in Lintel by default',
  'settings.defaultApp.make': 'Make Lintel the default',
  'settings.defaultApp.done': 'Lintel is now the default for Markdown files.',
  // Windows does not let an app make itself the default, so Lintel opens Default apps.
  'settings.defaultApp.windows': 'In Default apps, choose Lintel for .md and .markdown files.',
  // Rust gave no answer to either button within 30 s.
  'settings.files.noAnswer': 'Lintel did not answer. Try again.',

  'settings.lint.enabled': 'Lint documents with markdownlint',
  'settings.lint.rulesHeading': 'Rules',
  'settings.lint.folderHint': "Documents in a folder with a .markdownlint file use that file's rules instead.",

  'settings.updates.versionLabel': 'Version',
  'settings.updates.version': 'Lintel {version}',
  'settings.updates.autoCheck': 'Check for updates automatically',
  'settings.updates.autoCheckHint': 'Lintel checks GitHub once a day and downloads an update in the background.',
  'settings.updates.checkNow': 'Check now',
  'settings.updates.restartNow': 'Restart now',
  'settings.updates.noWindow': 'Open a document window, then try again.',
  'settings.updates.checkFailed': 'Could not check for updates: {error}',
  'settings.updates.restartFailed': 'Could not restart Lintel: {error}',
  'settings.updates.ready': 'Lintel {version} is ready to install.',
  'settings.updates.checking': 'Checking for updates…',
  'settings.updates.downloading': 'Downloading Lintel {version}…',
  'settings.updates.installing': 'Installing Lintel {version}…',
  'settings.updates.lastFailed': 'The last check failed.',
  'settings.updates.notChecked': 'Not checked yet.',
  // `{date}` is the date and time in the UI language.
  'settings.updates.upToDate': 'Lintel is up to date. Last checked {date}.',
  // Spelling (spec item 15).
  'spell.menuHeading': 'Spelling: “{word}” is not in the dictionary',
  'spell.noSuggestions': 'No spelling suggestions',
  'spell.addToDictionary': 'Add to Dictionary',
  'spell.ignore': 'Ignore',
  'spell.cardHeading': 'Spelling',
  'spell.cardMessage': '“{word}” is not in the dictionary.',
  'spell.replaceWith': 'Replace with “{suggestion}”',
  'spell.cardLabel': 'Spelling at the cursor',
  'spell.cardLabelWithLint': 'Spelling and lint issues at the cursor',
  'spell.spellingMenu': 'Spelling',
  'spell.nextMisspelling': 'Next Misspelling',
  // Notices from Next Misspelling when it selects no word.
  'spell.noMoreMisspellings': 'No more misspelt words',
  'spell.spellingOff': 'Spelling is off',
  'spell.searchBusy': 'The text kept changing, so the spelling search stopped',
  'spell.searchFailed': 'The spell checker did not answer',
  'spell.searchUnfinished': 'Could not check the rest of the document for spelling',
  // The status bar language picker (spec item 7). Each state is written out whole;
  // `{code}` is the document's own lang value.
  'spell.langNameUS': 'English (US)',
  'spell.langNameUK': 'English (UK)',
  'spell.langUnknownUS': 'English (US), as “{code}” is not understood',
  'spell.langUnknownUK': 'English (UK), as “{code}” is not understood',
  'spell.pickerLabelUS': 'Spelling language: English (US)',
  'spell.pickerLabelUK': 'Spelling language: English (UK)',
  'spell.pickerLabelUnknownUS': 'Spelling language: English (US), as “{code}” is not understood',
  'spell.pickerLabelUnknownUK': 'Spelling language: English (UK), as “{code}” is not understood',
  'spell.pickerListLabel': 'Spelling language',
  'spell.useAppDefault': 'Use the app default',
  'spell.langNotChanged': 'Could not set the language. Add or change the lang: line by hand.',
  // Settings > Spelling (spec items 5, 10 and 11).
  'spell.settingsSection': 'Spelling',
  'spell.checkSpelling': 'Check spelling',
  'spell.checkSpellingHint': 'Marks misspelt words in Edit. This is separate from lint.',
  'spell.languageLabel': 'Language',
  'spell.langAutomatic': 'Automatic',
  'spell.languageHint':
    'Automatic follows your system language. A lang: key in front matter sets the language of one document.',
  'spell.wordsLabel': 'Your words',
  'spell.wordsHint': 'Words you add to the dictionary, for every language.',
  'spell.noWords': 'You have no saved words. Add to Dictionary saves a word here.',
  'spell.remove': 'Remove',
  'spell.removeLabel': 'Remove “{word}” from your words',
  'spell.wordsNotLoaded': 'Could not load your words.',
  'spell.wordNotRemoved': 'Could not remove “{word}” from your words.',

  // The menu bar. The app menu keeps the name Lintel, which macOS shows there anyway.
  'menu.file': 'File',
  'menu.edit': 'Edit',
  'menu.view': 'View',
  'menu.window': 'Window',
  'menu.help': 'Help',
  'menu.settings': 'Settings…',
  'menu.quitLintel': 'Quit Lintel',
  'menu.exit': 'Exit',
  'menu.new': 'New',
  'menu.open': 'Open…',
  'menu.openFolder': 'Open Folder…',
  'menu.openRecent': 'Open Recent',
  'menu.clearRecent': 'Clear Menu',
  'menu.save': 'Save',
  'menu.saveAs': 'Save As…',
  'menu.closeTab': 'Close Tab',
  'menu.closeFolder': 'Close Folder',
  'menu.print': 'Print…',
  'menu.exportPdf': 'Export as PDF…',
  'menu.exportHtml': 'Export as HTML…',
  'menu.exportWord': 'Export as Word…',
  'menu.undo': 'Undo',
  'menu.redo': 'Redo',
  'menu.find': 'Find…',
  'menu.findReplace': 'Find and Replace…',
  'menu.modeEdit': 'Edit',
  'menu.modeSplit': 'Split',
  'menu.modeRead': 'Read',
  'menu.showSidebar': 'Show Sidebar',
  'menu.viewFiles': 'Files',
  'menu.viewOutline': 'Outline',
  'menu.showToolbar': 'Show Toolbar',
  'menu.splitRight': 'Split Right',
  'menu.splitDown': 'Split Down',
  'menu.nextTab': 'Show Next Tab',
  'menu.previousTab': 'Show Previous Tab',
  'menu.pinTab': 'Pin Tab',
  'menu.unpinTab': 'Unpin Tab',
  'menu.closeOtherTabs': 'Close Other Tabs',
  'menu.closeTabsToRight': 'Close Tabs to the Right',
  'menu.closeAllTabs': 'Close All Tabs',
  'menu.openInNewWindow': 'Open in New Window',
  // Native menus show no tooltips, so the label gives the reason (Ruling 196).
  'menu.openInNewWindowTooLarge': 'Open in New Window (too large)',
  'menu.copyPath': 'Copy Path',
  'menu.revealMacos': 'Reveal in Finder',
  'menu.revealWindows': 'Show in Explorer',
  'menu.revealLinux': 'Show in Folder',
  'menu.notices': 'Third-Party Notices',
  'menu.github': 'Lintel on GitHub',
  // Items the OS runs. muda gives them English only, so Lintel names them (Ruling 31).
  // "&" marks the Windows and Linux access key; macOS drops it.
  'menu.aboutLintel': 'About Lintel',
  'menu.about': '&About',
  'menu.services': 'Services',
  'menu.hideLintel': 'Hide Lintel',
  'menu.hideOthers': 'Hide Others',
  'menu.showAll': 'Show All',
  'menu.cut': 'Cu&t',
  'menu.copy': '&Copy',
  'menu.paste': '&Paste',
  'menu.selectAll': 'Select &All',
  'menu.minimize': '&Minimize',
  // macOS calls Maximize "Zoom".
  'menu.zoom': 'Zoom',
  'menu.maximize': 'Ma&ximize',
  'menu.bringAllToFront': 'Bring All to Front',
  // The tab's right-click menu: its own keys, as a translation may differ (Ruling 41).
  'menu.tab.close': 'Close',
  'menu.tab.closeOthers': 'Close Others',
  'menu.tab.closeToLeft': 'Close Tabs to the Left',
  'menu.tab.closeToRight': 'Close Tabs to the Right',
  'menu.tab.closeAll': 'Close All',
  'menu.tab.copyContents': 'Copy Contents',
  'menu.tab.copyPath': 'Copy Path',
  'menu.tab.splitRight': 'Split Right',
  'menu.tab.splitDown': 'Split Down',
  'menu.tab.openInNewWindow': 'Open in New Window',
  'menu.tab.openInNewWindowTooLarge': 'Open in New Window (too large)',
  'menu.tab.pin': 'Pin Tab',
  'menu.tab.unpin': 'Unpin Tab',
  'menu.tab.revealMacos': 'Reveal in Finder',
  'menu.tab.revealWindows': 'Show in Explorer',
  'menu.tab.revealLinux': 'Show in Folder',

  // The editor's right-click menu (Ruling 52). Cut, Copy, Paste and Select All are native items,
  // which muda names in English with Windows access keys unless Lintel names them (Ruling 31).
  'contextMenu.undo': 'Undo',
  'contextMenu.redo': 'Redo',
  'contextMenu.cut': 'Cu&t',
  'contextMenu.copy': '&Copy',
  'contextMenu.paste': '&Paste',
  'contextMenu.selectAll': 'Select &All',
  'contextMenu.bold': 'Bold',
  'contextMenu.italic': 'Italic',
  'contextMenu.link': 'Link',

  // Dialogs. Each button's label is also what the dialog returns when it is chosen.
  'dialog.cancel': 'Cancel',
  'dialog.save': 'Save',
  'dialog.dontSave': "Don't Save",
  'dialog.replace': 'Replace',
  'dialog.quitAnyway': 'Quit Anyway',
  'dialog.installAnyway': 'Install Anyway',
  'dialog.filterMarkdown': 'Markdown',
  'dialog.filterAllFiles': 'All files',
  'dialog.notResponding': 'A Lintel window is not responding. Quit anyway? Unsaved changes in it may be lost.',
  'dialog.notRespondingUpdate':
    'A Lintel window is not responding. Install the update anyway? Unsaved changes in it may be lost.',
  'dialog.handoffStuck': 'Lintel could not finish moving a document between windows, so it did not quit.',
  'dialog.tooLargeToMove': 'This document is too large to move to another window.',
  'dialog.newWindowDidNotStart': 'The new window did not start.',
  'dialog.otherWindowDidNotTake': 'The other window did not take the document.',
  'dialog.tabMenuFailed': 'The tab menu could not open: {error}',
  'dialog.saveChanges': 'Do you want to save the changes you made to "{title}"?',
  'dialog.saveDeleted': '"{title}" was deleted on disk. Do you want to save it?',
  'dialog.replaceNewer': '{title} changed on disk. Replace it with your version?',
  'dialog.openInAnotherTab': '{name} is already open in another tab.',
  'dialog.openInAnotherWindow': '{name} is open in another window. Close it there first, or choose another name.',
  // `{reason}` is a whole sentence, often Rust's own error text.
  'dialog.couldNotOpen': 'Could not open {path}: {reason}',
  // Rust's read_text_file says the same (files.rs).
  'dialog.notUtf8': 'Lintel opens UTF-8 text files only.',
  // Shown only when more than `{max}` files are dropped.
  'dialog.droppedTooMany': {
    one: 'Lintel used the first {max} of the {n} file dropped.',
    other: 'Lintel used the first {max} of the {n} files dropped.',
  },

  // Errors Rust sends, by code (spec item 7). Each English entry is the `UiError::new` text in
  // src-tauri/src, which uiError.test.ts checks. `{reason}` is the OS's or a library's own
  // text, which stays as it comes.
  'errors.uiError.plain': '{text}',
  'errors.files.notRead': 'Could not read {path}: {reason}',
  'errors.files.notUtf8': 'Lintel opens UTF-8 text files only.',
  'errors.files.relativePath': 'Could not open {path}: the folder it was given from could not be read.',
  'errors.files.notOpened': 'Could not open {path}: {reason}',
  'errors.files.notUnicode': 'Could not open {path}: the path is not valid Unicode.',
  'errors.files.imageNotRead': 'Could not read the image: {reason}',
  'errors.files.readTimedOut': 'Timed out reading {path}.',
  'errors.files.readStopped': 'Could not read {path}.',
  'errors.files.networkPath': 'Lintel does not load images from network paths.',
  'errors.files.tooManyLinks': 'Too many links to follow.',
  'errors.files.notAnImage': 'Lintel shows png, jpg, jpeg, gif, webp and svg images only.',
  'errors.files.imageTooBig': '{path} is larger than 10 MB, so it is not shown.',
  'errors.files.notImageFile': 'Not an image file.',
  'errors.files.changedOnDisk': 'The file changed on disk since Lintel last read it.',
  'errors.files.notSaved': 'Could not save {path}: {reason}',
  'errors.files.readOnly': 'This file is read-only.',
  'errors.folders.notFound': 'Could not find the folder {name}.',
  'errors.folders.unreadable': 'Could not read the folder {name}.',
  'errors.folders.notAFolder': '{name} is not a folder.',
  'errors.folders.timedOut': 'The folder {name} took too long to answer.',
  'errors.folders.watchLimit': 'This folder is too large to watch. Lintel updates the list when you return to the window.',
  'errors.folders.watchFailed':
    'Lintel cannot watch this folder for changes ({reason}). It updates the list when you return to the window.',
  'errors.lintConfig.timedOut': 'Looking for a lint config took too long.',
  'errors.lintConfig.crashed': 'Looking for a lint config failed unexpectedly.',
  'errors.lintConfig.notRead': 'Could not read the file: {reason}',
  'errors.lintConfig.tooLarge': 'Lintel does not read lint config files over 1 MB.',
  'errors.lintConfig.notUtf8': 'Lintel reads lint config files in UTF-8 only.',
  'errors.notices.notOpened': 'Could not open the third-party notices: {reason}',
  // Settings > Files outcomes. Success is worded by Rust too (Ruling 78): one whole sentence
  // per case, `{path}` the command and `{folder}` its folder as shown (spec item 6).
  'errors.os.cliInstalled': 'Installed the lintel command at {path}.',
  'errors.os.cliInstalledNewTerminal': 'Installed the lintel command at {path}. Open a new terminal (or log in again) to use it.',
  'errors.os.cliInstalledAddToPath': 'Installed the lintel command at {path}. Add {folder} to your PATH.',
  'errors.os.cliInstalledAddToPathNewTerminal':
    'Installed the lintel command at {path}. Add {folder} to your PATH. Open a new terminal (or log in again) to use it.',
  'errors.os.cliInstalledMaybeAddToPath':
    'Installed the lintel command at {path}. If `lintel` is not found, add {folder} to your PATH.',
  'errors.os.cliInstalledMaybeAddToPathNewTerminal':
    'Installed the lintel command at {path}. If `lintel` is not found, add {folder} to your PATH. Open a new terminal (or log in again) to use it.',
  'errors.os.ownProgramNotFound': "Could not find Lintel's own program: {reason}",
  'errors.os.cliNotInstalled': 'Could not install the lintel command: {reason}',
  'errors.os.cliNotReplaced': 'A different `lintel` already exists at {path}, so it was not replaced.',
  'errors.os.noHomeFolder': 'Lintel could not find your home folder.',
  'errors.os.unknownAction': 'Lintel does not know the action {action}.',
  'errors.os.defaultAppsNotOpened': 'Could not open the Default apps settings: {reason}',
  'errors.os.xdgMimeNotRun': 'Could not run xdg-mime: {reason}',
  // `{status}` is how xdg-mime ended, such as "exit status: 1".
  'errors.os.xdgMimeRefused': 'xdg-mime could not make Lintel the default ({status}).',
  'errors.os.appNotFound':
    'macOS does not know where Lintel is installed. Open Lintel from your Applications folder, then try again.',
  // `{status}` is the LaunchServices error number.
  'errors.os.launchServicesFailed': 'macOS could not make Lintel the default (error {status}).',
  'errors.remote.onlyWeb': 'Lintel loads images from http and https addresses only.',
  'errors.remote.localAddress': 'Lintel does not load images from this computer or the local network.',
  'errors.remote.tooManyRedirects': 'The image address redirects too many times.',
  'errors.remote.tooBig': 'The image is larger than 10 MB, so it is not shown.',
  'errors.remote.timedOut': 'Timed out loading the image.',
  // `{status}` is the HTTP status, such as 404 Not Found.
  'errors.remote.serverAnswered': 'The server answered {status}.',
  'errors.remote.notLoaded': 'Could not load the image: {reason}',
  // A window sent a repair Rust could not read; `{key}` is the setting's name.
  'errors.settings.badRepair': 'Bad repair for {key}: {reason}',
  'errors.settings.notSaved': 'Could not save settings: {reason}',
  'errors.updater.checksOff': 'Could not check for updates: update checks are off in development builds.',
  'errors.updater.notReady': 'No update is ready to install.',
  'errors.updater.checkFailed': 'Could not check for updates: {reason}',
  'errors.updater.downloadFailed': 'Could not download the update: {reason}',
  'errors.updater.badSignature': "Could not download the update: the update's signature is not valid ({reason})",
  'errors.updater.installFailed': 'Could not install the update: {reason}',
  // Whole sentences: Rust's text is the part after "Live reload is off:" (Ruling 73).
  'errors.watch.notStarted': 'Live reload is off: the file watcher could not start: {reason}',
  'errors.watch.folderNotWatched': 'Live reload is off: Could not watch {folder}: {reason}',

  // Export and print (Ruling 53). Dialog titles have no ellipsis, unlike the menu items.
  'export.title.html': 'Export as HTML',
  'export.title.pdf': 'Export as PDF',
  'export.title.word': 'Export as Word',
  'export.filterHtml': 'HTML',
  'export.filterWord': 'Word document',
  'export.saveFirstForImages': 'Save the document first to embed its local images.',
  'export.fileOpenInLintel': 'That file is open in Lintel. Choose another name.',
  'export.wordNotMade': 'The Word file could not be made.',
  'export.wordOutsideContent': 'This document would make Word load something from outside the file, so Lintel did not export it.',
  'export.wordNotChecked': 'The Word file could not be checked ({name}).',
  // Each names the PDF option of that OS's print dialog (Ruling 295).
  'export.pdfHint.macos': 'In the print dialog, choose PDF > Save as PDF.',
  'export.pdfHint.windows': 'In the print dialog, choose Microsoft Print to PDF.',
  'export.pdfHint.linux': 'In the print dialog, choose Print to File, then PDF.',

  // Status bar notices. `{names}` lists file names, joined by commas.
  'notice.couldNotOpenFiles': { one: 'Could not open {n} file: {names}', other: 'Could not open {n} files: {names}' },
  'notice.foldersNotOpened': {
    one: 'Lintel opens one folder per window. {n} folder was not opened.',
    other: 'Lintel opens one folder per window. {n} folders were not opened.',
  },
  'notice.missingFromSession': {
    one: '{n} file from last session was not found',
    other: '{n} files from last session were not found',
  },
  // `{name}` is the folder's own name, not its path.
  'notice.folderMissing': 'The folder {name} from last session was not found.',
  'notice.reloaded': '{title} reloaded from disk',
  'notice.liveReloadOff': 'Live reload is off: {reason}',

  // Tab titles Lintel makes up. `{n}` is a string, so it is never grouped (Ruling 34).
  'doc.untitled': 'Untitled-{n}',
  'doc.movedBack': '{title} (moved back)',

  // Key names in shortcuts on Windows and Linux. macOS shows its symbols instead (Ruling 55).
  'keys.ctrl': 'Ctrl',
  'keys.shift': 'Shift',
  // The empty window spells out the macOS key, as it is a sentence, not a tooltip.
  'keys.cmd': 'Cmd',

  // The document window. Each surface has its own keys, even where a menu says the same (Ruling 41).
  // `<name>…</name>` marks text the window shows as a control or in bold (tParts, Ruling 40).
  'window.openOrCreate': '<open>Open a file</open> ({mod}+O) or <create>create one</create> ({mod}+N)',
  'window.recent': 'Recent',
  'toolbar.window': 'Window',
  'toolbar.new': 'New',
  'toolbar.open': 'Open',
  'toolbar.save': 'Save',
  'toolbar.undo': 'Undo',
  'toolbar.redo': 'Redo',
  'toolbar.splitRight': 'Split Right',
  'toolbar.splitDown': 'Split Down',
  'toolbar.sidebar': 'Sidebar',
  // The B, I and H buttons show a glyph, so a translation names them with it as a word, e.g. "Fett, B".
  // No brackets: the tooltip adds "(keys)" after the name (Rulings 42 and 96).
  'toolbar.formatting': 'Formatting',
  'toolbar.bold': 'Bold',
  'toolbar.italic': 'Italic',
  'toolbar.heading': 'Heading',
  'toolbar.link': 'Link',
  'toolbar.bulletedList': 'Bulleted list',
  'toolbar.taskList': 'Task list',
  'toolbar.insertTable': 'Insert table',
  'toolbar.codeBlock': 'Code block',
  'toolbar.viewMode': 'View mode',
  'toolbar.modeEdit': 'Edit',
  'toolbar.modeSplit': 'Split',
  'toolbar.modeRead': 'Read',
  // A tab's badges and marks. Its name says each again, in lower case (a11y.tab*).
  'tab.pinned': 'Pinned',
  'tab.unsaved': 'Unsaved changes',
  'tab.updated': 'Updated',
  'tab.deletedOnDisk': 'Deleted on disk',
  'tab.changedOnDisk': 'Changed on disk',
  'banner.conflict': '<strong>{fileName} changed on disk</strong> while you have unsaved edits.',
  'banner.keepMine': 'Keep my edits',
  'banner.loadDisk': 'Load disk version',
  'banner.later': 'Later',
  'banner.restartNow': 'Restart now',
  'banner.loadImages': 'Load images',
  'banner.alwaysLoad': 'Always load',
  'banner.keepBlocked': 'Keep images blocked',
  // Line and column are strings, so they are never grouped (Ruling 34).
  'status.position': 'Ln {line}, Col {col}',
  'status.words': { one: '{n} word', other: '{n} words' },
  'status.readingTime': { one: '{n} min read', other: '{n} min read' },
  'status.saved': 'Saved',
  'status.unsaved': 'Unsaved',
  'status.untitled': 'Not saved yet',
  'status.lintWarnings': { one: '{n} lint warning', other: '{n} lint warnings' },
  'status.fixAll': 'Fix all',
  'status.fileType': 'Markdown · UTF-8',
  'status.updateReady': 'Update ready: restart',
  'lintList.label': 'Lint warnings',
  'lintList.none': 'No lint warnings',
  'lintList.summary': { one: '{n} warning, {fixable} fixable', other: '{n} warnings, {fixable} fixable' },
  'lintList.fixAll': 'Fix all',
  'lintList.close': 'Close',
  'lintList.line': 'Ln {line}',
  'lintList.fix': 'Fix',
  'lintList.fixLabel': 'Fix {rule} on line {line}',
  // Rows past the first 500.
  'lintList.more': { one: 'and {n} more', other: 'and {n} more' },
  // The sidebar's frame: its mode tabs, the fold buttons and its edge.
  'sidebar.modes': 'Sidebar view',
  'sidebar.files': 'Files',
  'sidebar.outline': 'Outline',
  'sidebar.fold': 'Fold Sidebar',
  'sidebar.unfold': 'Unfold Sidebar',
  'sidebar.resize': 'Resize sidebar',
  'files.noFolder': 'No folder open.',
  'files.openFolder': 'Open Folder…',
  'files.closeFolder': 'Close Folder',
  'files.recentFolders': 'Recent folders',
  // The open folder's tree: its name, the header button and the states in place of rows.
  'files.tree': 'Files in {name}',
  'files.collapseAll': 'Collapse All',
  'files.tryAgain': 'Try Again',
  // The description of a tree row that says a folder could not be listed.
  'files.tryAgainHint': 'Press Enter to try again.',
  'files.moreNotShown': 'More items not shown.',
  'files.noMarkdown': 'No Markdown files in this folder.',
  'files.rootGone': 'This folder is no longer there.',
  'outline.title': 'Outline',
  'outline.noHeadings': 'No headings',
  'outline.noDocument': 'Open a document to see its outline.',
  // Rows past the first 5,000.
  'outline.moreHeadings': { one: '… {n} more heading', other: '… {n} more headings' },
  // The find bar in Read. Both numbers are counts, so both are grouped (Ruling 56).
  'find.label': 'Find in document',
  'find.field': 'Find',
  'find.previous': 'Previous match',
  'find.next': 'Next match',
  'find.closeLabel': 'Close find bar',
  'find.close': 'Close',
  'find.noResults': 'No results',
  'find.matchOf': '{current} of {count}',
  // The preview. An image box names the image and says why it is not shown.
  'preview.frontMatter': 'Front matter',
  // The yaml library's own parse errors stay as it gives them.
  'preview.frontMatterNotMapping': 'Front matter must be a YAML mapping (key: value lines).',
  'preview.image': 'Image',
  'preview.webImagesOnly': 'Lintel loads images from http and https addresses only.',
  'preview.remoteImagesBlocked': 'Remote images are blocked to protect your privacy.',
  'preview.saveForRelativeImages': 'Save the document to show relative images.',
  'preview.imagePathNotSupported': 'This image path is not supported.',
  'preview.imageDropped': 'Dropped to save memory. Reopen the document to load it again.',
  'preview.imageCleared': 'The document no longer needs this image.',

  // CodeMirror's own words, one per phrase it asks for (Ruling 49). Plain strings: CodeMirror
  // puts a number in for `$`, so no {name} or plural forms here.
  'cm.findField': 'Find',
  'cm.replaceField': 'Replace',
  'cm.next': 'next',
  'cm.previous': 'previous',
  'cm.all': 'all',
  'cm.matchCase': 'match case',
  'cm.regexp': 'regexp',
  // CodeMirror says "by word".
  'cm.wholeWord': 'whole word',
  'cm.replace': 'replace',
  'cm.replaceAll': 'replace all',
  'cm.close': 'close',
  // CodeMirror joins these itself: "current match. <the match> on line 12."
  'cm.currentMatch': 'current match',
  'cm.onLine': 'on line',
  'cm.replacedMatchOnLine': 'replaced match on line $',
  'cm.replacedMatches': 'replaced $ matches',
  'cm.goToLine': 'Go to line',
  'cm.go': 'go',
  'cm.controlCharacter': 'Control character',
  'cm.selectionDeleted': 'Selection deleted',

  // Why a formula or diagram is not drawn. KaTeX's and mermaid's own messages stay as they give them.
  'render.math.tooLong': 'This formula is too long to draw: {count} characters. The limit is {limit}.',
  // `{name}` is the TeX command, such as def.
  'render.math.macroDefinition': 'Lintel does not run macro definitions (\\{name}).',
  // `{size}` is as the formula wrote it, such as 20em.
  'render.math.sizeTooLarge': 'This formula uses a size of {size}, and Lintel draws sizes up to {max}em only.',
  'render.math.tooDeep': 'This formula is nested too deeply to draw.',
  // `{error}` is the loader's own error text.
  'render.diagramsNotLoaded': 'Diagrams could not load: {error}',

  // Palette contrast problems (spec item 7), one per checked pair in theme.ts.
  'theme.paletteProblemsLeadIn': 'Some colours are hard to tell apart:',
  // Plain words, no ratios (Ruling 87). Each ends with a full stop, so the list never runs
  // together when a screen reader reads it as one description.
  'theme.pair.textOnBackground': 'Text is hard to read on the page.',
  'theme.pair.textOnChrome': 'Text is hard to read on the toolbar and status bar.',
  'theme.pair.linkOnBackground': 'Links are hard to read on the page.',
  'theme.pair.textOnCodeBackground': 'Code is hard to read on its background.',
  'theme.pair.accentOnBackground': 'The accent colour is too faint on the page.',
  'theme.pair.accentOnChrome': 'The accent colour is too faint on the toolbar and status bar.',
  'theme.pair.backgroundOnAccent': 'Text on accent-coloured buttons is hard to read.',
  'theme.pair.lintUnderlineOnBackground': 'Lint underlines are hard to see on the page.',
  'theme.pair.spellingUnderlineOnBackground': 'Spelling underlines are hard to see on the page.',
} as const satisfies Catalog;
