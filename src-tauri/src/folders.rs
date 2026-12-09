//! The Files sidebar's view of the disk: one level of a folder at a time (spec item 7),
//! and what each of a list of paths is.

use std::collections::VecDeque;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::mpsc;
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
    let name = base_name(Path::new(&path));
    tauri::async_runtime::spawn_blocking(move || {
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
    .unwrap_or_else(|_| Err(unreadable(&name)))
}

/// What each path is, in order.
#[tauri::command]
pub async fn classify_paths(paths: Vec<String>) -> Vec<PathKind> {
    let count = paths.len();
    tauri::async_runtime::spawn_blocking(move || classify_within(paths, CHECK_BUDGET, path_kind))
        .await
        .unwrap_or_else(|_| vec![PathKind::Unknown; count])
}

/// Runs `list` on its own thread; past `timeout` it is left to finish on its own.
fn list_within<F>(path: String, timeout: Duration, list: F) -> Result<FolderListing, UiError>
where
    F: FnOnce(&Path) -> Result<FolderListing, UiError> + Send + 'static,
{
    let name = base_name(Path::new(&path));
    let (send, answer) = mpsc::channel();
    thread::spawn(move || {
        let _ = send.send(list(Path::new(&path)));
    });
    match answer.recv_timeout(timeout) {
        Ok(listing) => listing,
        Err(mpsc::RecvTimeoutError::Timeout) => Err(timed_out(&name)),
        // The listing panicked.
        Err(mpsc::RecvTimeoutError::Disconnected) => Err(unreadable(&name)),
    }
}

fn list_with(
    path: &Path,
    mut budget: Budget,
    cap: usize,
    links: &impl Links,
) -> Result<FolderListing, UiError> {
    let read = fs::read_dir(path).map_err(|e| read_error(path, &e))?;
    let (mut folders, files): (Vec<_>, Vec<_>) = read
        .filter_map(|entry| listed(entry, links))
        .partition(|entry| entry.kind == EntryKind::Folder);
    // A set order, so the same budget leaves the same folders unchecked each time.
    folders.sort_by(|a, b| a.name.cmp(&b.name));
    let mut entries = Vec::new();
    let mut truncated = false;
    for folder in folders {
        if entries.len() == cap {
            truncated = true;
            break;
        }
        // A folder not checked in time is shown, so a slow disk never hides one.
        if holds_markdown(Path::new(&folder.path), &mut budget) != Some(false) {
            entries.push(folder);
        }
    }
    let room = cap - entries.len();
    truncated |= files.len() > room;
    entries.extend(files.into_iter().take(room));
    Ok(FolderListing { entries, truncated })
}

/// Breadth-first, so a Markdown file near the top is found fast. Uses the listing's rules.
pub(crate) fn holds_markdown(dir: &Path, budget: &mut Budget) -> Option<bool> {
    let mut queue = VecDeque::from([dir.to_path_buf()]);
    while let Some(folder) = queue.pop_front() {
        if budget.spent() {
            return None;
        }
        // A folder that cannot be read holds nothing Lintel could open.
        let Ok(read) = fs::read_dir(&folder) else {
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
    Some(false)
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::temp_dir;
    use serde_json::json;
    use std::fs;
    use std::path::PathBuf;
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
        assert_eq!(
            holds_markdown(&dir.join("one/two/a.md"), &mut Budget::new(CHECK_BUDGET, 9)),
            Some(false)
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
        // Root reads it anyway, so the test proves nothing there.
        let root = fs::read_dir(&locked).is_ok();

        let answer = block_on(list_folder(locked.to_str().unwrap().to_owned()));

        fs::set_permissions(&locked, fs::Permissions::from_mode(0o755)).unwrap();
        if !root {
            assert_eq!(answer, Err(unreadable("locked")));
        }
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
}
