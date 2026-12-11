//! The Files sidebar's view of the disk: one level of a folder at a time (spec item 7),
//! and what each of a list of paths is.

use std::collections::{BTreeMap, VecDeque};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex, MutexGuard, PoisonError};
use std::thread;
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, Runtime, Window};

use crate::files::{self, link_walk_refusal, Links, RealLinks, CHECK_BUDGET};
use crate::folder_watch::{FolderChange, FolderSignal, FolderSink, FolderWatches};
use crate::trash::{AppTrash, Trasher};
use crate::ui_error::UiError;
use crate::watch::{Released, Watcher};
use crate::windows::PathRegistry;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum EntryKind {
    File,
    Folder,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderEntry {
    pub name: String,
    /// The listed folder's path joined with `name`.
    pub path: String,
    pub kind: EntryKind,
    /// A symlink to a Markdown file.
    pub link: bool,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderListing {
    pub entries: Vec<FolderEntry>,
    pub truncated: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum PathKind {
    File,
    Folder,
    Missing,
    /// No answer within CHECK_BUDGET.
    Unknown,
}

#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PathMove {
    pub from: String,
    pub to: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PathsMoved {
    pub moves: Vec<PathMove>,
}

pub const PATHS_MOVED: &str = "lintel://paths-moved";

/// Where PathsMoved goes, by window label.
pub trait PathsMovedEmitter {
    fn paths_moved(&self, label: &str, event: &PathsMoved);
}

// Called from rename_entry, never from inside an event listener, where emit_to loses its
// target (AGENTS.md).
impl<R: Runtime> PathsMovedEmitter for AppHandle<R> {
    fn paths_moved(&self, label: &str, event: &PathsMoved) {
        if let Err(err) = self.emit_to(label, PATHS_MOVED, event) {
            eprintln!("Could not tell {label} about a rename: {err}");
        }
    }
}

pub(crate) const ENTRY_BUDGET: u32 = 20_000;
pub(crate) const LIST_CAP: usize = 5_000;
// links.test.ts reads this list, so it stays the same as the front end's isMarkdownPath.
const MARKDOWN_EXTENSIONS: [&str; 2] = ["md", "markdown"];
// The Markdown checks' budget, plus 4 s to read the folder itself (Ruling 32).
const LIST_TIMEOUT: Duration = Duration::from_secs(4).saturating_add(CHECK_BUDGET);

/// What all the Markdown checks of one listing may spend.
pub(crate) struct Budget {
    deadline: Instant,
    entries_left: u32,
}

impl Budget {
    pub(crate) fn new(time: Duration, entries: u32) -> Budget {
        Budget {
            deadline: Instant::now() + time,
            entries_left: entries,
        }
    }

    fn spent(&self) -> bool {
        self.entries_left == 0 || Instant::now() >= self.deadline
    }

    /// Pays for one entry read; false once nothing is left.
    fn take(&mut self) -> bool {
        if self.spent() {
            return false;
        }
        self.entries_left -= 1;
        true
    }
}

/// One level of `path`. A dead network mount can hold a thread past the timeout (known-issues.md).
#[tauri::command]
pub async fn list_folder(path: String) -> Result<FolderListing, UiError> {
    list_off_the_runtime(path, |path| {
        read_within(path, LIST_TIMEOUT, |path| {
            list_with(
                path,
                Budget::new(CHECK_BUDGET, ENTRY_BUDGET),
                LIST_CAP,
                &RealLinks,
            )
        })
    })
    .await
}

/// What each path is, in order.
#[tauri::command]
pub async fn classify_paths(paths: Vec<String>) -> Vec<PathKind> {
    classify_off_the_runtime(paths, |paths| {
        classify_within(paths, CHECK_BUDGET, path_kind)
    })
    .await
}

async fn list_off_the_runtime<F>(path: String, work: F) -> Result<FolderListing, UiError>
where
    F: FnOnce(String) -> Result<FolderListing, UiError> + Send + 'static,
{
    let name = base_name(Path::new(&path));
    tauri::async_runtime::spawn_blocking(move || work(path))
        .await
        .unwrap_or_else(|_| Err(unreadable(&name)))
}

async fn classify_off_the_runtime<F>(paths: Vec<String>, work: F) -> Vec<PathKind>
where
    F: FnOnce(Vec<String>) -> Vec<PathKind> + Send + 'static,
{
    let count = paths.len();
    tauri::async_runtime::spawn_blocking(move || work(paths))
        .await
        .unwrap_or_else(|_| vec![PathKind::Unknown; count])
}

/// Runs `read` on its own thread; past `timeout` it is left to finish on its own.
fn read_within<T, F>(path: String, timeout: Duration, read: F) -> Result<T, UiError>
where
    T: Send + 'static,
    F: FnOnce(&Path) -> Result<T, UiError> + Send + 'static,
{
    let name = base_name(Path::new(&path));
    let reading = Reading::new();
    let Some(reader) = reading.start(Path::new(&path)) else {
        return Err(timed_out(&name));
    };
    let (send, answer) = mpsc::channel();
    thread::spawn(move || {
        let answered = read(Path::new(&path));
        drop(reader);
        let _ = send.send(answered);
    });
    match answer.recv_timeout(timeout) {
        Ok(answered) => answered,
        Err(mpsc::RecvTimeoutError::Timeout) if reading.give_up() => Err(timed_out(&name)),
        // It ended just as time ran out; its answer is on the way.
        Err(mpsc::RecvTimeoutError::Timeout) => {
            answer.recv().unwrap_or_else(|_| Err(unreadable(&name)))
        }
        // The read panicked.
        Err(mpsc::RecvTimeoutError::Disconnected) => Err(unreadable(&name)),
    }
}

fn list_with(
    path: &Path,
    budget: Budget,
    cap: usize,
    links: &impl Links,
) -> Result<FolderListing, UiError> {
    list_checked(path, budget, cap, links, holds_markdown)
}

fn list_checked<C>(
    path: &Path,
    budget: Budget,
    cap: usize,
    links: &impl Links,
    check: C,
) -> Result<FolderListing, UiError>
where
    C: Fn(&Path, &mut Budget) -> Option<bool> + Send + 'static,
{
    let read = fs::read_dir(path).map_err(|e| read_error(path, &e))?;
    let (mut folders, files): (Vec<_>, Vec<_>) = read
        .filter_map(|entry| listed(entry, links))
        .partition(|entry| entry.kind == EntryKind::Folder);
    // A set order, so the same budget leaves the same folders unchecked each time.
    folders.sort_by(|a, b| a.name.cmp(&b.name));
    let answers = check_until_deadline(&folders, budget, check);
    // A folder not answered in time is shown, so a slow disk never hides one.
    let mut entries: Vec<FolderEntry> = folders
        .into_iter()
        .zip(answers)
        .filter_map(|(folder, holds)| (holds != Some(false)).then_some(folder))
        .collect();
    entries.extend(files);
    let truncated = entries.len() > cap;
    entries.truncate(cap);
    Ok(FolderListing { entries, truncated })
}

/// Checks each folder in order on its own thread. A folder not answered by the budget's
/// deadline is None, so a sub-folder on a dead mount cannot hold up its parent.
fn check_until_deadline<C>(
    folders: &[FolderEntry],
    mut budget: Budget,
    check: C,
) -> Vec<Option<bool>>
where
    C: Fn(&Path, &mut Budget) -> Option<bool> + Send + 'static,
{
    let mut answers = vec![None; folders.len()];
    let deadline = budget.deadline;
    let paths: Vec<PathBuf> = folders
        .iter()
        .map(|folder| PathBuf::from(&folder.path))
        .collect();
    let reading = Reading::new();
    let worker = reading.clone();
    let (send, heard) = mpsc::channel();
    thread::spawn(move || {
        for (i, path) in paths.iter().enumerate() {
            let answer = worker
                .start(path)
                .and_then(|_reader| check(path, &mut budget));
            if send.send((i, answer)).is_err() {
                return;
            }
        }
    });
    while let Some(left) = deadline.checked_duration_since(Instant::now()) {
        match heard.recv_timeout(left) {
            Ok((i, answer)) => answers[i] = answer,
            // Out of time, or every folder answered.
            Err(_) => break,
        }
    }
    reading.give_up();
    answers
}

// Paths whose read is still blocked past its deadline, each with the call that left it there.
static STUCK: Mutex<Vec<(PathBuf, u64)>> = Mutex::new(Vec::new());

fn stuck_paths() -> MutexGuard<'static, Vec<(PathBuf, u64)>> {
    STUCK.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The path one call's worker thread is reading. Past the deadline that path is marked stuck,
/// and no later call reads it until the read ends, so a dead mount holds one thread, not one
/// per Try Again. Lock STUCK before `now`.
#[derive(Clone)]
struct Reading {
    call: u64,
    now: Arc<Mutex<Option<PathBuf>>>,
}

/// Ends the read when dropped, even when the read panics.
struct Reader(Reading);

impl Reading {
    fn new() -> Reading {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        Reading {
            call: NEXT.fetch_add(1, Ordering::SeqCst),
            now: Arc::default(),
        }
    }

    fn now(&self) -> MutexGuard<'_, Option<PathBuf>> {
        self.now.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// None while `path` is still stuck in an earlier read.
    fn start(&self, path: &Path) -> Option<Reader> {
        let stuck = stuck_paths();
        if stuck.iter().any(|(p, _)| p == path) {
            return None;
        }
        *self.now() = Some(path.to_path_buf());
        Some(Reader(self.clone()))
    }

    /// True when a read was still going, which is now marked stuck.
    fn give_up(&self) -> bool {
        let mut stuck = stuck_paths();
        let Some(path) = self.now().clone() else {
            return false;
        };
        stuck.push((path, self.call));
        true
    }
}

impl Drop for Reader {
    fn drop(&mut self) {
        let mut stuck = stuck_paths();
        if let Some(path) = self.0.now().take() {
            stuck.retain(|(p, call)| *call != self.0.call || *p != path);
        }
    }
}

/// Breadth-first, so a Markdown file near the top is found fast. Uses the listing's rules.
/// None when it cannot tell: the budget ran out, or a folder could not be read.
pub(crate) fn holds_markdown(dir: &Path, budget: &mut Budget) -> Option<bool> {
    let mut queue = VecDeque::from([dir.to_path_buf()]);
    let mut unread = false;
    while let Some(folder) = queue.pop_front() {
        if budget.spent() {
            return None;
        }
        // It is shown, so expanding it gives the error with Try Again (spec item 7).
        let Ok(read) = fs::read_dir(&folder) else {
            unread = true;
            continue;
        };
        for entry in read {
            if !budget.take() {
                return None;
            }
            match listed(entry, &RealLinks) {
                Some(found) if found.kind == EntryKind::File => return Some(true),
                Some(found) => queue.push_back(PathBuf::from(found.path)),
                None => {}
            }
        }
    }
    (!unread).then_some(false)
}

/// The entry as a listing shows it, or None when it is left out.
fn listed(entry: io::Result<fs::DirEntry>, links: &impl Links) -> Option<FolderEntry> {
    let entry = entry.ok()?;
    // The front end names files by string, so a name that is not UTF-8 cannot be opened.
    let name = entry.file_name().into_string().ok()?;
    if is_skipped_name(&name) {
        return None;
    }
    // file_type reads the entry itself and never follows a link.
    let kind = entry.file_type().ok()?;
    let path = entry.path();
    let found = |kind, link| {
        let path = path.to_string_lossy().into_owned();
        Some(FolderEntry {
            name: name.clone(),
            path,
            kind,
            link,
        })
    };
    if kind.is_dir() {
        return found(EntryKind::Folder, false);
    }
    if !is_markdown_name(&name) {
        return None;
    }
    if kind.is_file() {
        return found(EntryKind::File, false);
    }
    // The whole chain is checked before any stat, so none reaches a share (Rulings 116, 31).
    // A symlinked folder, junction or dangling link is not listed (Ruling 33).
    if kind.is_symlink() && link_walk_refusal(&path, links).is_none() && links.leads_to_file(&path)
    {
        return found(EntryKind::File, true);
    }
    None
}

pub(crate) fn is_markdown_name(name: &str) -> bool {
    name.rsplit_once('.').is_some_and(|(_, ext)| {
        MARKDOWN_EXTENSIONS
            .iter()
            .any(|markdown| ext.eq_ignore_ascii_case(markdown))
    })
}

pub(crate) fn is_skipped_name(name: &str) -> bool {
    name.starts_with('.') || name == "node_modules"
}

/// files::check_within with four answers (Ruling 30). A stuck check is left to finish on its own.
fn classify_within<F>(paths: Vec<String>, budget: Duration, check: F) -> Vec<PathKind>
where
    F: Fn(&Path) -> PathKind + Send + 'static,
{
    let mut kinds = vec![PathKind::Unknown; paths.len()];
    let (send, answers) = mpsc::channel();
    thread::spawn(move || {
        for (i, path) in paths.iter().enumerate() {
            if send.send((i, check(Path::new(path)))).is_err() {
                return;
            }
        }
    });
    let deadline = Instant::now() + budget;
    while let Some(left) = deadline.checked_duration_since(Instant::now()) {
        match answers.recv_timeout(left) {
            Ok((i, kind)) => kinds[i] = kind,
            // Out of time, or every path answered.
            Err(_) => break,
        }
    }
    kinds
}

fn path_kind(path: &Path) -> PathKind {
    match fs::metadata(path) {
        Ok(meta) if meta.is_dir() => PathKind::Folder,
        Ok(_) => PathKind::File,
        Err(e)
            if matches!(
                e.kind(),
                io::ErrorKind::NotFound | io::ErrorKind::NotADirectory
            ) =>
        {
            PathKind::Missing
        }
        // Permission denied and the like: something may be there.
        Err(_) => PathKind::Unknown,
    }
}

fn read_error(path: &Path, e: &io::Error) -> UiError {
    let name = base_name(path);
    match e.kind() {
        io::ErrorKind::NotFound => not_found(&name),
        io::ErrorKind::NotADirectory => not_a_folder(&name),
        _ if fs::metadata(path).is_ok_and(|meta| !meta.is_dir()) => not_a_folder(&name),
        _ => unreadable(&name),
    }
}

fn base_name(path: &Path) -> String {
    match path.file_name() {
        Some(name) => name.to_string_lossy().into_owned(),
        None => path.to_string_lossy().into_owned(),
    }
}

fn not_found(name: &str) -> UiError {
    UiError::new(
        "folders.notFound",
        "Could not find the folder {name}.",
        [("name", name.to_owned())],
    )
}

fn unreadable(name: &str) -> UiError {
    UiError::new(
        "folders.unreadable",
        "Could not read the folder {name}.",
        [("name", name.to_owned())],
    )
}

fn not_a_folder(name: &str) -> UiError {
    UiError::new(
        "folders.notAFolder",
        "{name} is not a folder.",
        [("name", name.to_owned())],
    )
}

fn timed_out(name: &str) -> UiError {
    UiError::new(
        "folders.timedOut",
        "The folder {name} took too long to answer.",
        [("name", name.to_owned())],
    )
}

/// Makes an empty Markdown file in `folder`, adding `.md` to a name with no extension.
/// It never replaces a file (spec item 11). Returns the new path.
#[tauri::command]
pub async fn create_file<R: Runtime>(
    window: Window<R>,
    folder: String,
    name: String,
) -> Result<String, UiError> {
    let root = root_of(&window);
    create_off_the_runtime(name, move |name| {
        check_inside(root.as_deref(), Path::new(&folder), files::canonical, true)?;
        create_file_in(Path::new(&folder), name)
    })
    .await
}

/// Makes a folder in `folder`. Returns the new path.
#[tauri::command]
pub async fn create_folder<R: Runtime>(
    window: Window<R>,
    folder: String,
    name: String,
) -> Result<String, UiError> {
    let root = root_of(&window);
    create_off_the_runtime(name, move |name| {
        check_inside(root.as_deref(), Path::new(&folder), files::canonical, true)?;
        create_folder_in(Path::new(&folder), name)
    })
    .await
}

async fn create_off_the_runtime<F>(name: String, work: F) -> Result<String, UiError>
where
    F: FnOnce(&str) -> Result<String, UiError> + Send + 'static,
{
    let shown = name.clone();
    tauri::async_runtime::spawn_blocking(move || work(&name))
        .await
        .unwrap_or_else(|e| Err(create_failed(&shown, &e.to_string())))
}

fn create_file_in(folder: &Path, name: &str) -> Result<String, UiError> {
    if let Some(problem) = name_problem(name, EntryKind::File) {
        return Err(problem);
    }
    let name = with_markdown_extension(name);
    let path = folder.join(&name);
    fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)
        .map_err(|e| create_error(&path, &name, &e))?;
    Ok(path.to_string_lossy().into_owned())
}

fn create_folder_in(folder: &Path, name: &str) -> Result<String, UiError> {
    if let Some(problem) = name_problem(name, EntryKind::Folder) {
        return Err(problem);
    }
    let path = folder.join(name);
    fs::create_dir(&path).map_err(|e| create_error(&path, name, &e))?;
    Ok(path.to_string_lossy().into_owned())
}

// Some systems refuse a name already taken with another error, so the disk is asked as well.
fn create_error(path: &Path, name: &str, e: &io::Error) -> UiError {
    if e.kind() == io::ErrorKind::AlreadyExists || fs::symlink_metadata(path).is_ok() {
        return exists(name);
    }
    create_failed(name, &e.to_string())
}

/// The extension rule (spec item 11): `notes` becomes `notes.md`; any other name is unchanged.
pub(crate) fn with_markdown_extension(name: &str) -> String {
    if extension_start(name).is_some() {
        name.to_owned()
    } else {
        format!("{name}.md")
    }
}

// A leading dot starts a hidden name, not an extension.
fn extension_start(name: &str) -> Option<usize> {
    name.rfind('.').filter(|&dot| dot > 0)
}

const MAX_NAME_BYTES: usize = 255;
// Windows also reserves COM and LPT with a superscript 1 to 3.
const RESERVED_NAMES: [&str; 28] = [
    "con", "prn", "aux", "nul", "com1", "com2", "com3", "com4", "com5", "com6", "com7", "com8",
    "com9", "com¹", "com²", "com³", "lpt1", "lpt2", "lpt3", "lpt4", "lpt5", "lpt6", "lpt7", "lpt8",
    "lpt9", "lpt¹", "lpt²", "lpt³",
];

/// The first rule of spec item 11 that `name` breaks, in the spec's order, on every OS so
/// names stay portable. Whether the name is taken is checked on disk when acting.
pub(crate) fn name_problem(name: &str, kind: EntryKind) -> Option<UiError> {
    if name.chars().all(|c| c == ' ') {
        return Some(UiError::new(
            "names.empty",
            "A name cannot be empty or only spaces.",
            [],
        ));
    }
    if name == "." || name == ".." {
        return Some(UiError::new(
            "names.dots",
            "“.” and “..” cannot be used as names.",
            [],
        ));
    }
    if name.contains(['/', '\\']) {
        return Some(UiError::new(
            "names.separator",
            "A name cannot contain / or \\.",
            [],
        ));
    }
    if name.contains(|c: char| "<>:\"|?*".contains(c) || c <= '\u{1f}') {
        return Some(UiError::new(
            "names.badChar",
            "A name cannot contain < > : \" | ? * or control characters.",
            [],
        ));
    }
    // Windows drops spaces before the first dot when it checks for a device name.
    let stem = name.split('.').next().unwrap_or(name).trim_end_matches(' ');
    if RESERVED_NAMES
        .iter()
        .any(|reserved| stem.eq_ignore_ascii_case(reserved))
    {
        return Some(UiError::new(
            "names.reserved",
            "Windows keeps the name {name} for itself, so it cannot be used.",
            [("name", stem.to_owned())],
        ));
    }
    if name.ends_with([' ', '.']) {
        return Some(UiError::new(
            "names.trailing",
            "A name cannot end in a space or a dot.",
            [],
        ));
    }
    let final_name = match kind {
        EntryKind::File => with_markdown_extension(name),
        EntryKind::Folder => name.to_owned(),
    };
    if kind == EntryKind::File && !is_markdown_name(&final_name) {
        return Some(UiError::new(
            "names.notMarkdown",
            "A Markdown file name ends in .md or .markdown.",
            [],
        ));
    }
    if final_name.len() > MAX_NAME_BYTES {
        return Some(UiError::new("names.tooLong", "The name is too long.", []));
    }
    if name.starts_with('.') || name == "node_modules" {
        return Some(UiError::new(
            "names.hidden",
            "Lintel hides names that start with a dot, and node_modules, so this name cannot be used.",
            [],
        ));
    }
    None
}

fn exists(name: &str) -> UiError {
    UiError::new(
        "names.exists",
        "There is already an item called {name} here.",
        [("name", name.to_owned())],
    )
}

fn create_failed(name: &str, reason: &str) -> UiError {
    UiError::new(
        "files.createFailed",
        "Could not create {name}: {reason}",
        [("name", name.to_owned()), ("reason", reason.to_owned())],
    )
}

/// Renames the file or folder at `path` to `new_name` in the same folder, adding `.md` to a
/// file name with no extension. It refuses a name already taken (spec item 10); see
/// known-issues.md for drives without a safe rename. Open docs, claims and watches follow,
/// and each window concerned hears PATHS_MOVED. Returns the new path.
#[tauri::command]
pub async fn rename_entry<R: Runtime>(
    app: AppHandle<R>,
    window: Window<R>,
    path: String,
    new_name: String,
) -> Result<String, UiError> {
    let root = root_of(&window);
    let shown = base_name(Path::new(&path));
    // Releasing watches waits on the OS watcher thread.
    tauri::async_runtime::spawn_blocking(move || {
        check_inside(root.as_deref(), Path::new(&path), entry_path, false)?;
        let parts = Renaming {
            registry: &app.state::<PathRegistry>(),
            watcher: &app.state::<Watcher>(),
            folders: &app.state::<FolderWatches>(),
        };
        parts.rename(&app, &path, &new_name)
    })
    .await
    .unwrap_or_else(|e| Err(rename_failed(&shown, &e.to_string())))
}

/// What a rename moves along with the entry.
pub(crate) struct Renaming<'a> {
    pub(crate) registry: &'a PathRegistry,
    pub(crate) watcher: &'a Watcher,
    pub(crate) folders: &'a FolderWatches,
}

impl Renaming<'_> {
    pub(crate) fn rename(
        &self,
        emitter: &impl PathsMovedEmitter,
        path: &str,
        new_name: &str,
    ) -> Result<String, UiError> {
        let given = Path::new(path);
        let shown = base_name(given);
        let source = entry_path(given).map_err(|e| rename_failed(&shown, &e.to_string()))?;
        let kind = match fs::metadata(&source) {
            Ok(meta) if meta.is_dir() => EntryKind::Folder,
            _ => EntryKind::File,
        };
        if let Some(problem) = name_problem(new_name, kind) {
            return Err(problem);
        }
        let name = match kind {
            EntryKind::File => with_markdown_extension(new_name),
            EntryKind::Folder => new_name.to_owned(),
        };
        let target = source.with_file_name(&name);
        if target == source {
            return Ok(target.to_string_lossy().into_owned());
        }
        if fs::symlink_metadata(&target).is_ok() && !same_entry(&source, &target) {
            return Err(exists(&name));
        }
        // Else the rename would take over that tab's claim and watch (final review F2).
        if let Some(open) = open_at(self.registry.claimed(), &source, &target) {
            return Err(open_in_tab(&base_name(Path::new(&open))));
        }

        let _one_at_a_time = RENAMES.lock().unwrap_or_else(PoisonError::into_inner);
        let inside = self.folders.labels_under(&source);
        let mut released = ReleasedWatches::release(self.watcher, self.folders, &source);
        if let Err(e) = rename_no_replace(&source, &target) {
            return Err(match e.kind() {
                io::ErrorKind::AlreadyExists => exists(&name),
                _ => rename_failed(&shown, &e.to_string()),
            });
        }
        let entry = PathMove {
            from: source.to_string_lossy().into_owned(),
            to: target.to_string_lossy().into_owned(),
        };
        let claimed = self.registry.move_under(&source, &target);
        released.moves = vec![entry.clone()];
        drop(released);
        drop(_one_at_a_time);

        for (label, event) in paths_moved_by_window(entry, claimed, inside) {
            emitter.paths_moved(&label, &event);
        }
        Ok(target.to_string_lossy().into_owned())
    }
}

