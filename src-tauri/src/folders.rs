//! The Files sidebar's view of the disk: one level of a folder at a time (spec item 7),
//! and what each of a list of paths is.

use std::collections::VecDeque;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex, MutexGuard, PoisonError};
use std::thread;
use std::time::{Duration, Instant};

use serde::Serialize;

use crate::files::{link_walk_refusal, Links, RealLinks, CHECK_BUDGET};
use crate::ui_error::UiError;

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
        list_within(path, LIST_TIMEOUT, |path| {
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

/// Runs `list` on its own thread; past `timeout` it is left to finish on its own.
fn list_within<F>(path: String, timeout: Duration, list: F) -> Result<FolderListing, UiError>
where
    F: FnOnce(&Path) -> Result<FolderListing, UiError> + Send + 'static,
{
    let name = base_name(Path::new(&path));
    let reading = Reading::new();
    let Some(reader) = reading.start(Path::new(&path)) else {
        return Err(timed_out(&name));
    };
    let (send, answer) = mpsc::channel();
    thread::spawn(move || {
        let listing = list(Path::new(&path));
        drop(reader);
        let _ = send.send(listing);
    });
    match answer.recv_timeout(timeout) {
        Ok(listing) => listing,
        Err(mpsc::RecvTimeoutError::Timeout) if reading.give_up() => Err(timed_out(&name)),
        // It ended just as time ran out; its answer is on the way.
        Err(mpsc::RecvTimeoutError::Timeout) => {
            answer.recv().unwrap_or_else(|_| Err(unreadable(&name)))
        }
        // The listing panicked.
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
pub async fn create_file(folder: String, name: String) -> Result<String, UiError> {
    create_off_the_runtime(name, move |name| create_file_in(Path::new(&folder), name)).await
}

/// Makes a folder in `folder`. Returns the new path.
#[tauri::command]
pub async fn create_folder(folder: String, name: String) -> Result<String, UiError> {
    create_off_the_runtime(name, move |name| create_folder_in(Path::new(&folder), name)).await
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

        let answer = list_within("/stuck/share".into(), Duration::from_millis(200), |_| {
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
        let first = list_within(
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

        let second = list_within("/stuck/again".into(), Duration::from_secs(1), move |_| {
            call.store(true, Ordering::SeqCst);
            empty()
        });

        assert_eq!(second, Err(timed_out("again")));
        assert!(started.elapsed() < Duration::from_millis(100));
        assert!(!called.load(Ordering::SeqCst));
        release.send(()).unwrap();
        // Once the stuck read ends, the path is read again.
        let freed = Instant::now();
        while list_within("/stuck/again".into(), Duration::from_secs(1), |_| empty()) != empty() {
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
        let answer = list_within("/x/boom".into(), Duration::from_secs(1), |_| panic!("boom"));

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

    #[test]
    fn the_create_commands_answer_off_the_runtime() {
        let dir = temp_dir("folders-create-commands");
        let folder = dir.to_string_lossy().into_owned();

        let file = block_on(create_file(folder.clone(), "a".into())).unwrap();
        let made = block_on(create_folder(folder, "b".into())).unwrap();

        assert!(Path::new(&file).is_file());
        assert!(Path::new(&made).is_dir());
    }
}