/// The watches released for a rename. Dropping it watches again where `moves` took the
/// entry, or in place when the rename failed, also after a panic or an early return.
struct ReleasedWatches<'a> {
    watcher: &'a Watcher,
    folders: &'a FolderWatches,
    files: Released,
    roots: Released,
    moves: Vec<PathMove>,
}

impl<'a> ReleasedWatches<'a> {
    fn release(watcher: &'a Watcher, folders: &'a FolderWatches, path: &Path) -> Self {
        Self {
            watcher,
            folders,
            files: watcher.release_under(path),
            roots: folders.release_under(path),
            moves: Vec::new(),
        }
    }

    /// After a trash, nothing released is watched again. Answers each window whose folder
    /// was trashed, with that folder.
    fn removed(mut self, path: &Path) -> Vec<(String, PathBuf)> {
        let roots = std::mem::take(&mut self.roots).window_roots;
        // While the hold lasts, so no check reports the removal a second time.
        self.watcher.report_removed_under(path);
        self.files = Released::default();
        self.watcher.end_removal_hold();
        roots
    }
}

impl Drop for ReleasedWatches<'_> {
    fn drop(&mut self) {
        let moves = std::mem::take(&mut self.moves);
        self.watcher.restore(std::mem::take(&mut self.files), &moves);
        self.folders.restore(std::mem::take(&mut self.roots), &moves);
    }
}

// Releasing and restoring watches assumes no other rename runs meanwhile.
static RENAMES: Mutex<()> = Mutex::new(());

#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct MarkdownCount {
    pub count: u32,
    /// False when the budget ran out or a folder could not be read.
    pub complete: bool,
}

/// How many Markdown files the folder holds, for the Move to Trash prompt (spec item 14).
/// It stops waiting on a dead mount as list_folder does; the prompt then asks without a count.
#[tauri::command]
pub async fn count_markdown<R: Runtime>(
    window: Window<R>,
    path: String,
) -> Result<MarkdownCount, UiError> {
    let root = root_of(&window);
    let name = base_name(Path::new(&path));
    tauri::async_runtime::spawn_blocking(move || {
        read_within(path, LIST_TIMEOUT, move |path| {
            check_inside(root.as_deref(), path, files::canonical, false)?;
            Ok(count_markdown_in(path, &mut Budget::new(CHECK_BUDGET, ENTRY_BUDGET)))
        })
    })
    .await
    .unwrap_or_else(|_| Err(unreadable(&name)))
}

/// Breadth-first, by the listing's rules, as holds_markdown walks.
fn count_markdown_in(dir: &Path, budget: &mut Budget) -> MarkdownCount {
    let mut queue = VecDeque::from([dir.to_path_buf()]);
    let mut count = 0;
    let mut complete = true;
    while let Some(folder) = queue.pop_front() {
        if budget.spent() {
            return MarkdownCount { count, complete: false };
        }
        let Ok(read) = fs::read_dir(&folder) else {
            complete = false;
            continue;
        };
        for entry in read {
            if !budget.take() {
                return MarkdownCount { count, complete: false };
            }
            match listed(entry, &RealLinks) {
                Some(found) if found.kind == EntryKind::File => count += 1,
                Some(found) => queue.push_back(PathBuf::from(found.path)),
                None => {}
            }
        }
    }
    MarkdownCount { count, complete }
}

/// Moves the file or folder at `path` to the Trash or Recycle Bin (spec item 14).
#[tauri::command]
pub async fn trash_entry<R: Runtime>(
    app: AppHandle<R>,
    window: Window<R>,
    path: String,
) -> Result<(), UiError> {
    let root = root_of(&window);
    let shown = base_name(Path::new(&path));
    // Releasing watches waits on the OS watcher thread.
    tauri::async_runtime::spawn_blocking(move || {
        check_inside(root.as_deref(), Path::new(&path), entry_path, false)?;
        trash_with(
            app.state::<AppTrash>().0.as_ref(),
            &app.state::<Watcher>(),
            &app.state::<FolderWatches>(),
            &app,
            Path::new(&path),
        )
    })
    .await
    .unwrap_or_else(|e| Err(trash_failed(&shown, &e.to_string())))
}

/// Releases the watches inside the entry, as a rename does, then trashes it. On success
/// nothing there is watched again (Ruling 129): each window watching a file inside hears it
/// is removed, and each window whose folder was inside hears its root is gone. On failure
/// every watch comes back.
pub(crate) fn trash_with(
    trasher: &dyn Trasher,
    watcher: &Watcher,
    folders: &FolderWatches,
    sink: &dyn FolderSink,
    path: &Path,
) -> Result<(), UiError> {
    let shown = base_name(path);
    let entry = entry_path(path).map_err(|e| trash_failed(&shown, &e.to_string()))?;
    // A trash and a rename never overlap (Ruling 128).
    let one_at_a_time = RENAMES.lock().unwrap_or_else(PoisonError::into_inner);
    let released = ReleasedWatches::release(watcher, folders, &entry);
    trasher
        .trash(&entry)
        .map_err(|reason| trash_failed(&shown, &reason))?;
    let gone = released.removed(&entry);
    drop(one_at_a_time);

    for (label, root) in gone {
        let change = FolderChange {
            root: root.to_string_lossy().into_owned(),
            paths: Vec::new(),
            rescan: false,
            root_gone: true,
        };
        sink.send(&label, FolderSignal::Changed(change));
    }
    Ok(())
}

fn trash_failed(name: &str, reason: &str) -> UiError {
    UiError::new(
        "trash.failed",
        "Could not move {name} to the Trash or Recycle Bin: {reason}",
        [("name", name.to_owned()), ("reason", reason.to_owned())],
    )
}

/// The canonical path of the entry itself: a symlink is renamed, never its target.
fn entry_path(given: &Path) -> io::Result<PathBuf> {
    let meta = fs::symlink_metadata(given)?;
    if !meta.file_type().is_symlink() {
        return files::canonical(given);
    }
    let parent = given.parent().ok_or(io::ErrorKind::NotFound)?;
    let name = given.file_name().ok_or(io::ErrorKind::NotFound)?;
    Ok(files::canonical(parent)?.join(name))
}

/// Each window that owns a moved path or whose folder lies inside the entry gets the entry's
/// move, then its own claims' moves.
fn paths_moved_by_window(
    entry: PathMove,
    claimed: Vec<(String, PathMove)>,
    inside: Vec<String>,
) -> BTreeMap<String, PathsMoved> {
    let mut events: BTreeMap<String, PathsMoved> = BTreeMap::new();
    let labels = claimed.iter().map(|(label, _)| label.clone()).chain(inside);
    for label in labels {
        events.entry(label).or_insert_with(|| PathsMoved {
            moves: vec![entry.clone()],
        });
    }
    for (label, moved) in claimed {
        if let Some(event) = events.get_mut(&label).filter(|e| !e.moves.contains(&moved)) {
            event.moves.push(moved);
        }
    }
    events
}

/// The first of `claims` at or under `target`, by name as the volume matches names, leaving
/// out claims at or under `source`, which move with it.
fn open_at(mut claims: Vec<String>, source: &Path, target: &Path) -> Option<String> {
    let (parent, name) = (target.parent()?, target.file_name()?.to_string_lossy());
    claims.sort();
    claims.into_iter().find(|claim| {
        let claim = Path::new(claim);
        let first = claim.strip_prefix(parent).ok().and_then(|rest| rest.iter().next());
        !claim.starts_with(source) && first.is_some_and(|first| names_clash(&first.to_string_lossy(), &name))
    })
}

// Linux file systems here tell names apart by case.
fn names_clash(a: &str, b: &str) -> bool {
    if cfg!(target_os = "linux") {
        a == b
    } else {
        same_name(a, b)
    }
}

fn open_in_tab(name: &str) -> UiError {
    UiError::new(
        "files.openInTab",
        "{name} is still open in a tab. Close the tab first, or choose another name.",
        [("name", name.to_owned())],
    )
}

/// A case-only rename's target is the entry itself (Ruling 103): same folder, the names
/// match after NFC and case folding, and on Unix the same inode, so a hard link is not.
fn same_entry(source: &Path, target: &Path) -> bool {
    let names = (source.file_name(), target.file_name());
    let (Some(a), Some(b)) = names else {
        return false;
    };
    if source.parent() != target.parent() || !same_name(&a.to_string_lossy(), &b.to_string_lossy()) {
        return false;
    }
    let (Ok(a), Ok(b)) = (fs::symlink_metadata(source), fs::symlink_metadata(target)) else {
        return false;
    };
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        a.dev() == b.dev() && a.ino() == b.ino()
    }
    #[cfg(not(unix))]
    {
        let _ = (a, b);
        true
    }
}

/// The new path of `path` when it equals or lies under `from`.
pub(crate) fn follow(path: &Path, from: &Path, to: &Path) -> Option<PathBuf> {
    let rest = path.strip_prefix(from).ok()?;
    Some(if rest.as_os_str().is_empty() {
        to.to_path_buf()
    } else {
        to.join(rest)
    })
}

/// `path` after the first of `moves` it equals or lies under.
pub(crate) fn followed(path: &Path, moves: &[PathMove]) -> PathBuf {
    moves
        .iter()
        .find_map(|m| follow(path, Path::new(&m.from), Path::new(&m.to)))
        .unwrap_or_else(|| path.to_path_buf())
}

// APFS and HFS+ match names in any case and Unicode form.
#[cfg(target_os = "macos")]
fn same_name(a: &str, b: &str) -> bool {
    use core_foundation::base::{CFComparisonResult, TCFType};
    use core_foundation::string::{
        kCFCompareCaseInsensitive, kCFCompareNonliteral, CFString, CFStringCompare,
    };
    let (a, b) = (CFString::new(a), CFString::new(b));
    let flags = kCFCompareCaseInsensitive | kCFCompareNonliteral;
    // SAFETY: both CFStrings outlive the call, which does not keep them.
    let order = unsafe { CFStringCompare(a.as_concrete_TypeRef(), b.as_concrete_TypeRef(), flags) };
    order == CFComparisonResult::EqualTo
}

// NTFS and Linux's case-insensitive file systems fold case; NTFS keeps Unicode forms apart.
#[cfg(not(target_os = "macos"))]
fn same_name(a: &str, b: &str) -> bool {
    a.chars()
        .flat_map(char::to_lowercase)
        .eq(b.chars().flat_map(char::to_lowercase))
}

/// Renames `from` to `to`, failing with AlreadyExists rather than replace anything there
/// (Ruling 102). A case-only rename of one entry is allowed.
fn rename_no_replace(from: &Path, to: &Path) -> io::Result<()> {
    // MoveFileExW does a case-only rename itself, so its refusal means another entry, which a
    // case-sensitive folder can hold; same_entry cannot tell the two apart there.
    rename_no_replace_with(from, to, cfg!(windows))
}

fn rename_no_replace_with(from: &Path, to: &Path, refusal_is_final: bool) -> io::Result<()> {
    match os_rename_no_replace(from, to) {
        Ok(()) => Ok(()),
        Err(NoReplace::Unsupported) => rename_after_check(from, to),
        // A case-insensitive volume that refuses a case-only rename of the entry itself;
        // nothing else can be replaced (Ruling 106).
        Err(NoReplace::Failed(e))
            if e.kind() == io::ErrorKind::AlreadyExists
                && !refusal_is_final
                && same_entry(from, to) =>
        {
            fs::rename(from, to)
        }
        Err(NoReplace::Failed(e)) => Err(e),
    }
}

enum NoReplace {
    /// The volume or kernel has no rename that refuses an existing target. Windows always
    /// has one, so there only tests make this.
    #[cfg_attr(all(windows, not(test)), allow(dead_code))]
    Unsupported,
    Failed(io::Error),
}

impl From<io::Error> for NoReplace {
    fn from(e: io::Error) -> Self {
        NoReplace::Failed(e)
    }
}

/// What a test makes the OS's no-replace rename answer instead of calling it.
#[cfg(test)]
#[derive(Clone, Copy)]
enum Forced {
    Unsupported,
    Exists,
}

#[cfg(test)]
thread_local! {
    static FORCED: std::cell::Cell<Option<Forced>> = const { std::cell::Cell::new(None) };
}

#[cfg(test)]
fn forced() -> Option<Result<(), NoReplace>> {
    FORCED.get().map(|forced| {
        Err(match forced {
            Forced::Unsupported => NoReplace::Unsupported,
            Forced::Exists => NoReplace::Failed(io::ErrorKind::AlreadyExists.into()),
        })
    })
}

#[cfg(not(test))]
fn forced() -> Option<Result<(), NoReplace>> {
    None
}

#[cfg(target_os = "macos")]
fn os_rename_no_replace(from: &Path, to: &Path) -> Result<(), NoReplace> {
    use std::ffi::{c_char, c_int, c_uint};
    const RENAME_EXCL: c_uint = 0x4;
    const ENOTSUP: i32 = 45;
    extern "C" {
        fn renamex_np(from: *const c_char, to: *const c_char, flags: c_uint) -> c_int;
    }
    if let Some(answer) = forced() {
        return answer;
    }
    let (c_from, c_to) = (c_path(from)?, c_path(to)?);
    // SAFETY: both are NUL-terminated strings that outlive the call.
    if unsafe { renamex_np(c_from.as_ptr(), c_to.as_ptr(), RENAME_EXCL) } == 0 {
        return Ok(());
    }
    let err = io::Error::last_os_error();
    // Some volumes (FAT, many network shares) lack RENAME_EXCL (Ruling 106).
    if err.raw_os_error() == Some(ENOTSUP) {
        return Err(NoReplace::Unsupported);
    }
    Err(err.into())
}

#[cfg(target_os = "linux")]
fn os_rename_no_replace(from: &Path, to: &Path) -> Result<(), NoReplace> {
    use std::ffi::{c_char, c_int, c_uint};
    const AT_FDCWD: c_int = -100;
    const RENAME_NOREPLACE: c_uint = 1;
    const EINVAL: i32 = 22;
    const ENOSYS: i32 = 38;
    extern "C" {
        fn renameat2(
            old_dir: c_int,
            old_path: *const c_char,
            new_dir: c_int,
            new_path: *const c_char,
            flags: c_uint,
        ) -> c_int;
    }
    if let Some(answer) = forced() {
        return answer;
    }
    let (c_from, c_to) = (c_path(from)?, c_path(to)?);
    // SAFETY: both are NUL-terminated strings that outlive the call.
    let done = unsafe {
        renameat2(AT_FDCWD, c_from.as_ptr(), AT_FDCWD, c_to.as_ptr(), RENAME_NOREPLACE)
    };
    if done == 0 {
        return Ok(());
    }
    let err = io::Error::last_os_error();
    // A file system or kernel without RENAME_NOREPLACE.
    if matches!(err.raw_os_error(), Some(EINVAL | ENOSYS)) {
        return Err(NoReplace::Unsupported);
    }
    Err(err.into())
}

#[cfg(windows)]
fn os_rename_no_replace(from: &Path, to: &Path) -> Result<(), NoReplace> {
    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::{MoveFileExW, MOVE_FILE_FLAGS};
    if let Some(answer) = forced() {
        return answer;
    }
    let wide = |path: &Path| -> Vec<u16> {
        let long = long_path(&path.to_string_lossy());
        long.encode_utf16().chain([0]).collect()
    };
    let (w_from, w_to) = (wide(from), wide(to));
    // No MOVEFILE_REPLACE_EXISTING, so an entry already there is never replaced.
    // SAFETY: both are NUL-terminated UTF-16 strings that outlive the call.
    unsafe { MoveFileExW(PCWSTR(w_from.as_ptr()), PCWSTR(w_to.as_ptr()), MOVE_FILE_FLAGS(0)) }
        .map_err(|e| io::Error::from_raw_os_error(e.code().0 & 0xFFFF).into())
}

#[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
fn os_rename_no_replace(_from: &Path, _to: &Path) -> Result<(), NoReplace> {
    forced().unwrap_or(Err(NoReplace::Unsupported))
}

/// The `\\?\` form of an absolute Windows path, so paths past 260 units work, as
/// fs::rename's do.
#[cfg(any(windows, test))]
fn long_path(path: &str) -> String {
    let path = path.replace('/', "\\");
    if path.starts_with(r"\\?\") {
        path
    } else if let Some(share) = path.strip_prefix(r"\\") {
        format!(r"\\?\UNC\{share}")
    } else if path.as_bytes().get(1..3) == Some(b":\\") {
        format!(r"\\?\{path}")
    } else {
        path
    }
}

// Only where the OS has no rename that refuses: a name taken between check and rename is lost.
fn rename_after_check(from: &Path, to: &Path) -> io::Result<()> {
    if fs::symlink_metadata(to).is_ok() && !same_entry(from, to) {
        return Err(io::ErrorKind::AlreadyExists.into());
    }
    fs::rename(from, to)
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn c_path(path: &Path) -> io::Result<std::ffi::CString> {
    use std::os::unix::ffi::OsStrExt;
    std::ffi::CString::new(path.as_os_str().as_bytes())
        .map_err(|_| io::Error::from(io::ErrorKind::InvalidInput))
}

fn root_of<R: Runtime>(window: &Window<R>) -> Option<String> {
    window.state::<FolderWatches>().root_of(window.label())
}

/// Refuses unless `given`, as `resolve` gives it, lies strictly below `root`, the calling
/// window's open folder, or is that folder where `root_allowed` (final review F4). A missing
/// path is judged by its parent; with no parent to resolve, it is refused (Ruling 157).
fn check_inside(
    root: Option<&str>,
    given: &Path,
    resolve: fn(&Path) -> io::Result<PathBuf>,
    root_allowed: bool,
) -> Result<(), UiError> {
    let path = resolve(given).ok().or_else(|| {
        let name = given.file_name()?;
        Some(files::canonical(given.parent()?).ok()?.join(name))
    });
    let root = root.and_then(|root| files::canonical(Path::new(root)).ok());
    match (root, path) {
        (Some(root), Some(path)) if path.starts_with(&root) && (root_allowed || path != root) => {
            Ok(())
        }
        _ => Err(UiError::new(
            "folders.outsideFolder",
            "Lintel only changes items inside the open folder.",
            [],
        )),
    }
}

fn rename_failed(name: &str, reason: &str) -> UiError {
    UiError::new(
        "files.renameFailed",
        "Could not rename {name}: {reason}",
        [("name", name.to_owned()), ("reason", reason.to_owned())],
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::temp_dir;
    use serde_json::json;
    use std::fs;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, Mutex};
    use std::thread;
    use tauri::async_runtime::block_on;

    fn names(listing: &FolderListing) -> Vec<&str> {
        let mut names: Vec<&str> = listing.entries.iter().map(|e| e.name.as_str()).collect();
        names.sort_unstable();
        names
    }

    fn entry<'a>(listing: &'a FolderListing, name: &str) -> &'a FolderEntry {
        listing.entries.iter().find(|e| e.name == name).unwrap()
    }

    fn write(path: PathBuf) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, "# x\n").unwrap();
    }

    fn empty() -> Result<FolderListing, UiError> {
        Ok(FolderListing {
            entries: Vec::new(),
            truncated: false,
        })
    }

    /// Root reads a mode-000 folder anyway, so a test of one proves nothing there.
    #[cfg(unix)]
    fn running_as_root(locked: &Path) -> bool {
        let root = fs::read_dir(locked).is_ok();
        if root {
            eprintln!("skipped: running as root, which reads {}", locked.display());
        }
        root
    }

    fn list(dir: &Path) -> FolderListing {
        list_with(
            dir,
            Budget::new(CHECK_BUDGET, ENTRY_BUDGET),
            LIST_CAP,
            &RealLinks,
        )
        .unwrap()
    }

    #[test]
    fn markdown_names_end_in_md_or_markdown_in_any_ascii_case() {
        for name in ["a.md", "B.MARKDOWN", "c.Md", "d.markDown", "two.dots.md"] {
            assert!(is_markdown_name(name), "{name}");
        }
        for name in [
            "md",
            "a.mdx",
            "a.md.txt",
            "a.markdown~",
            "notes.txt",
            "a_md",
        ] {
            assert!(!is_markdown_name(name), "{name}");
        }
    }

    #[test]
    fn dot_names_and_node_modules_are_skipped() {
        for name in [".git", ".hidden.md", "node_modules"] {
            assert!(is_skipped_name(name), "{name}");
        }
        for name in ["a.md", "node_modules2", "my.node_modules"] {
            assert!(!is_skipped_name(name), "{name}");
        }
    }

    #[test]
    fn lists_markdown_files_and_the_folders_that_hold_one() {
        let dir = temp_dir("folders-list");
        write(dir.join("a.md"));
        write(dir.join("B.MARKDOWN"));
        write(dir.join("notes.txt"));
        write(dir.join(".hidden.md"));
        write(dir.join("deep/one/two/three.md"));
        write(dir.join(".git/HEAD.md"));
        write(dir.join("node_modules/pkg/README.md"));
        write(dir.join("empty/notes.txt"));
        fs::create_dir_all(dir.join("empty/inner")).unwrap();
        write(dir.join("only-skipped/.drafts/a.md"));
        write(dir.join("only-skipped/node_modules/b.md"));

        let listing = list(&dir);

        assert_eq!(names(&listing), ["B.MARKDOWN", "a.md", "deep"]);
        assert!(!listing.truncated);
        let deep = entry(&listing, "deep");
        assert_eq!(deep.kind, EntryKind::Folder);
        assert_eq!(deep.path, dir.join("deep").to_str().unwrap());
        assert!(!deep.link);
        let a = entry(&listing, "a.md");
        assert_eq!((a.kind, a.link), (EntryKind::File, false));
        assert_eq!(a.path, dir.join("a.md").to_str().unwrap());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_spent_budget_shows_folders_it_never_checked_and_hides_ones_found_empty() {
        let dir = temp_dir("folders-budget");
        // Checked in name order: a and b use up the 2 entries, so c is never looked in.
        fs::create_dir_all(dir.join("a-empty")).unwrap();
        write(dir.join("b-spends/1.txt"));
        write(dir.join("b-spends/2.txt"));
        write(dir.join("c-never/notes.txt"));

        let listing = list_with(&dir, Budget::new(CHECK_BUDGET, 2), LIST_CAP, &RealLinks).unwrap();

        assert_eq!(names(&listing), ["c-never"]);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_past_deadline_shows_every_sub_folder_unchecked() {
        let dir = temp_dir("folders-deadline");
        fs::create_dir_all(dir.join("empty")).unwrap();
        write(dir.join("text/notes.txt"));

        let listing = list_with(
            &dir,
            Budget::new(Duration::ZERO, ENTRY_BUDGET),
            LIST_CAP,
            &RealLinks,
        )
        .unwrap();

        assert_eq!(names(&listing), ["empty", "text"]);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn holds_markdown_answers_none_once_the_budget_runs_out() {
        let dir = temp_dir("folders-holds");
        write(dir.join("one/two/a.md"));
        write(dir.join("one/notes.txt"));

        assert_eq!(
            holds_markdown(&dir, &mut Budget::new(CHECK_BUDGET, ENTRY_BUDGET)),
            Some(true)
        );
        assert_eq!(
            holds_markdown(&dir, &mut Budget::new(CHECK_BUDGET, 1)),
            None
        );
        // A folder it cannot read may hold Markdown, so it cannot tell (spec item 7, Errors).
        assert_eq!(
            holds_markdown(&dir.join("one/two/a.md"), &mut Budget::new(CHECK_BUDGET, 9)),
            None
        );
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn the_cap_cuts_the_listing_and_says_so() {
        let dir = temp_dir("folders-cap");
        for i in 0..5 {
            write(dir.join(format!("{i}.md")));
        }

        let listing =
            list_with(&dir, Budget::new(CHECK_BUDGET, ENTRY_BUDGET), 3, &RealLinks).unwrap();

        assert_eq!(listing.entries.len(), 3);
        assert!(listing.truncated);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_missing_path_is_not_found_and_a_file_is_not_a_folder() {
        let dir = temp_dir("folders-errors");
        write(dir.join("a.md"));
        let gone = dir.join("gone");

        let missing = block_on(list_folder(gone.to_str().unwrap().to_owned()));
        let file = block_on(list_folder(dir.join("a.md").to_str().unwrap().to_owned()));

        assert_eq!(missing, Err(not_found("gone")));
        assert_eq!(file, Err(not_a_folder("a.md")));
        fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn a_folder_that_cannot_be_read_is_unreadable() {
        use std::os::unix::fs::PermissionsExt;
        let dir = temp_dir("folders-locked");
        let locked = dir.join("locked");
        write(locked.join("a.md"));
        fs::set_permissions(&locked, fs::Permissions::from_mode(0o000)).unwrap();
        if running_as_root(&locked) {
            return;
        }

        let answer = block_on(list_folder(locked.to_str().unwrap().to_owned()));

        fs::set_permissions(&locked, fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(answer, Err(unreadable("locked")));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_listing_that_blocks_times_out() {
        let started = Instant::now();

        let answer = read_within("/stuck/share".into(), Duration::from_millis(200), |_| {
            thread::sleep(Duration::from_secs(3));
            Ok(FolderListing {
                entries: Vec::new(),
                truncated: false,
            })
        });

        assert_eq!(answer, Err(timed_out("share")));
        assert!(started.elapsed() < Duration::from_secs(1));
    }

    #[cfg(unix)]
    #[test]
    fn symlinked_folders_and_dangling_links_are_not_listed() {
        use std::os::unix::fs::symlink;
        let dir = temp_dir("folders-dirlinks");
        write(dir.join("real/a.md"));
        symlink(dir.join("real"), dir.join("linked")).unwrap();
        symlink(dir.join("real"), dir.join("folder.md")).unwrap();
        symlink(dir.join("nothing.md"), dir.join("gone.md")).unwrap();
        // Its only Markdown is behind a symlinked folder, which the check does not follow.
        fs::create_dir_all(dir.join("via-link")).unwrap();
        symlink(dir.join("real"), dir.join("via-link/inner")).unwrap();

        let listing = list(&dir);

        assert_eq!(names(&listing), ["real"]);
        fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn a_link_to_a_markdown_file_is_listed_as_a_link() {
        use std::os::unix::fs::symlink;
        let dir = temp_dir("folders-filelink");
        write(dir.join("store/a.md"));
        symlink(dir.join("store/a.md"), dir.join("alias.md")).unwrap();
        symlink(dir.join("store/a.md"), dir.join("alias.txt")).unwrap();
        fs::create_dir_all(dir.join("links-only")).unwrap();
        symlink(dir.join("store/a.md"), dir.join("links-only/b.md")).unwrap();

        let listing = list(&dir);

        assert_eq!(names(&listing), ["alias.md", "links-only", "store"]);
        let alias = entry(&listing, "alias.md");
        assert_eq!((alias.kind, alias.link), (EntryKind::File, true));
        assert_eq!(alias.path, dir.join("alias.md").to_str().unwrap());
        fs::remove_dir_all(dir).unwrap();
    }

    /// Real links, recording every path whose target is stat-ed.
    #[cfg(unix)]
    #[derive(Default)]
    struct CountingLinks {
        stated: std::cell::RefCell<Vec<PathBuf>>,
    }

    #[cfg(unix)]
    impl Links for CountingLinks {
        fn link_target(&self, path: &Path) -> Option<PathBuf> {
            RealLinks.link_target(path)
        }

        fn leads_to_file(&self, path: &Path) -> bool {
            self.stated.borrow_mut().push(path.to_path_buf());
            RealLinks.leads_to_file(path)
        }
    }

    // Ruling 116: no stat may reach a share, even at the end of a chain (Ruling 31).
    #[cfg(unix)]
    #[test]
    fn a_link_to_a_share_is_neither_listed_nor_stated() {
        use std::os::unix::fs::symlink;
        let dir = temp_dir("folders-share");
        write(dir.join("a.md"));
        symlink(dir.join("a.md"), dir.join("alias.md")).unwrap();
        symlink("//evil.example/share/a.md", dir.join("net.md")).unwrap();
        symlink("hop.md", dir.join("chain.md")).unwrap();
        symlink(r"\\evil.example\share\b.md", dir.join("hop.md")).unwrap();
        let links = CountingLinks::default();

        let listing = list_with(
            &dir,
            Budget::new(CHECK_BUDGET, ENTRY_BUDGET),
            LIST_CAP,
            &links,
        )
        .unwrap();

        assert_eq!(names(&listing), ["a.md", "alias.md"]);
        assert_eq!(*links.stated.borrow(), [dir.join("alias.md")]);
        fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn a_junction_is_not_listed() {
        let dir = temp_dir("folders-junction");
        write(dir.join("real/a.md"));
        let made = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(dir.join("junction"))
            .arg(dir.join("real"))
            .status()
            .unwrap();
        assert!(made.success());

        let listing = list(&dir);

        assert_eq!(names(&listing), ["real"]);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn classify_tells_files_folders_and_missing_paths_apart() {
        let dir = temp_dir("folders-classify");
        write(dir.join("a.md"));
        let paths = [dir.join("a.md"), dir.clone(), dir.join("gone.md")]
            .map(|p| p.to_str().unwrap().to_owned())
            .to_vec();

        let kinds = block_on(classify_paths(paths));

        assert_eq!(kinds, [PathKind::File, PathKind::Folder, PathKind::Missing]);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_check_that_blocks_is_unknown_within_the_budget() {
        fn blocking(path: &Path) -> PathKind {
            if path == Path::new("/stuck") {
                thread::sleep(CHECK_BUDGET + Duration::from_secs(2));
            }
            PathKind::Folder
        }
        let started = Instant::now();

        let kinds = classify_within(
            vec!["/fine".into(), "/stuck".into()],
            CHECK_BUDGET,
            blocking,
        );

        assert_eq!(kinds, [PathKind::Folder, PathKind::Unknown]);
        assert!(started.elapsed() < CHECK_BUDGET + Duration::from_millis(500));
    }

    // Ruling 35 F1: a dead mount among the sub-folders must not time out the parent.
    #[test]
    fn a_blocked_sub_folder_check_does_not_hold_up_its_parent() {
        let dir = temp_dir("folders-blocked-check");
        fs::create_dir_all(dir.join("a-empty")).unwrap();
        fs::create_dir_all(dir.join("b-stuck")).unwrap();
        fs::create_dir_all(dir.join("c-after")).unwrap();
        let (release, wait) = mpsc::channel::<()>();
        let blocking = move |path: &Path, budget: &mut Budget| {
            if path.ends_with("b-stuck") {
                let _ = wait.recv_timeout(Duration::from_secs(3));
            }
            holds_markdown(path, budget)
        };
        let started = Instant::now();

        let listing = list_checked(
            &dir,
            Budget::new(CHECK_BUDGET, ENTRY_BUDGET),
            LIST_CAP,
            &RealLinks,
            blocking,
        )
        .unwrap();

        assert!(started.elapsed() < CHECK_BUDGET + Duration::from_millis(500));
        assert_eq!(names(&listing), ["b-stuck", "c-after"]);

        // Ruling 35 F4: while that check is stuck, no later listing reads the folder again.
        let checked = Arc::new(Mutex::new(Vec::new()));
        let record = Arc::clone(&checked);
        let recording = move |path: &Path, budget: &mut Budget| {
            record
                .lock()
                .unwrap()
                .push(path.file_name().unwrap().to_owned());
            holds_markdown(path, budget)
        };
        let again = list_checked(
            &dir,
            Budget::new(CHECK_BUDGET, ENTRY_BUDGET),
            LIST_CAP,
            &RealLinks,
            recording,
        )
        .unwrap();

        assert_eq!(names(&again), ["b-stuck"]);
        assert_eq!(*checked.lock().unwrap(), ["a-empty", "c-after"]);
        release.send(()).unwrap();
        fs::remove_dir_all(dir).unwrap();
    }

    // Ruling 35 F4: a dead mount holds one thread, not one per Try Again.
    #[test]
    fn a_listing_still_stuck_answers_at_once_without_a_new_thread() {
        let (release, wait) = mpsc::channel::<()>();
        let first = read_within(
            "/stuck/again".into(),
            Duration::from_millis(100),
            move |_| {
                let _ = wait.recv_timeout(Duration::from_secs(3));
                empty()
            },
        );
        assert_eq!(first, Err(timed_out("again")));
        let called = Arc::new(AtomicBool::new(false));
        let call = Arc::clone(&called);
        let started = Instant::now();

        let second = read_within("/stuck/again".into(), Duration::from_secs(1), move |_| {
            call.store(true, Ordering::SeqCst);
            empty()
        });

        assert_eq!(second, Err(timed_out("again")));
        assert!(started.elapsed() < Duration::from_millis(100));
        assert!(!called.load(Ordering::SeqCst));
        release.send(()).unwrap();
        // Once the stuck read ends, the path is read again.
        let freed = Instant::now();
        while read_within("/stuck/again".into(), Duration::from_secs(1), |_| empty()) != empty() {
            assert!(freed.elapsed() < Duration::from_secs(5), "never freed");
            thread::sleep(Duration::from_millis(10));
        }
    }

    // Ruling 35 F2: an unreadable sub-folder is shown, so expanding it gives its error.
    #[cfg(unix)]
    #[test]
    fn an_unreadable_sub_folder_is_shown() {
        use std::os::unix::fs::PermissionsExt;
        let dir = temp_dir("folders-locked-sub");
        write(dir.join("locked/a.md"));
        write(dir.join("outer/inner/a.md"));
        fs::create_dir_all(dir.join("plain")).unwrap();
        let locked = [dir.join("locked"), dir.join("outer/inner")];
        for folder in &locked {
            fs::set_permissions(folder, fs::Permissions::from_mode(0o000)).unwrap();
        }
        if running_as_root(&locked[0]) {
            return;
        }

        let listing = list(&dir);

        for folder in &locked {
            fs::set_permissions(folder, fs::Permissions::from_mode(0o755)).unwrap();
        }
        assert_eq!(names(&listing), ["locked", "outer"]);
        fs::remove_dir_all(dir).unwrap();
    }

    // known-issues.md tells users Lintel stops waiting after 5 seconds.
    #[test]
    fn list_folder_stops_waiting_after_five_seconds() {
        assert_eq!(LIST_TIMEOUT, Duration::from_secs(5));
    }

    #[test]
    fn list_folder_checks_sub_folders_with_the_real_budget() {
        let dir = temp_dir("folders-command");
        write(dir.join("a.md"));
        fs::create_dir_all(dir.join("empty")).unwrap();

        let listing = block_on(list_folder(dir.to_str().unwrap().to_owned())).unwrap();

        assert_eq!(names(&listing), ["a.md"]);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_path_below_a_file_is_missing() {
        let dir = temp_dir("folders-below-file");
        write(dir.join("a.md"));

        assert_eq!(path_kind(&dir.join("a.md/inner")), PathKind::Missing);
        fs::remove_dir_all(dir).unwrap();
    }

    // A saved folder under a locked parent must not be dropped from recents as gone.
    #[cfg(unix)]
    #[test]
    fn a_path_behind_a_locked_folder_is_unknown() {
        use std::os::unix::fs::PermissionsExt;
        let dir = temp_dir("folders-kind-locked");
        write(dir.join("locked/a.md"));
        fs::set_permissions(dir.join("locked"), fs::Permissions::from_mode(0o000)).unwrap();
        if running_as_root(&dir.join("locked")) {
            return;
        }

        let kind = path_kind(&dir.join("locked/a.md"));

        fs::set_permissions(dir.join("locked"), fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(kind, PathKind::Unknown);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_listing_that_panics_is_unreadable() {
        let answer: Result<FolderListing, _> = read_within("/x/boom".into(), Duration::from_secs(1), |_| panic!("boom"));

        assert_eq!(answer, Err(unreadable("boom")));
    }

    #[test]
    fn a_command_whose_work_panics_answers_unreadable_or_unknown() {
        let listing = block_on(list_off_the_runtime("/x/boom".into(), |_| panic!("boom")));
        let kinds = block_on(classify_off_the_runtime(
            vec!["/a".into(), "/b".into()],
            |_| panic!("boom"),
        ));

        assert_eq!(listing, Err(unreadable("boom")));
        assert_eq!(kinds, [PathKind::Unknown, PathKind::Unknown]);
    }

    #[test]
    fn folders_come_first_and_count_towards_the_cap() {
        let dir = temp_dir("folders-cap-folders");
        for name in ["f1", "f2", "f3"] {
            write(dir.join(name).join("x.md"));
        }
        write(dir.join("z.md"));

        let listing =
            list_with(&dir, Budget::new(CHECK_BUDGET, ENTRY_BUDGET), 2, &RealLinks).unwrap();

        assert_eq!(names(&listing), ["f1", "f2"]);
        assert!(listing.truncated);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn exactly_the_cap_is_not_truncated() {
        let dir = temp_dir("folders-cap-exact");
        for i in 0..3 {
            write(dir.join(format!("{i}.md")));
        }

        let listing =
            list_with(&dir, Budget::new(CHECK_BUDGET, ENTRY_BUDGET), 3, &RealLinks).unwrap();

        assert_eq!(listing.entries.len(), 3);
        assert!(!listing.truncated);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn sub_folders_are_checked_in_name_order() {
        let dir = temp_dir("folders-order");
        for name in ["c", "a", "b"] {
            fs::create_dir_all(dir.join(name)).unwrap();
        }
        let checked = Arc::new(Mutex::new(Vec::new()));
        let record = Arc::clone(&checked);
        let recording = move |path: &Path, budget: &mut Budget| {
            record
                .lock()
                .unwrap()
                .push(path.file_name().unwrap().to_owned());
            holds_markdown(path, budget)
        };

        list_checked(
            &dir,
            Budget::new(CHECK_BUDGET, ENTRY_BUDGET),
            LIST_CAP,
            &RealLinks,
            recording,
        )
        .unwrap();

        assert_eq!(*checked.lock().unwrap(), ["a", "b", "c"]);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn serialises_as_the_front_end_reads_it() {
        let entry = FolderEntry {
            name: "a.md".into(),
            path: "/n/a.md".into(),
            kind: EntryKind::File,
            link: true,
        };
        let listing = FolderListing {
            entries: vec![entry],
            truncated: true,
        };

        assert_eq!(
            serde_json::to_value(&listing).unwrap(),
            json!({"entries": [{"name": "a.md", "path": "/n/a.md", "kind": "file", "link": true}],
                   "truncated": true})
        );
        assert_eq!(
            serde_json::to_value(EntryKind::Folder).unwrap(),
            json!("folder")
        );
        let kinds = [
            PathKind::File,
            PathKind::Folder,
            PathKind::Missing,
            PathKind::Unknown,
        ];
        assert_eq!(
            serde_json::to_value(kinds).unwrap(),
            json!(["file", "folder", "missing", "unknown"])
        );
    }

    // The front end's nameProblem runs the same cases, so the two cannot drift (spec item 11).
    #[test]
    fn every_shared_name_case() {
        let cases: Vec<serde_json::Value> =
            serde_json::from_str(include_str!("../../src/test/name-cases.json")).unwrap();
        assert!(!cases.is_empty(), "name-cases.json holds no cases");
        for case in cases {
            let name = case["name"].as_str().unwrap();
            let kind = match case["kind"].as_str().unwrap() {
                "file" => EntryKind::File,
                "folder" => EntryKind::Folder,
                other => panic!("{name:?} has kind {other:?}"),
            };
            let want = case["problem"]
                .as_str()
                .map(|problem| format!("names.{problem}"));
            let have = name_problem(name, kind).map(|error| error.code.to_owned());
            assert_eq!(have, want, "{name:?} as {kind:?}");
        }
    }

    #[test]
    fn a_file_name_with_no_extension_gets_md() {
        assert_eq!(with_markdown_extension("notes"), "notes.md");
        for name in ["notes.markdown", "Notes.MD", "notes.txt"] {
            assert_eq!(with_markdown_extension(name), name);
        }
    }

    #[test]
    fn create_file_makes_an_empty_markdown_file() {
        let dir = temp_dir("folders-create-file");
        let path = create_file_in(&dir, "notes").unwrap();

        assert_eq!(path, dir.join("notes.md").to_string_lossy());
        assert_eq!(fs::read(&path).unwrap(), b"");
    }

    #[test]
    fn create_file_never_replaces_a_file_made_since_the_front_end_looked() {
        let dir = temp_dir("folders-create-file-race");
        fs::write(dir.join("notes.md"), "kept").unwrap();

        let error = create_file_in(&dir, "notes").unwrap_err();

        assert_eq!(error.code, "names.exists");
        assert_eq!(error.args["name"], "notes.md");
        assert_eq!(fs::read_to_string(dir.join("notes.md")).unwrap(), "kept");
    }

    #[test]
    fn create_file_refuses_a_name_that_is_not_markdown() {
        let dir = temp_dir("folders-create-file-txt");

        let error = create_file_in(&dir, "notes.txt").unwrap_err();

        assert_eq!(error.code, "names.notMarkdown");
        assert!(!dir.join("notes.txt").exists());
        assert!(!dir.join("notes.txt.md").exists());
    }

    #[test]
    fn create_folder_makes_the_folder_and_refuses_one_already_there() {
        let dir = temp_dir("folders-create-folder");

        let path = create_folder_in(&dir, "drafts").unwrap();
        assert_eq!(path, dir.join("drafts").to_string_lossy());
        assert!(dir.join("drafts").is_dir());

        let error = create_folder_in(&dir, "drafts").unwrap_err();
        assert_eq!(error.code, "names.exists");
        assert_eq!(
            create_folder_in(&dir, "a:b").unwrap_err().code,
            "names.badChar"
        );
    }

    #[test]
    fn create_reports_a_missing_folder_as_a_failure_naming_the_item() {
        let dir = temp_dir("folders-create-missing").join("gone");

        let error = create_file_in(&dir, "notes").unwrap_err();

        assert_eq!(error.code, "files.createFailed");
        assert_eq!(error.args["name"], "notes.md");
    }

    /// A mock app whose window "main" has `root` open in Files. No test reaches a real Trash.
    fn app_with_folder(root: &Path) -> (tauri::App<tauri::test::MockRuntime>, tauri::Window<tauri::test::MockRuntime>) {
        let app = tauri::test::mock_builder()
            .manage(PathRegistry::default())
            .build(crate::test_support::mock_context())
            .unwrap();
        app.manage(Watcher::new(|_, _| {}));
        let start: crate::folder_watch::Start =
            Arc::new(|_: &Path, _| Ok(Box::new(()) as Box<dyn crate::folder_watch::OsWatch>));
        app.manage(FolderWatches::new(app.handle().clone(), start));
        app.manage(AppTrash(Box::new(crate::trash::FakeTrash(|_: &Path| {
            Err("no Trash in this test".to_owned())
        }))));
        let window = crate::test_support::window(&app, "main");
        app.state::<FolderWatches>().watch("main", text_of(root));
        (app, window)
    }

    fn text_of(path: &Path) -> String {
        path.to_string_lossy().into_owned()
    }

    #[test]
    fn the_create_commands_answer_off_the_runtime() {
        let dir = files::canonical(&temp_dir("folders-create-commands")).unwrap();
        let (_app, window) = app_with_folder(&dir);
        let folder = text_of(&dir);

        let file = block_on(create_file(window.clone(), folder.clone(), "a".into())).unwrap();
        let made = block_on(create_folder(window, folder, "b".into())).unwrap();

        assert!(Path::new(&file).is_file());
        assert!(Path::new(&made).is_dir());
    }

    // Final review F4: Rust acts only strictly below the calling window's open folder.
    #[test]
    fn the_commands_refuse_a_path_outside_the_window_s_folder_and_the_folder_itself() {
        let dir = files::canonical(&temp_dir("folders-confined")).unwrap();
        let (root, outside) = (dir.join("root"), dir.join("outside"));
        write(root.join("a.md"));
        write(outside.join("b.md"));
        let (app, window) = app_with_folder(&root);
        let none = crate::test_support::window(&app, "w-1");
        let code = |answer: Result<(), UiError>| answer.map_err(|e| e.code);
        let rename = |path: &Path| {
            let answer = block_on(rename_entry(app.handle().clone(), window.clone(), text_of(path), "c".into()));
            code(answer.map(|_| ()))
        };
        let trash = |path: &Path| code(block_on(trash_entry(app.handle().clone(), window.clone(), text_of(path))));
        let count = |path: &Path| code(block_on(count_markdown(window.clone(), text_of(path))).map(|_| ()));
        let create = |window: &tauri::Window<_>, folder: &Path| {
            code(block_on(create_file(window.clone(), text_of(folder), "n".into())).map(|_| ()))
        };
        let refused = Err("folders.outsideFolder");

        assert_eq!(rename(&outside.join("b.md")), refused);
        assert_eq!(rename(&root), refused);
        assert_eq!(trash(&outside.join("b.md")), refused);
        assert_eq!(trash(&root), refused);
        assert_eq!(count(&outside), refused);
        assert_eq!(count(&root), refused);
        assert_eq!(create(&window, &outside), refused);
        assert_eq!(create(&window, &root.join("..").join("outside")), refused);
        assert_eq!(create(&none, &root), refused);
        let folder = block_on(create_folder(window.clone(), text_of(&outside), "x".into()));
        assert_eq!(folder.map(|_| ()).map_err(|e| e.code), refused);

        assert_eq!(fs::read_dir(&outside).unwrap().count(), 1);
        assert_eq!(fs::read_dir(&root).unwrap().count(), 1);
        assert!(root.join("a.md").is_file());
    }

    // Ruling 157: a path that does not resolve is judged by its parent.
    #[test]
    fn a_missing_path_outside_the_folder_is_refused_and_one_inside_fails_on_its_own() {
        let dir = files::canonical(&temp_dir("folders-confined-missing")).unwrap();
        let (root, outside) = (dir.join("root"), dir.join("outside"));
        write(root.join("a.md"));
        write(outside.join("b.md"));
        let (app, window) = app_with_folder(&root);
        let rename = |path: &Path| {
            let answer = block_on(rename_entry(app.handle().clone(), window.clone(), text_of(path), "c".into()));
            answer.map(|_| ()).map_err(|e| e.code)
        };
        let trash = |path: &Path| {
            block_on(trash_entry(app.handle().clone(), window.clone(), text_of(path))).map_err(|e| e.code)
        };
        let create = |folder: &Path| {
            block_on(create_file(window.clone(), text_of(folder), "n".into())).map(|_| ()).map_err(|e| e.code)
        };
        let refused = Err("folders.outsideFolder");

        assert_eq!(rename(&outside.join("gone.md")), refused);
        assert_eq!(trash(&outside.join("gone.md")), refused);
        assert_eq!(trash(&dir.join("nowhere").join("gone.md")), refused);
        assert_eq!(create(&outside.join("new")), refused);
        assert_eq!(rename(&root.join("gone.md")), Err("files.renameFailed"));
        assert_eq!(create(&root.join("new")), Err("files.createFailed"));
    }

    #[test]
    fn the_commands_act_in_the_window_s_folder_and_below_it() {
        let root = files::canonical(&temp_dir("folders-confined-inside")).unwrap();
        write(root.join("a.md"));
        write(root.join("docs").join("b.md"));
        let (app, window) = app_with_folder(&root);

        let made = block_on(create_file(window.clone(), text_of(&root), "n".into()));
        let sub = block_on(create_folder(window.clone(), text_of(&root.join("docs")), "sub".into()));
        let counted = block_on(count_markdown(window.clone(), text_of(&root.join("docs"))));
        let renamed = block_on(rename_entry(app.handle().clone(), window, text_of(&root.join("a.md")), "c".into()));

        assert_eq!(made.unwrap(), text_of(&root.join("n.md")));
        assert!(Path::new(&sub.unwrap()).is_dir());
        assert_eq!(counted.unwrap(), MarkdownCount { count: 1, complete: true });
        assert_eq!(renamed.unwrap(), text_of(&root.join("c.md")));
    }

    // Final review F5: as a listing does, a count stops waiting on a dead mount.
    #[test]
    fn a_count_of_a_folder_still_stuck_in_an_earlier_read_answers_at_once() {
        let root = files::canonical(&temp_dir("folders-count-stuck")).unwrap();
        let stuck = root.join("stuck");
        write(stuck.join("a.md"));
        let (_app, window) = app_with_folder(&root);
        let (release, held) = mpsc::channel::<()>();
        let first = read_within(text_of(&stuck), Duration::from_millis(100), move |_| {
            let _ = held.recv();
            empty()
        });
        assert_eq!(first.map_err(|e| e.code), Err("folders.timedOut"));

        let started = Instant::now();
        let counted = block_on(count_markdown(window, text_of(&stuck)));
        let took = started.elapsed();
        release.send(()).unwrap();

        assert_eq!(counted.map_err(|e| e.code), Err("folders.timedOut"));
        assert!(took < Duration::from_secs(1), "{took:?}");
    }

    #[test]
    fn count_markdown_counts_each_markdown_file_below_by_the_listing_s_rules() {
        let dir = temp_dir("folders-count");
        for i in 0..4 {
            write(dir.join(format!("top-{i}.md")));
            write(dir.join("one").join(format!("n-{i}.markdown")));
            write(dir.join("one").join("two").join(format!("d-{i}.MD")));
        }
        write(dir.join("one").join("notes.txt"));
        write(dir.join(".hidden").join("x.md"));
        write(dir.join("node_modules").join("y.md"));

        let full = count_markdown_in(&dir, &mut Budget::new(CHECK_BUDGET, ENTRY_BUDGET));
        let spent = count_markdown_in(&dir, &mut Budget::new(CHECK_BUDGET, 3));

        assert_eq!(full, MarkdownCount { count: 12, complete: true });
        assert!(!spent.complete && spent.count <= 3, "{spent:?}");
        let (_app, window) = app_with_folder(&files::canonical(dir.parent().unwrap()).unwrap());
        let command = block_on(count_markdown(window, text_of(&files::canonical(&dir).unwrap())));
        assert_eq!(command.unwrap(), MarkdownCount { count: 12, complete: true });
        assert_eq!(serde_json::to_value(&full).unwrap(), json!({ "count": 12, "complete": true }));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn count_markdown_is_incomplete_once_its_time_is_up() {
        let dir = temp_dir("folders-count-time");
        write(dir.join("a.md"));

        let counted = count_markdown_in(&dir, &mut Budget::new(Duration::ZERO, ENTRY_BUDGET));

        assert_eq!(counted, MarkdownCount { count: 0, complete: false });
        fs::remove_dir_all(dir).unwrap();
    }

    // The folder may hold more, so the prompt says "at least".
    #[cfg(unix)]
    #[test]
    fn count_markdown_is_incomplete_when_a_sub_folder_cannot_be_read() {
        use std::os::unix::fs::PermissionsExt;
        let dir = temp_dir("folders-count-locked");
        write(dir.join("a.md"));
        let locked = dir.join("locked");
        write(locked.join("b.md"));
        fs::set_permissions(&locked, fs::Permissions::from_mode(0o000)).unwrap();
        if running_as_root(&locked) {
            fs::set_permissions(&locked, fs::Permissions::from_mode(0o755)).unwrap();
            return;
        }

        let counted = count_markdown_in(&dir, &mut Budget::new(CHECK_BUDGET, ENTRY_BUDGET));

        fs::set_permissions(&locked, fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(counted, MarkdownCount { count: 1, complete: false });
        fs::remove_dir_all(dir).unwrap();
    }

    mod renaming {
        use super::*;
        use crate::folder_watch::{FolderSignal, FolderSink, Handler, OsWatch, Start};
        use crate::watch::Notice;
        use std::sync::mpsc::{Receiver, Sender};
        use tauri::test::mock_builder;

        const WAIT: Duration = Duration::from_secs(5);

        #[derive(Default)]
        struct Heard(Mutex<Vec<(String, PathsMoved)>>);

        impl PathsMovedEmitter for Heard {
            fn paths_moved(&self, label: &str, event: &PathsMoved) {
                self.0.lock().unwrap().push((label.to_owned(), event.clone()));
            }
        }

        struct Signals(Mutex<Sender<(String, FolderSignal)>>);

        impl FolderSink for Signals {
            fn send(&self, label: &str, signal: FolderSignal) {
                let _ = self.0.lock().unwrap().send((label.to_owned(), signal));
            }
        }

        /// A stand-in OS folder watch: a root holding `broken` fails to start.
        fn fake_start() -> Start {
            Arc::new(|root: &Path, _handler: Handler| {
                if root.to_string_lossy().contains("broken") {
                    return Err(notify::Error::generic("the disk said no"));
                }
                Ok(Box::new(()) as Box<dyn OsWatch>)
            })
        }

        struct World {
            /// Canonical, as claim keys are (temp_dir is under a symlink on macOS).
            dir: PathBuf,
            registry: PathRegistry,
            watcher: Watcher,
            notices: Receiver<(String, Notice)>,
            folders: FolderWatches,
            signals: Receiver<(String, FolderSignal)>,
            heard: Heard,
        }

        fn world(name: &str, start: Start) -> World {
            let dir = files::canonical(&temp_dir(name)).unwrap();
            let (send, notices) = mpsc::channel();
            let watcher = Watcher::new(move |label, notice| {
                let _ = send.send((label.to_owned(), notice));
            });
            let (send, signals) = mpsc::channel();
            World {
                dir,
                registry: PathRegistry::default(),
                watcher,
                notices,
                folders: FolderWatches::new(Signals(Mutex::new(send)), start),
                signals,
                heard: Heard::default(),
            }
        }

        impl World {
            fn rename(&self, path: &Path, name: &str) -> Result<String, UiError> {
                let parts = Renaming {
                    registry: &self.registry,
                    watcher: &self.watcher,
                    folders: &self.folders,
                };
                parts.rename(&self.heard, &text(path), name)
            }

            /// Claims and watches `path` for `label`, as an open doc does.
            fn open(&self, label: &str, path: &Path) {
                assert_eq!(self.registry.claim(label, &text(path)), None);
                let hash = files::sha256_hex(&fs::read(path).unwrap());
                self.watcher.watch(label, text(path), &hash).unwrap();
                self.watcher.flush();
            }

            fn heard_labels(&self) -> Vec<String> {
                let mut labels: Vec<String> =
                    self.heard.0.lock().unwrap().iter().map(|(l, _)| l.clone()).collect();
                labels.sort();
                labels
            }

            fn moves_for(&self, label: &str) -> Vec<PathMove> {
                let heard = self.heard.0.lock().unwrap();
                let event = heard.iter().find(|(l, _)| l == label).expect("an event");
                event.1.moves.clone()
            }

            /// Every notice until each label has heard a change at its path.
            fn notices_until_changes(&self, wanted: &[(&str, &Path)]) -> Vec<(String, Notice)> {
                let heard = |seen: &[(String, Notice)], (label, path): &(&str, &Path)| {
                    seen.iter().any(|notice| {
                        matches!(notice, (l, Notice::Changed(e))
                            if l == label && e.path == text(path))
                    })
                };
                let mut seen = Vec::new();
                while !wanted.iter().all(|want| heard(&seen, want)) {
                    let notice = self
                        .notices
                        .recv_timeout(WAIT)
                        .unwrap_or_else(|_| panic!("no change for {wanted:?}; heard {seen:?}"));
                    seen.push(notice);
                }
                seen
            }
        }

        fn wait_until_watching(w: &World, label: &str) {
            let started = Instant::now();
            while !w.folders.is_watching(label) {
                assert!(started.elapsed() < WAIT, "{label}'s folder is watched");
                thread::sleep(Duration::from_millis(10));
            }
        }

        /// Runs `work` with the OS's no-replace rename answering `answer`.
        fn forcing<T>(answer: Forced, work: impl FnOnce() -> T) -> T {
            FORCED.set(Some(answer));
            let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(work));
            FORCED.set(None);
            result.unwrap_or_else(|panic| std::panic::resume_unwind(panic))
        }

        fn text(path: &Path) -> String {
            path.to_string_lossy().into_owned()
        }

        fn the_move(from: &Path, to: &Path) -> PathMove {
            PathMove {
                from: text(from),
                to: text(to),
            }
        }

        fn put(path: &Path, content: &str) {
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, content).unwrap();
        }

        fn listed(dir: &Path) -> Vec<String> {
            let mut names: Vec<String> = fs::read_dir(dir)
                .unwrap()
                .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
                .collect();
            names.sort();
            names
        }

        #[test]
        fn a_case_only_rename_is_not_refused_as_already_there() {
            let w = world("rename-case", fake_start());
            put(&w.dir.join("notes.md"), "kept");

            let path = w.rename(&w.dir.join("notes.md"), "Notes.md").unwrap();

            assert_eq!(path, text(&w.dir.join("Notes.md")));
            assert_eq!(listed(&w.dir), ["Notes.md"]);
            assert_eq!(fs::read_to_string(&path).unwrap(), "kept");
        }

        #[test]
        fn a_rename_onto_another_name_there_is_refused_and_both_keep_their_bytes() {
            let w = world("rename-exists", fake_start());
            put(&w.dir.join("a.md"), "a");
            put(&w.dir.join("b.md"), "b");

            let error = w.rename(&w.dir.join("a.md"), "b.md").unwrap_err();

            assert_eq!((error.code, error.args["name"].as_str()), ("names.exists", "b.md"));
            assert_eq!(fs::read_to_string(w.dir.join("a.md")).unwrap(), "a");
            assert_eq!(fs::read_to_string(w.dir.join("b.md")).unwrap(), "b");
        }

        #[test]
        fn a_file_keeps_a_markdown_name_but_a_folder_may_take_any_name() {
            let w = world("rename-kinds", fake_start());
            put(&w.dir.join("notes.md"), "n");
            fs::create_dir(w.dir.join("docs")).unwrap();

            let error = w.rename(&w.dir.join("notes.md"), "notes.txt").unwrap_err();
            assert_eq!(error.code, "names.notMarkdown");
            let folder = w.rename(&w.dir.join("docs"), "notes.txt").unwrap();
            assert!(Path::new(&folder).is_dir());
            let file = w.rename(&w.dir.join("notes.md"), "ideas").unwrap();

            assert_eq!(file, text(&w.dir.join("ideas.md")));
            assert_eq!(listed(&w.dir), ["ideas.md", "notes.txt"]);
        }

        #[test]
        fn an_unchanged_name_moves_nothing_and_tells_no_window() {
            let w = world("rename-same", fake_start());
            put(&w.dir.join("a.md"), "a");
            w.open("main", &w.dir.join("a.md"));

            let path = w.rename(&w.dir.join("a.md"), "a.md").unwrap();

            assert_eq!(path, text(&w.dir.join("a.md")));
            assert!(w.heard_labels().is_empty());
        }

        #[test]
        fn a_target_already_there_is_refused_and_keeps_its_bytes() {
            let w = world("rename-taken", fake_start());
            put(&w.dir.join("a.md"), "a");
            put(&w.dir.join("taken.md"), "taken");
            fs::create_dir_all(w.dir.join("docs")).unwrap();
            fs::create_dir(w.dir.join("empty")).unwrap();

            let file = w.rename(&w.dir.join("a.md"), "taken.md").unwrap_err();
            let folder = w.rename(&w.dir.join("docs"), "empty").unwrap_err();

            assert_eq!((file.code, folder.code), ("names.exists", "names.exists"));
            assert_eq!(fs::read_to_string(w.dir.join("taken.md")).unwrap(), "taken");
            assert!(w.dir.join("docs").is_dir() && w.dir.join("empty").is_dir());
            #[cfg(unix)]
            {
                let dangling = w.dir.join("dangling.md");
                std::os::unix::fs::symlink(w.dir.join("nowhere.md"), &dangling).unwrap();
                let link = w.rename(&w.dir.join("a.md"), "dangling.md").unwrap_err();
                assert_eq!(link.code, "names.exists");
                assert!(fs::symlink_metadata(&dangling).unwrap().file_type().is_symlink());
                assert_eq!(fs::read_to_string(w.dir.join("a.md")).unwrap(), "a");
            }
        }

        // The check before it can be overtaken; the OS call itself never replaces.
        #[test]
        fn the_rename_itself_never_replaces_a_file_or_an_empty_folder() {
            let dir = files::canonical(&temp_dir("rename-no-replace")).unwrap();
            put(&dir.join("a.md"), "a");
            put(&dir.join("b.md"), "b");
            fs::create_dir(dir.join("docs")).unwrap();
            fs::create_dir(dir.join("empty")).unwrap();

            let file = rename_no_replace(&dir.join("a.md"), &dir.join("b.md")).unwrap_err();
            let folder = rename_no_replace(&dir.join("docs"), &dir.join("empty")).unwrap_err();

            assert_eq!(file.kind(), io::ErrorKind::AlreadyExists);
            assert_eq!(folder.kind(), io::ErrorKind::AlreadyExists);
            assert_eq!(fs::read_to_string(dir.join("b.md")).unwrap(), "b");
            assert_eq!(listed(&dir), ["a.md", "b.md", "docs", "empty"]);
        }

        #[test]
        fn names_are_the_same_entry_when_only_letter_case_differs() {
            assert!(same_name("notes.md", "Notes.MD"));
            assert!(!same_name("notes.md", "notes2.md"));
        }

        // APFS matches names in any Unicode normal form.
        #[cfg(target_os = "macos")]
        #[test]
        fn names_are_the_same_entry_in_either_unicode_form_on_macos() {
            assert!(same_name("Cafe\u{301}.md", "CAFÉ.md"));
        }

        #[test]
        fn a_folder_move_carries_both_windows_claims_and_watches_and_tells_only_them() {
            let w = world("rename-folder", fake_start());
            let (docs, old) = (w.dir.join("docs"), w.dir.join("old"));
            put(&docs.join("a.md"), "a");
            put(&docs.join("sub").join("b.md"), "b");
            put(&w.dir.join("other.md"), "o");
            w.open("A", &docs.join("a.md"));
            w.open("B", &docs.join("sub").join("b.md"));
            w.open("Z", &w.dir.join("other.md"));

            let path = w.rename(&docs, "old").unwrap();

            assert_eq!(path, text(&old));
            assert_eq!(w.heard_labels(), ["A", "B"]);
            let (new_a, new_b) = (old.join("a.md"), old.join("sub").join("b.md"));
            assert!(w.moves_for("A").contains(&the_move(&docs.join("a.md"), &new_a)));
            assert!(w
                .moves_for("B")
                .contains(&the_move(&docs.join("sub").join("b.md"), &new_b)));
            assert_eq!(w.registry.claim("X", &text(&new_a)), Some("A".to_owned()));
            assert_eq!(w.registry.claim("X", &text(&new_b)), Some("B".to_owned()));
            assert_eq!(w.registry.claim("X", &text(&docs.join("a.md"))), None);

            w.watcher.flush();
            put(&new_a, "changed");
            put(&new_b, "changed");
            let mut seen = w.notices_until_changes(&[("A", &new_a), ("B", &new_b)]);
            thread::sleep(Duration::from_millis(500));
            seen.extend(w.notices.try_iter());
            let removed: Vec<_> = seen
                .iter()
                .filter(|(_, n)| matches!(n, Notice::Removed(_)))
                .collect();
            assert!(removed.is_empty(), "{removed:?}");
        }

        #[test]
        fn a_window_whose_folder_is_inside_hears_the_move_even_when_its_watch_failed() {
            let w = world("rename-roots", fake_start());
            let (docs, old) = (w.dir.join("docs"), w.dir.join("old"));
            fs::create_dir_all(docs.join("broken")).unwrap();
            fs::create_dir_all(docs.join("inner")).unwrap();
            w.folders.watch("C", text(&docs.join("broken")));
            let (label, signal) = w.signals.recv_timeout(WAIT).expect("the failure");
            assert!(matches!((label.as_str(), signal), ("C", FolderSignal::Failed(_))));
            w.folders.watch("D", text(&docs.join("inner")));
            w.folders.watch("E", text(&w.dir));

            w.rename(&docs, "old").unwrap();

            assert_eq!(w.heard_labels(), ["C", "D"]);
            assert!(w.moves_for("C").contains(&the_move(&docs, &old)));
            let started = Instant::now();
            while !w.folders.is_watching("D") {
                assert!(started.elapsed() < WAIT, "D watches again at its new root");
                thread::sleep(Duration::from_millis(10));
            }
            assert_eq!(w.folders.labels_under(&old.join("inner")), ["D"]);
        }

        #[cfg(unix)]
        #[test]
        fn a_refused_rename_moves_no_claim_and_watches_again_where_it_was() {
            use std::os::unix::fs::PermissionsExt;
            let w = world("rename-refused", fake_start());
            let parent = w.dir.join("locked");
            let a = parent.join("docs").join("a.md");
            put(&a, "a");
            w.open("A", &a);
            let inner = parent.join("docs").join("inner");
            fs::create_dir(&inner).unwrap();
            w.folders.watch("C", text(&inner));
            wait_until_watching(&w, "C");
            fs::set_permissions(&parent, fs::Permissions::from_mode(0o555)).unwrap();
            if fs::create_dir(parent.join("probe")).is_ok() {
                eprintln!("skipped: running as root, which writes to a read-only folder");
                return;
            }

            let result = w.rename(&parent.join("docs"), "old");
            fs::set_permissions(&parent, fs::Permissions::from_mode(0o755)).unwrap();

            let error = result.unwrap_err();
            assert_eq!((error.code, error.args["name"].as_str()), ("files.renameFailed", "docs"));
            assert!(w.heard_labels().is_empty());
            assert_eq!(w.registry.claim("X", &text(&a)), Some("A".to_owned()));
            w.watcher.flush();
            put(&a, "changed");
            w.notices_until_changes(&[("A", &a)]);
            wait_until_watching(&w, "C");
            assert_eq!(w.folders.labels_under(&inner), ["C"]);
        }

        // Windows refuses to rename a folder with a handle open inside it (spec item 10).
        #[cfg(windows)]
        #[test]
        fn a_folder_holding_a_watched_file_and_a_watched_folder_can_be_renamed_on_windows() {
            let w = world("rename-windows", Arc::new(crate::folder_watch::start_os_watch));
            let docs = w.dir.join("docs");
            put(&docs.join("inner").join("a.md"), "a");
            w.open("A", &docs.join("inner").join("a.md"));
            w.folders.watch("C", text(&docs.join("inner")));
            let started = Instant::now();
            while !w.folders.is_watching("C") {
                assert!(started.elapsed() < WAIT, "C's folder is watched");
                thread::sleep(Duration::from_millis(10));
            }

            let path = w.rename(&docs, "old").unwrap();

            assert!(Path::new(&path).join("inner").join("a.md").is_file());
            assert_eq!(w.heard_labels(), ["A", "C"]);
        }

        #[test]
        fn the_command_renames_with_the_app_s_own_registry_and_watches() {
            let dir = files::canonical(&temp_dir("rename-command")).unwrap();
            put(&dir.join("a.md"), "a");
            let app = mock_builder()
                .manage(PathRegistry::default())
                .build(crate::test_support::mock_context())
                .unwrap();
            app.manage(Watcher::new(|_, _| {}));
            let (send, _signals) = mpsc::channel();
            app.manage(FolderWatches::new(Signals(Mutex::new(send)), fake_start()));
            let window = crate::test_support::window(&app, "main");
            app.state::<FolderWatches>().watch("main", text(&dir));
            let heard = crate::test_support::heard_any(&app, PATHS_MOVED);
            app.state::<PathRegistry>().claim("main", &text(&dir.join("a.md")));

            let path = block_on(rename_entry(
                app.handle().clone(),
                window,
                text(&dir.join("a.md")),
                "b".into(),
            ))
            .unwrap();

            assert_eq!(path, text(&dir.join("b.md")));
            assert_eq!(heard.lock().unwrap().len(), 1);
        }

        #[test]
        fn paths_moved_goes_with_camel_case_names_to_its_window_only() {
            let app = mock_builder()
                .build(crate::test_support::mock_context())
                .unwrap();
            let main = crate::test_support::window(&app, "main");
            let w1 = crate::test_support::window(&app, "w-1");
            let in_main = crate::test_support::heard(&main, PATHS_MOVED);
            let in_w1 = crate::test_support::heard(&w1, PATHS_MOVED);
            let event = PathsMoved {
                moves: vec![PathMove {
                    from: "/n/a.md".into(),
                    to: "/n/b.md".into(),
                }],
            };

            app.handle().paths_moved("w-1", &event);

            assert_eq!(
                *in_w1.lock().unwrap(),
                [r#"{"moves":[{"from":"/n/a.md","to":"/n/b.md"}]}"#]
            );
            assert!(in_main.lock().unwrap().is_empty());
        }

        #[cfg(unix)]
        #[test]
        fn renaming_a_link_renames_the_link_and_never_its_target() {
            let w = world("rename-link", fake_start());
            let outside = files::canonical(&temp_dir("rename-link-target")).unwrap();
            put(&outside.join("real.md"), "real");
            std::os::unix::fs::symlink(outside.join("real.md"), w.dir.join("link.md")).unwrap();

            let path = w.rename(&w.dir.join("link.md"), "renamed.md").unwrap();

            assert_eq!(path, text(&w.dir.join("renamed.md")));
            assert!(fs::symlink_metadata(&path).unwrap().file_type().is_symlink());
            assert_eq!(listed(&w.dir), ["renamed.md"]);
            assert_eq!(listed(&outside), ["real.md"]);
        }

        #[test]
        fn without_a_no_replace_rename_the_check_still_refuses_what_is_there() {
            let dir = files::canonical(&temp_dir("rename-unsupported")).unwrap();
            put(&dir.join("a.md"), "a");
            put(&dir.join("taken.md"), "taken");
            fs::create_dir(dir.join("docs")).unwrap();
            fs::create_dir(dir.join("empty")).unwrap();

            forcing(Forced::Unsupported, || {
                let file = rename_no_replace(&dir.join("a.md"), &dir.join("taken.md"));
                let folder = rename_no_replace(&dir.join("docs"), &dir.join("empty"));
                assert_eq!(file.unwrap_err().kind(), io::ErrorKind::AlreadyExists);
                assert_eq!(folder.unwrap_err().kind(), io::ErrorKind::AlreadyExists);
                #[cfg(unix)]
                {
                    let dangling = dir.join("dangling.md");
                    std::os::unix::fs::symlink(dir.join("nowhere.md"), &dangling).unwrap();
                    let link = rename_no_replace(&dir.join("a.md"), &dangling);
                    assert_eq!(link.unwrap_err().kind(), io::ErrorKind::AlreadyExists);
                    fs::remove_file(&dangling).unwrap();
                }
                rename_no_replace(&dir.join("a.md"), &dir.join("free.md")).unwrap();
            });

            assert_eq!(fs::read_to_string(dir.join("taken.md")).unwrap(), "taken");
            assert_eq!(fs::read_to_string(dir.join("free.md")).unwrap(), "a");
            assert_eq!(listed(&dir), ["docs", "empty", "free.md", "taken.md"]);
        }

        #[test]
        fn an_os_refusal_stands_unless_the_target_is_the_entry_itself() {
            let dir = files::canonical(&temp_dir("rename-refused-by-os")).unwrap();
            put(&dir.join("a.md"), "a");
            put(&dir.join("b.md"), "b");
            put(&dir.join("notes.md"), "n");

            forcing(Forced::Exists, || {
                let other = rename_no_replace(&dir.join("a.md"), &dir.join("b.md"));
                assert_eq!(other.unwrap_err().kind(), io::ErrorKind::AlreadyExists);
            });
            assert_eq!(fs::read_to_string(dir.join("b.md")).unwrap(), "b");

            // Linux file systems here tell the two names apart, so there is no same entry.
            #[cfg(target_os = "macos")]
            {
                forcing(Forced::Exists, || {
                    rename_no_replace(&dir.join("notes.md"), &dir.join("Notes.md")).unwrap();
                });
                assert_eq!(listed(&dir), ["Notes.md", "a.md", "b.md"]);
            }
            #[cfg(windows)]
            {
                forcing(Forced::Exists, || {
                    let refused = rename_no_replace(&dir.join("notes.md"), &dir.join("Notes.md"));
                    assert_eq!(refused.unwrap_err().kind(), io::ErrorKind::AlreadyExists);
                });
                assert_eq!(listed(&dir), ["a.md", "b.md", "notes.md"]);
            }
        }

        // Final review F3: MoveFileExW does a case-only rename itself, so when it refuses, the
        // target is another entry, which a case-sensitive folder can hold.
        #[test]
        fn where_the_os_renames_case_itself_its_refusal_always_stands() {
            let dir = files::canonical(&temp_dir("rename-refusal-final")).unwrap();
            put(&dir.join("notes.md"), "n");

            forcing(Forced::Exists, || {
                let refused = rename_no_replace_with(&dir.join("notes.md"), &dir.join("Notes.md"), true);
                assert_eq!(refused.unwrap_err().kind(), io::ErrorKind::AlreadyExists);
            });

            assert_eq!(listed(&dir), ["notes.md"]);
        }

        #[test]
        fn watches_released_for_a_rename_come_back_even_when_it_panics() {
            let w = world("rename-guard", fake_start());
            let docs = w.dir.join("docs");
            let a = docs.join("a.md");
            put(&a, "a");
            fs::create_dir(docs.join("inner")).unwrap();
            w.open("A", &a);
            w.folders.watch("C", text(&docs.join("inner")));
            wait_until_watching(&w, "C");

            let panicked = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                let _released = ReleasedWatches::release(&w.watcher, &w.folders, &docs);
                assert!(!w.folders.is_watching("C"));
                panic!("the rename broke off");
            }));

            assert!(panicked.is_err());
            wait_until_watching(&w, "C");
            w.watcher.flush();
            put(&a, "changed");
            w.notices_until_changes(&[("A", &a)]);
        }

        #[test]
        fn windows_paths_take_the_long_form_for_the_os_rename() {
            assert_eq!(long_path(r"C:\notes\a.md"), r"\\?\C:\notes\a.md");
            assert_eq!(long_path("C:/notes/a.md"), r"\\?\C:\notes\a.md");
            assert_eq!(
                long_path(r"\\server\share\a.md"),
                r"\\?\UNC\server\share\a.md"
            );
            assert_eq!(long_path(r"\\?\C:\a.md"), r"\\?\C:\a.md");
            assert_eq!(long_path("a.md"), "a.md");
        }

        /// Bounded, so a condition never met fails the test instead of hanging it.
        fn poll_until(what: &str, done: impl Fn() -> bool) {
            let started = std::time::Instant::now();
            while !done() {
                assert!(
                    started.elapsed() < std::time::Duration::from_secs(10),
                    "timed out waiting until {what}"
                );
                thread::sleep(std::time::Duration::from_millis(5));
            }
        }

        #[test]
        fn a_save_held_behind_a_rename_of_its_folder_is_refused_and_writes_nothing() {
            let w = world("rename-held-save", fake_start());
            let docs = w.dir.join("docs");
            let a = docs.join("a.md");
            put(&a, "a");
            // Watched but not claimed, so only the watcher can refuse the save.
            w.watcher.watch("main", text(&a), &files::sha256_hex(b"a")).unwrap();
            w.watcher.flush();
            // The rename then waits for it to end the folder's watch, with the file held.
            let free = w.watcher.hold_os_thread();
            let (registry, watcher, folders, heard) = (&w.registry, &w.watcher, &w.folders, &w.heard);
            let (folder, old) = (text(&docs), text(&a));

            let saved = thread::scope(|s| {
                let renamer = s.spawn(|| Renaming { registry, watcher, folders }.rename(heard, &folder, "ideas"));
                poll_until("the rename holds the folder", || watcher.rename_held());
                let saver = s.spawn(|| files::save_text(registry, watcher, "main", &old, "late", None));
                poll_until("the save waits on the rename", || watcher.held_save_count() == 1);
                drop(free);
                renamer.join().unwrap().unwrap();
                saver.join().unwrap()
            });

            assert_eq!(saved.map_err(|e| e.code), Err("files.movedWhileSaving"));
            assert!(!docs.exists(), "the save wrote under the old path");
            assert_eq!(fs::read_to_string(w.dir.join("ideas").join("a.md")).unwrap(), "a");
        }

        #[test]
        fn a_late_save_of_a_renamed_file_is_refused_for_the_window_that_had_it() {
            let w = world("rename-late-save", fake_start());
            let a = w.dir.join("a.md");
            put(&a, "a");
            w.open("main", &a);
            w.rename(&a, "b.md").unwrap();
            let save = |label: &str, path: &Path| {
                files::save_text(&w.registry, &w.watcher, label, &text(path), "late", None).map_err(|e| e.code)
            };

            // As a save whose path was read before PathsMoved reached the window.
            assert_eq!(save("main", &a), Err("files.movedWhileSaving"));
            assert!(!a.exists(), "the save wrote the old path");
            // An export or another window never claimed it, so nothing stops them.
            assert!(save("main", &w.dir.join("export.html")).is_ok());
            assert!(save("other", &a).is_ok());
            fs::remove_file(&a).unwrap();
            // Save As back to the old name claims it again first.
            assert_eq!(w.registry.claim("main", &text(&a)), None);
            assert!(save("main", &a).is_ok());
        }

        #[test]
        fn a_closed_window_s_renamed_paths_are_forgotten() {
            let w = world("rename-closed", fake_start());
            let a = w.dir.join("a.md");
            put(&a, "a");
            w.open("main", &a);
            w.rename(&a, "b.md").unwrap();
            assert!(w.registry.moved_away("main", &text(&a)));

            w.registry.drop_window("main");

            assert!(!w.registry.moved_away("main", &text(&a)));
        }

        fn save(w: &World, label: &str, path: &Path) -> Result<String, &'static str> {
            files::save_text(&w.registry, &w.watcher, label, &text(path), "saved", None).map_err(|e| e.code)
        }

        // Final review F1.
        #[test]
        fn a_file_renamed_and_renamed_back_still_saves() {
            let w = world("rename-round-trip", fake_start());
            let (notes, note) = (w.dir.join("notes.md"), w.dir.join("note.md"));
            put(&notes, "n");
            w.open("main", &notes);

            w.rename(&notes, "note.md").unwrap();
            w.rename(&note, "notes.md").unwrap();

            assert!(save(&w, "main", &notes).is_ok(), "{:?}", save(&w, "main", &notes));
            assert_eq!(fs::read_to_string(&notes).unwrap(), "saved");
            assert_eq!(save(&w, "main", &note), Err("files.movedWhileSaving"));
        }

        #[test]
        fn a_folder_renamed_and_renamed_back_still_saves_each_file_in_it() {
            let w = world("rename-folder-round-trip", fake_start());
            let (docs, old) = (w.dir.join("docs"), w.dir.join("old"));
            let (a, b) = (docs.join("a.md"), docs.join("sub").join("b.md"));
            put(&a, "a");
            put(&b, "b");
            w.open("main", &a);
            w.open("main", &b);

            w.rename(&docs, "old").unwrap();
            w.rename(&old, "docs").unwrap();

            assert_eq!(save(&w, "main", &a).map(|_| ()), Ok(()));
            assert_eq!(save(&w, "main", &b).map(|_| ()), Ok(()));
            assert_eq!(save(&w, "main", &old.join("a.md")), Err("files.movedWhileSaving"));
        }

        // Final review F2: a tab of a file deleted outside Lintel stays open (spec item 14).
        #[test]
        fn a_rename_onto_a_file_still_open_in_a_tab_is_refused() {
            let w = world("rename-onto-open", fake_start());
            let (notes, draft) = (w.dir.join("notes.md"), w.dir.join("draft.md"));
            put(&notes, "old");
            put(&draft, "draft");
            w.open("B", &notes);
            w.open("A", &draft);
            fs::remove_file(&notes).unwrap();

            let refused = w.rename(&draft, "notes");

            let error = refused.unwrap_err();
            assert_eq!(error.code, "files.openInTab");
            assert_eq!(error.args["name"], "notes.md");
            assert_eq!(listed(&w.dir), ["draft.md"]);
            assert_eq!(w.registry.claim("X", &text(&notes)), Some("B".to_owned()));
            assert_eq!(w.registry.claim("X", &text(&draft)), Some("A".to_owned()));
            assert!(w.heard_labels().is_empty());
        }

        #[test]
        fn a_rename_onto_a_folder_a_tab_still_holds_a_file_in_is_refused() {
            let w = world("rename-onto-open-folder", fake_start());
            let (docs, other) = (w.dir.join("docs"), w.dir.join("other"));
            put(&docs.join("sub").join("a.md"), "a");
            put(&other.join("b.md"), "b");
            // Claimed only: on Windows a folder watch inside would hold up the delete.
            assert_eq!(w.registry.claim("main", &text(&docs.join("sub").join("a.md"))), None);
            fs::remove_dir_all(&docs).unwrap();

            let refused = w.rename(&other, "docs");

            let error = refused.unwrap_err();
            assert_eq!(error.code, "files.openInTab");
            assert_eq!(error.args["name"], "a.md");
            assert_eq!(listed(&w.dir), ["other"]);
            let held = docs.join("sub").join("a.md");
            assert_eq!(w.registry.claim("X", &text(&held)), Some("main".to_owned()));
        }

        // Ruling 157: case-only clashes follow the volume's rule.
        #[test]
        fn a_rename_onto_another_case_of_a_file_open_in_a_tab_follows_the_os() {
            let w = world("rename-onto-open-case", fake_start());
            let (notes, draft) = (w.dir.join("notes.md"), w.dir.join("draft.md"));
            put(&notes, "old");
            put(&draft, "draft");
            w.open("B", &notes);
            fs::remove_file(&notes).unwrap();

            let renamed = w.rename(&draft, "Notes");

            if cfg!(target_os = "linux") {
                assert_eq!(renamed.unwrap(), text(&w.dir.join("Notes.md")));
            } else {
                let error = renamed.unwrap_err();
                assert_eq!((error.code, error.args["name"].as_str()), ("files.openInTab", "notes.md"));
                assert_eq!(listed(&w.dir), ["draft.md"]);
            }
        }

        #[test]
        fn a_tab_of_the_entry_itself_never_blocks_its_rename() {
            let w = world("rename-own-tab", fake_start());
            let (docs, notes) = (w.dir.join("docs"), w.dir.join("notes.md"));
            put(&docs.join("a.md"), "a");
            put(&notes, "n");
            w.open("main", &docs.join("a.md"));
            w.open("main", &notes);

            w.rename(&docs, "old").unwrap();
            w.rename(&notes, "Notes").unwrap();

            assert_eq!(listed(&w.dir), ["Notes.md", "old"]);
        }

        // Trash shares the rename's world: its release, hold and restore.
        mod trashing {
            use super::*;
            use crate::folder_watch::FolderChange;
            use crate::trash::{AppTrash, FakeTrash};

            /// The world's stand-in for the Trash: a folder the entry is moved into.
            fn into_bin(dir: &Path, path: &Path) -> Result<(), String> {
                let bin = dir.join("bin");
                fs::create_dir_all(&bin).unwrap();
                fs::rename(path, bin.join(path.file_name().unwrap())).map_err(|e| e.to_string())
            }

            fn signals() -> (Signals, Receiver<(String, FolderSignal)>) {
                let (send, heard) = mpsc::channel();
                (Signals(Mutex::new(send)), heard)
            }

            fn trash(w: &World, trasher: &dyn Trasher, sink: &Signals, path: &Path) -> Result<(), UiError> {
                trash_with(trasher, &w.watcher, &w.folders, sink, path)
            }

            fn removed(notices: &[(String, Notice)]) -> Vec<(String, String)> {
                let mut removed: Vec<(String, String)> = notices
                    .iter()
                    .filter_map(|(label, notice)| match notice {
                        Notice::Removed(event) => Some((label.clone(), event.path.clone())),
                        _ => None,
                    })
                    .collect();
                removed.sort();
                removed
            }

            fn root_gone(root: &Path) -> FolderSignal {
                FolderSignal::Changed(FolderChange {
                    root: text(root),
                    paths: Vec::new(),
                    rescan: false,
                    root_gone: true,
                })
            }

            #[test]
            fn a_trash_releases_the_watches_under_it_first_and_tells_each_window_watching_a_file_there() {
                let w = world("trash-released", fake_start());
                let drafts = w.dir.join("notes").join("drafts");
                let (a, b) = (drafts.join("a.md"), drafts.join("sub").join("b.md"));
                let other = w.dir.join("notes").join("other.md");
                put(&a, "a");
                put(&b, "b");
                put(&other, "o");
                w.open("A", &a);
                w.open("B", &b);
                w.open("Z", &other);
                w.folders.watch("C", text(&drafts));
                wait_until_watching(&w, "C");
                let seen = Mutex::new(Vec::new());
                let fake = FakeTrash(|path: &Path| {
                    let released = (w.watcher.rename_held(), w.folders.is_watching("C"));
                    seen.lock().unwrap().push((path.to_path_buf(), released));
                    into_bin(&w.dir, path)
                });
                let (sink, _) = signals();

                trash(&w, &fake, &sink, &drafts).unwrap();

                assert_eq!(*seen.lock().unwrap(), [(drafts.clone(), (true, false))]);
                assert!(!w.watcher.rename_held(), "the hold ended");
                w.watcher.flush();
                let notices: Vec<_> = w.notices.try_iter().collect();
                assert_eq!(
                    removed(&notices),
                    [("A".to_owned(), text(&a)), ("B".to_owned(), text(&b))]
                );
                let failed: Vec<_> = notices.iter().filter(|(_, n)| matches!(n, Notice::Failed(_))).collect();
                assert!(failed.is_empty(), "{failed:?}");
            }

            #[test]
            fn only_a_window_whose_folder_was_trashed_hears_its_root_is_gone() {
                let w = world("trash-roots", fake_start());
                let notes = w.dir.join("notes");
                let (drafts, inner) = (notes.join("drafts"), notes.join("drafts").join("inner"));
                fs::create_dir_all(&inner).unwrap();
                for (label, root) in [("A", &notes), ("C", &drafts), ("D", &inner)] {
                    w.folders.watch(label, text(root));
                    wait_until_watching(&w, label);
                }
                let fake = FakeTrash(|path: &Path| into_bin(&w.dir, path));
                let (sink, heard) = signals();

                trash(&w, &fake, &sink, &drafts).unwrap();

                let mut gone: Vec<(String, FolderSignal)> = heard.try_iter().collect();
                gone.sort_by(|a, b| a.0.cmp(&b.0));
                assert_eq!(
                    gone,
                    [("C".to_owned(), root_gone(&drafts)), ("D".to_owned(), root_gone(&inner))]
                );
                assert!(w.folders.is_watching("A"));
                let mut kept = w.folders.labels_under(&drafts);
                kept.sort();
                assert_eq!(kept, ["C", "D"]);
                // Nothing watches the gone roots again later.
                thread::sleep(Duration::from_millis(300));
                assert!(!w.folders.is_watching("C") && !w.folders.is_watching("D"));
                let later: Vec<_> = w.signals.try_iter().collect();
                assert!(later.is_empty(), "{later:?}");
            }

            #[test]
            fn a_failed_trash_names_the_reason_watches_again_and_leaves_the_file() {
                let w = world("trash-failed", fake_start());
                let drafts = w.dir.join("drafts");
                let a = drafts.join("a.md");
                put(&a, "a");
                w.open("A", &a);
                w.folders.watch("C", text(&drafts));
                wait_until_watching(&w, "C");
                let calls = Mutex::new(Vec::new());
                let fake = FakeTrash(|path: &Path| {
                    calls.lock().unwrap().push(path.to_path_buf());
                    Err("the volume has no Trash".to_owned())
                });
                let (sink, heard) = signals();

                let error = trash(&w, &fake, &sink, &drafts).unwrap_err();

                assert_eq!(
                    (error.code, error.args["name"].as_str(), error.args["reason"].as_str()),
                    ("trash.failed", "drafts", "the volume has no Trash")
                );
                assert_eq!(*calls.lock().unwrap(), vec![drafts.clone()]);
                assert!(heard.try_iter().next().is_none(), "no root_gone");
                assert_eq!(text_of(&a), "a");
                assert!(!w.watcher.rename_held());
                wait_until_watching(&w, "C");
                w.watcher.flush();
                put(&a, "changed");
                w.notices_until_changes(&[("A", &a)]);
            }

            #[test]
            fn a_trashed_folder_made_again_is_watched_once_a_file_there_is_saved() {
                let w = world("trash-made-again", fake_start());
                let drafts = w.dir.join("drafts");
                let a = drafts.join("a.md");
                put(&a, "a");
                // Another window keeps its tab of the file, so its watch stays.
                w.open("B", &a);
                let fake = FakeTrash(|path: &Path| into_bin(&w.dir, path));
                let (sink, _) = signals();
                trash(&w, &fake, &sink, &drafts).unwrap();

                fs::create_dir(&drafts).unwrap();
                files::save_text(&w.registry, &w.watcher, "B", &text(&a), "again", None).unwrap();
                w.watcher.flush();
                put(&a, "changed outside");

                w.notices_until_changes(&[("B", &a)]);
            }

            // Ruling 130: the user asked for the save before the trash; both copies survive.
            #[test]
            fn a_save_held_behind_a_trash_of_its_file_goes_ahead_afterwards() {
                let w = world("trash-held-save", fake_start());
                let a = w.dir.join("a.md");
                put(&a, "a");
                w.open("main", &a);
                let (registry, watcher, dir) = (&w.registry, &w.watcher, &w.dir);
                let old = text(&a);
                let (sink, _) = signals();

                let saved = thread::scope(|s| {
                    let saver = Mutex::new(None);
                    let fake = FakeTrash(|path: &Path| {
                        let save = s.spawn(|| files::save_text(registry, watcher, "main", &old, "late", None));
                        *saver.lock().unwrap() = Some(save);
                        poll_until("the save waits on the trash", || watcher.held_save_count() == 1);
                        into_bin(dir, path)
                    });
                    trash(&w, &fake, &sink, &a).unwrap();
                    let save = saver.lock().unwrap().take().expect("the trash ran");
                    save.join().unwrap()
                });

                assert!(saved.is_ok(), "{saved:?}");
                assert_eq!(text_of(&a), "late");
                assert_eq!(text_of(&w.dir.join("bin").join("a.md")), "a");
            }

            #[test]
            fn the_command_trashes_through_the_app_s_own_trasher() {
                let dir = files::canonical(&temp_dir("trash-command")).unwrap();
                let a = dir.join("a.md");
                put(&a, "a");
                let app = mock_builder().build(crate::test_support::mock_context()).unwrap();
                app.manage(Watcher::new(|_, _| {}));
                let (sink, _signals) = signals();
                app.manage(FolderWatches::new(sink, fake_start()));
                let calls = Arc::new(Mutex::new(Vec::new()));
                let (heard, bin) = (Arc::clone(&calls), dir.clone());
                app.manage(AppTrash(Box::new(FakeTrash(move |path: &Path| {
                    heard.lock().unwrap().push(path.to_path_buf());
                    into_bin(&bin, path)
                }))));
                let window = crate::test_support::window(&app, "main");
                app.state::<FolderWatches>().watch("main", text(&dir));

                block_on(trash_entry(app.handle().clone(), window, text(&a))).unwrap();

                assert_eq!(*calls.lock().unwrap(), vec![a.clone()]);
                assert!(!a.exists());
            }

            fn text_of(path: &Path) -> String {
                fs::read_to_string(path).unwrap()
            }

            /// Waits until `label` hears that `path` now holds `content`.
            fn hears_text(w: &World, label: &str, path: &Path, content: &str) {
                let hash = files::sha256_hex(content.as_bytes());
                let started = Instant::now();
                loop {
                    let left = WAIT.checked_sub(started.elapsed()).unwrap_or_default();
                    match w.notices.recv_timeout(left) {
                        Ok((l, Notice::Changed(e))) if l == label && e.path == text(path) && e.hash == hash => return,
                        Ok(_) => {}
                        Err(_) => panic!("{label} did not hear {content:?} at {}", path.display()),
                    }
                }
            }

            /// A trashed folder with a file another window keeps open, as a tab showing
            /// "Deleted on disk" does.
            fn trashed_with_a_tab(name: &str) -> (World, PathBuf, PathBuf) {
                let w = world(name, fake_start());
                let drafts = w.dir.join("notes").join("drafts");
                let a = drafts.join("a.md");
                put(&a, "a");
                put(&w.dir.join("notes").join("other.md"), "o");
                w.open("B", &a);
                let fake = FakeTrash(|path: &Path| into_bin(&w.dir, path));
                let (sink, _) = signals();
                trash(&w, &fake, &sink, &drafts).unwrap();
                w.watcher.flush();
                (w, drafts, a)
            }

            // F1: dragged out of the Trash, as known-issues.md tells users to do.
            #[test]
            fn a_trashed_folder_put_back_is_watched_again() {
                let (w, drafts, a) = trashed_with_a_tab("trash-put-back");

                fs::rename(w.dir.join("bin").join("drafts"), &drafts).unwrap();
                hears_text(&w, "B", &a, "a");
                put(&a, "changed outside");

                hears_text(&w, "B", &a, "changed outside");
            }

            #[test]
            fn a_trashed_folder_made_again_is_watched_again_without_a_save() {
                let (w, drafts, a) = trashed_with_a_tab("trash-made-again-no-save");

                let other = w.dir.join("notes").join("other.md");
                w.open("Z", &other);
                fs::create_dir(&drafts).unwrap();
                // An unrelated change makes a check, which must not forget the folder.
                put(&other, "o2");
                hears_text(&w, "Z", &other, "o2");
                poll_until("the folder is watched again", || w.watcher.os_watching(&drafts));
                put(&a, "new outside");

                hears_text(&w, "B", &a, "new outside");
            }

            // F2: the link goes to the Trash by its own path; its target stays.
            #[cfg(unix)]
            #[test]
            fn trashing_a_link_to_a_folder_trashes_the_link_and_never_its_target() {
                let w = world("trash-link", fake_start());
                let target = w.dir.join("elsewhere");
                put(&target.join("keep.md"), "keep");
                let notes = w.dir.join("notes");
                fs::create_dir(&notes).unwrap();
                let link = notes.join("link");
                std::os::unix::fs::symlink(&target, &link).unwrap();
                let calls = Mutex::new(Vec::new());
                let fake = FakeTrash(|path: &Path| {
                    calls.lock().unwrap().push(path.to_path_buf());
                    into_bin(&w.dir, path)
                });
                let (sink, _) = signals();

                trash(&w, &fake, &sink, &link).unwrap();

                assert_eq!(*calls.lock().unwrap(), vec![link.clone()]);
                assert_eq!(text_of(&target.join("keep.md")), "keep");
                assert!(fs::symlink_metadata(&link).is_err());
            }

            // F3, Ruling 128: one `held` slot, so a trash and a rename never overlap.
            #[test]
            fn a_trash_waits_for_a_running_rename() {
                let w = world("trash-waits-rename", fake_start());
                let (docs, other) = (w.dir.join("docs"), w.dir.join("other.md"));
                put(&docs.join("a.md"), "a");
                put(&other, "o");
                w.open("A", &docs.join("a.md"));
                // The rename then waits for the OS thread with the lock taken.
                let free = w.watcher.hold_os_thread();
                let calls = Mutex::new(0);
                let fake = FakeTrash(|path: &Path| {
                    *calls.lock().unwrap() += 1;
                    into_bin(&w.dir, path)
                });
                let (sink, _) = signals();

                let (registry, watcher, folders, heard) = (&w.registry, &w.watcher, &w.folders, &w.heard);
                let folder = text(&docs);
                thread::scope(|s| {
                    let renamer = s.spawn(|| Renaming { registry, watcher, folders }.rename(heard, &folder, "ideas"));
                    poll_until("the rename holds the folder", || watcher.rename_held());
                    let trasher = s.spawn(|| trash_with(&fake, watcher, folders, &sink, &other));
                    thread::sleep(Duration::from_millis(300));
                    assert_eq!(*calls.lock().unwrap(), 0, "the trash ran during the rename");
                    drop(free);
                    renamer.join().unwrap().unwrap();
                    trasher.join().unwrap().unwrap();
                });
                assert_eq!(*calls.lock().unwrap(), 1);
            }

            #[test]
            fn a_rename_waits_for_a_running_trash() {
                let w = world("rename-waits-trash", fake_start());
                let (a, other) = (w.dir.join("a.md"), w.dir.join("other.md"));
                put(&a, "a");
                put(&other, "o");
                let (started, running) = mpsc::channel::<()>();
                let (go, wait) = mpsc::channel::<()>();
                let (started, wait) = (Mutex::new(started), Mutex::new(wait));
                let fake = FakeTrash(|path: &Path| {
                    let _ = started.lock().unwrap().send(());
                    let _ = wait.lock().unwrap().recv_timeout(WAIT);
                    into_bin(&w.dir, path)
                });
                let (sink, _) = signals();

                let (registry, watcher, folders, heard) = (&w.registry, &w.watcher, &w.folders, &w.heard);
                let old = text(&other);
                thread::scope(|s| {
                    let trasher = s.spawn(|| trash_with(&fake, watcher, folders, &sink, &a));
                    running.recv_timeout(WAIT).expect("the trash runs");
                    let renamer = s.spawn(|| Renaming { registry, watcher, folders }.rename(heard, &old, "renamed"));
                    thread::sleep(Duration::from_millis(300));
                    assert!(other.exists(), "the rename ran during the trash");
                    go.send(()).unwrap();
                    trasher.join().unwrap().unwrap();
                    renamer.join().unwrap().unwrap();
                });
                assert!(w.dir.join("renamed.md").exists());
            }

            // F5: reported while the hold lasts, so no check reports it a second time.
            #[test]
            fn the_removal_is_reported_while_the_hold_lasts() {
                let dir = files::canonical(&temp_dir("trash-hold-order")).unwrap();
                let a = dir.join("drafts").join("a.md");
                put(&a, "a");
                let me: Arc<std::sync::OnceLock<std::sync::Weak<Watcher>>> = Arc::default();
                let (send, heard) = mpsc::channel();
                let watcher = Arc::new(Watcher::new({
                    let me = Arc::clone(&me);
                    move |_, notice| {
                        let held = me.get().and_then(std::sync::Weak::upgrade).map(|w| w.rename_held());
                        let _ = send.send((notice, held));
                    }
                }));
                me.set(Arc::downgrade(&watcher)).unwrap();
                watcher.watch("B", text(&a), &files::sha256_hex(b"a")).unwrap();
                watcher.flush();
                let (folder_sink, _) = signals();
                let folders = FolderWatches::new(folder_sink, fake_start());
                let fake = FakeTrash(|path: &Path| into_bin(&dir, path));
                let (sink, _) = signals();

                trash_with(&fake, &watcher, &folders, &sink, &dir.join("drafts")).unwrap();

                let removed: Vec<_> = heard.try_iter().filter(|(n, _)| matches!(n, Notice::Removed(_))).collect();
                assert_eq!(removed.len(), 1, "{removed:?}");
                assert_eq!(removed[0].1, Some(true));
            }
        }
    }
}
