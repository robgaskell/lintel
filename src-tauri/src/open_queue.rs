use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, Runtime, State, Window, WindowEvent};

use crate::{files, SETTINGS};

/// Sent to a document window with paths opened from outside Lintel.
pub const OPEN_FILES: &str = "lintel://open-files";

const MAIN: &str = "main";
/// In the app data folder: paths opened while an update installed, for the next launch.
const HELD_FILE: &str = "open-after-update.json";

/// A window opens one folder; any others are only counted (spec item 6).
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct OpenFilesEvent {
    pub paths: Vec<String>,
    pub folder: Option<String>,
    pub folders_not_opened: u32,
}

impl OpenFilesEvent {
    fn add(&mut self, files: Vec<String>, folders: Vec<String>) {
        self.paths.extend(files);
        for folder in folders {
            if self.folder.is_none() {
                self.folder = Some(folder);
            } else {
                self.folders_not_opened += 1;
            }
        }
    }
}

/// Paths opened from outside Lintel. They wait here until a window can open them, as macOS
/// may send them before any webview has loaded (spec, "Opening paths").
#[derive(Default)]
pub struct OpenQueue {
    ready: HashSet<String>,
    pending: OpenFilesEvent,
    last_focused: Option<String>,
    held: Option<Held>,
}

/// Paths kept while an update installs, and the file that keeps them past a relaunch. They
/// keep their split, so `release` never checks the disk under the queue's lock (Ruling 77).
struct Held {
    file: PathBuf,
    files: Vec<String>,
    folders: Vec<String>,
}

/// Sends `OpenFilesEvent`s; a trait so the queue can be tested without an app.
pub trait OpenFilesEmitter {
    fn open_files(&self, label: &str, event: OpenFilesEvent);
}

impl<R: Runtime> OpenFilesEmitter for AppHandle<R> {
    fn open_files(&self, label: &str, event: OpenFilesEvent) {
        if let Err(err) = self.emit_to(label, OPEN_FILES, event) {
            eprintln!("Could not send opened files to {label}: {err}");
        }
    }
}

impl OpenQueue {
    /// Sends `files` and `folders`, as `split_folders` gives them, to the window that should
    /// open them, or keeps them until one is ready.
    pub fn push(
        &mut self,
        files: Vec<String>,
        folders: Vec<String>,
        emitter: &impl OpenFilesEmitter,
    ) {
        if files.is_empty() && folders.is_empty() {
            return;
        }
        if let Some(held) = &mut self.held {
            held.files.extend(files);
            held.folders.extend(folders);
            // The next launch splits them again.
            let paths = [held.files.as_slice(), held.folders.as_slice()].concat();
            if let Err(err) = save_held(&held.file, &paths) {
                eprintln!("Could not keep the files opened during the update: {err}");
            }
            return;
        }
        match self.target() {
            Some(label) => {
                let mut event = OpenFilesEvent::default();
                event.add(files, folders);
                emitter.open_files(&label, event);
            }
            None => self.pending.add(files, folders),
        }
    }

    /// Marks `label` ready and hands it every path kept so far. Settings opens no files.
    pub fn ready(&mut self, label: &str) -> OpenFilesEvent {
        if label == SETTINGS {
            return OpenFilesEvent::default();
        }
        self.ready.insert(label.to_owned());
        std::mem::take(&mut self.pending)
    }

    /// From now until `release`, paths are kept in `file` instead of opened: the windows
    /// are locked while an update installs, and the app may relaunch (Ruling 349).
    pub fn hold(&mut self, file: PathBuf) {
        self.held.get_or_insert(Held {
            file,
            files: Vec::new(),
            folders: Vec::new(),
        });
    }

    /// The install failed: the kept paths open now.
    pub fn release(&mut self, emitter: &impl OpenFilesEmitter) {
        if let Some(held) = self.held.take() {
            let _ = std::fs::remove_file(&held.file);
            self.push(held.files, held.folders, emitter);
        }
    }

    #[cfg(test)]
    pub fn is_held(&self) -> bool {
        self.held.is_some()
    }

    /// A window asked to close may be gone soon, so it takes no more paths until it reports
    /// ready again, as it does when the close is cancelled (Ruling 242).
    pub fn closing(&mut self, label: &str) {
        self.ready.remove(label);
    }

    /// Keeps the target in step with the focus order, whose front is `most_recent`.
    pub fn window_event(&mut self, label: &str, event: &WindowEvent, most_recent: Option<String>) {
        match event {
            WindowEvent::Focused(true) => self.last_focused = most_recent,
            WindowEvent::CloseRequested { .. } => self.closing(label),
            WindowEvent::Destroyed => {
                self.ready.remove(label);
                self.last_focused = most_recent;
            }
            _ => {}
        }
    }

    // The most recently focused ready window, else main (Ruling 230). A window may be ready
    // without ever having had focus, as at a launch from `open -g`.
    fn target(&self) -> Option<String> {
        let ready = |label: &&String| self.ready.contains(label.as_str());
        self.last_focused
            .as_ref()
            .filter(ready)
            .or_else(|| self.ready.get(MAIN))
            .or_else(|| self.ready.iter().min())
            .cloned()
    }
}

/// Paths from a command line: the program name and options are skipped, and relative paths
/// are taken from `cwd`, the folder the command ran in (Ruling 231). An empty `cwd` could
/// not be read; relative paths then stay relative and fail to open (Ruling 242).
pub fn paths_from_args(args: impl IntoIterator<Item = String>, cwd: &str) -> Vec<String> {
    args.into_iter()
        .skip(1)
        .filter(|arg| !arg.is_empty() && !arg.starts_with('-'))
        .map(|arg| Path::new(cwd).join(arg).to_string_lossy().into_owned())
        .collect()
}

/// The local files among the URLs macOS passes to `RunEvent::Opened`.
#[cfg(target_os = "macos")]
pub fn paths_from_urls(urls: &[tauri::Url]) -> Vec<String> {
    urls.iter()
        .filter_map(|url| url.to_file_path().ok())
        .map(|path| path.to_string_lossy().into_owned())
        .collect()
}

fn save_held(file: &Path, paths: &[String]) -> std::io::Result<()> {
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let json = serde_json::to_vec(paths).map_err(std::io::Error::other)?;
    files::write_atomic(file, &json, None)
}

/// The paths kept by a run that relaunched into an update, removed so they open once.
pub fn take_held(file: &Path) -> Vec<String> {
    let Ok(text) = std::fs::read_to_string(file) else {
        return Vec::new();
    };
    let _ = std::fs::remove_file(file);
    serde_json::from_str(&text).unwrap_or_default()
}

pub fn held_file<R: Runtime>(app: &AppHandle<R>) -> Option<PathBuf> {
    app.path().app_data_dir().ok().map(|dir| dir.join(HELD_FILE))
}

/// Holds paths opened from outside while an update installs.
pub fn hold<R: Runtime>(app: &AppHandle<R>) {
    match held_file(app) {
        Some(file) => lock(&app.state::<Mutex<OpenQueue>>()).hold(file),
        None => eprintln!("No app data folder; files opened during the update open now"),
    }
}

pub fn release<R: Runtime>(app: &AppHandle<R>) {
    lock(&app.state::<Mutex<OpenQueue>>()).release(app);
}

/// Opens `paths` from outside Lintel: files and a folder (spec item 6). Nothing here shows
/// or focuses a window (Ruling 229).
pub fn open_from_outside<R: Runtime>(app: &AppHandle<R>, paths: Vec<String>) {
    // Checked before the lock: a check may take the whole budget.
    let (files, folders) = split_folders(paths);
    lock(&app.state::<Mutex<OpenQueue>>()).push(files, folders, app);
}

/// Files, then folders, each in the order given. A relative path or one whose check runs out
/// of time goes with the files; opening it then reports what is wrong.
fn split_folders(paths: Vec<String>) -> (Vec<String>, Vec<String>) {
    split_folders_with(paths, is_folder, files::CHECK_BUDGET)
}

// A relative path would be read from Lintel's own folder, not the one it was given in.
fn is_folder(path: &Path) -> bool {
    path.is_absolute() && path.is_dir()
}

fn split_folders_with<F>(
    paths: Vec<String>,
    is_folder: F,
    budget: Duration,
) -> (Vec<String>, Vec<String>)
where
    F: Fn(&Path) -> bool + Send + 'static,
{
    let is_file = files::check_within(paths.clone(), budget, true, move |path| !is_folder(path));
    let (files, folders): (Vec<_>, Vec<_>) =
        paths.into_iter().zip(is_file).partition(|(_, file)| *file);
    let strip = |pairs: Vec<(String, bool)>| pairs.into_iter().map(|(path, _)| path).collect();
    (strip(files), strip(folders))
}

/// Called by a document window once it listens for `OPEN_FILES`. Returns what was opened
/// before any window was ready; later windows get nothing.
#[tauri::command]
pub fn frontend_ready<R: Runtime>(
    window: Window<R>,
    queue: State<'_, Mutex<OpenQueue>>,
) -> OpenFilesEvent {
    lock(&queue).ready(window.label())
}

pub fn lock(queue: &Mutex<OpenQueue>) -> MutexGuard<'_, OpenQueue> {
    queue
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    #[derive(Default)]
    struct Sent(RefCell<Vec<(String, OpenFilesEvent)>>);

    impl OpenFilesEmitter for Sent {
        fn open_files(&self, label: &str, event: OpenFilesEvent) {
            self.0.borrow_mut().push((label.to_owned(), event));
        }
    }

    impl Sent {
        fn take(&self) -> Vec<(String, Vec<String>)> {
            self.take_events()
                .into_iter()
                .map(|(label, event)| (label, event.paths))
                .collect()
        }

        fn take_events(&self) -> Vec<(String, OpenFilesEvent)> {
            std::mem::take(&mut self.0.borrow_mut())
        }
    }

    #[test]
    fn while_an_update_installs_opened_files_wait_in_a_file_and_open_if_it_fails() {
        let dir = crate::test_support::temp_dir("held-opens");
        let file = dir.join(HELD_FILE);
        let sent = Sent::default();
        let mut queue = OpenQueue::default();
        queue.ready(MAIN);

        queue.hold(file.clone());
        queue.push(paths(&["/a.md"]), Vec::new(), &sent);
        queue.push(paths(&["/b.md"]), Vec::new(), &sent);

        assert!(sent.take().is_empty());
        let kept: Vec<String> = serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap();
        assert_eq!(kept, paths(&["/a.md", "/b.md"]));

        queue.release(&sent);
        assert_eq!(sent.take(), [("main".to_owned(), paths(&["/a.md", "/b.md"]))]);
        assert!(!file.exists() && !queue.is_held());
        queue.push(paths(&["/c.md"]), Vec::new(), &sent);
        assert_eq!(sent.take(), [("main".to_owned(), paths(&["/c.md"]))]);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_launch_after_an_update_takes_the_kept_files_once() {
        let dir = crate::test_support::temp_dir("held-launch");
        let file = dir.join(HELD_FILE);
        std::fs::write(&file, r#"["/a.md","/b.md"]"#).unwrap();

        assert_eq!(take_held(&file), paths(&["/a.md", "/b.md"]));
        assert!(take_held(&file).is_empty());
        std::fs::write(&file, "not json").unwrap();
        assert!(take_held(&file).is_empty());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    fn paths(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    fn args(list: &[&str]) -> Vec<String> {
        paths(list)
    }

    #[cfg(not(windows))]
    #[test]
    fn argv_paths_skip_options_and_resolve_against_the_cwd() {
        assert_eq!(
            paths_from_args(
                args(&["lintel", "notes.md", "--flag", "/abs/b.md"]),
                "/tmp/x"
            ),
            ["/tmp/x/notes.md", "/abs/b.md"]
        );
    }

    #[cfg(windows)]
    #[test]
    fn argv_paths_skip_options_and_resolve_against_the_cwd() {
        assert_eq!(
            paths_from_args(
                args(&["lintel.exe", "notes.md", "--flag", r"C:\abs\b.md"]),
                r"C:\x"
            ),
            [r"C:\x\notes.md", r"C:\abs\b.md"]
        );
    }

    #[cfg(not(windows))]
    #[test]
    fn with_no_cwd_relative_paths_stay_relative() {
        assert_eq!(
            paths_from_args(args(&["lintel", "notes.md", "/abs/b.md"]), ""),
            ["notes.md", "/abs/b.md"]
        );
    }

    #[test]
    fn a_window_asked_to_close_gets_no_paths_until_it_is_ready_again() {
        let mut queue = OpenQueue::default();
        let sent = Sent::default();
        queue.ready("main");
        queue.ready("w-1");
        queue.window_event("w-1", &WindowEvent::Focused(true), Some("w-1".to_owned()));

        queue.closing("w-1");
        queue.push(paths(&["/a.md"]), Vec::new(), &sent);
        assert_eq!(sent.take(), [("main".to_owned(), paths(&["/a.md"]))]);

        queue.ready("w-1");
        queue.push(paths(&["/b.md"]), Vec::new(), &sent);
        assert_eq!(sent.take(), [("w-1".to_owned(), paths(&["/b.md"]))]);
    }

    // Tauri's CloseRequestApi cannot be made outside Tauri, so the arm is checked as written.
    #[test]
    fn a_close_request_marks_the_window_closing() {
        let arm = concat!(
            "WindowEvent::CloseRequested { .. } => ",
            "self.closing(label)"
        );
        assert_eq!(include_str!("open_queue.rs").matches(arm).count(), 1);
    }

    #[test]
    fn folders_are_split_from_files_and_relative_or_missing_paths_count_as_files() {
        let dir = crate::test_support::temp_dir("split-folders");
        std::fs::create_dir_all(dir.join("folder")).unwrap();
        let file = dir.join("a.md");
        std::fs::write(&file, "x").unwrap();
        let given = |p: &Path| p.to_string_lossy().into_owned();

        let (files, folders) = split_folders(vec![
            given(&dir.join("folder")),
            given(&file),
            given(&dir.join("missing.md")),
            "relative.md".to_owned(),
            // A folder in the test's cwd: a relative path is never taken from Lintel's own.
            "src".to_owned(),
        ]);

        assert_eq!(
            files,
            [
                given(&file),
                given(&dir.join("missing.md")),
                "relative.md".to_owned(),
                "src".to_owned()
            ]
        );
        assert_eq!(folders, [given(&dir.join("folder"))]);
        std::fs::remove_dir_all(dir).unwrap();
    }

    // Spec item 6: a path whose check runs out of time is treated as a file. The slow check
    // waits until the split is over, and the budget leaves the fast ones ample time.
    #[test]
    fn a_path_whose_check_runs_out_of_time_goes_with_the_files() {
        let (release, wait) = std::sync::mpsc::channel::<()>();
        let wait = Mutex::new(wait);
        let (done, split) = std::sync::mpsc::channel();

        // On its own thread, so a split that waits for the slow check fails here, not hangs.
        std::thread::spawn(move || {
            let _ = done.send(split_folders_with(
                paths(&["/a.md", "/notes", "/other", "/slow"]),
                move |path| {
                    if path == Path::new("/slow") {
                        let _ = wait.lock().unwrap().recv();
                    }
                    path != Path::new("/a.md")
                },
                Duration::from_secs(1),
            ));
        });
        let split = split.recv_timeout(Duration::from_secs(5));
        let _ = release.send(());
        let (files, folders) = split.expect("the split waited for the slow check");

        assert_eq!(files, ["/a.md", "/slow"]);
        assert_eq!(folders, ["/notes", "/other"]);
    }

    // A dead mount must not hold up a launch past the budget the open files use (Ruling 75).
    #[test]
    fn the_split_waits_no_longer_than_the_check_budget() {
        let call = concat!("split_folders_with(paths, is_folder, ", "files::CHECK_BUDGET)");
        assert_eq!(include_str!("open_queue.rs").matches(call).count(), 1);
    }

    #[test]
    fn before_any_window_is_ready_the_first_folder_waits_and_later_ones_are_counted() {
        let mut queue = OpenQueue::default();
        let sent = Sent::default();

        queue.push(paths(&["/a.md"]), paths(&["/notes", "/other"]), &sent);
        assert_eq!(
            queue.ready("main"),
            OpenFilesEvent {
                paths: paths(&["/a.md"]),
                folder: Some("/notes".to_owned()),
                folders_not_opened: 1,
            }
        );

        let mut queue = OpenQueue::default();
        queue.push(Vec::new(), paths(&["/notes"]), &sent);
        queue.push(paths(&["/b.md"]), paths(&["/later"]), &sent);
        assert_eq!(
            queue.ready("main"),
            OpenFilesEvent {
                paths: paths(&["/b.md"]),
                folder: Some("/notes".to_owned()),
                folders_not_opened: 1,
            }
        );
        assert!(sent.take().is_empty());
    }

    #[test]
    fn a_folder_goes_with_the_files_to_the_window_that_gets_them() {
        let mut queue = OpenQueue::default();
        let sent = Sent::default();
        queue.ready("main");
        queue.ready("w-1");
        queue.window_event("w-1", &WindowEvent::Focused(true), Some("w-1".to_owned()));

        queue.push(paths(&["/a.md"]), paths(&["/notes", "/x", "/y"]), &sent);
        queue.push(Vec::new(), paths(&["/only"]), &sent);

        assert_eq!(
            sent.take_events(),
            [
                (
                    "w-1".to_owned(),
                    OpenFilesEvent {
                        paths: paths(&["/a.md"]),
                        folder: Some("/notes".to_owned()),
                        folders_not_opened: 2,
                    }
                ),
                (
                    "w-1".to_owned(),
                    OpenFilesEvent {
                        paths: Vec::new(),
                        folder: Some("/only".to_owned()),
                        folders_not_opened: 0,
                    }
                ),
            ]
        );
    }

    #[test]
    fn a_folder_opened_while_an_update_installs_is_kept_in_the_file_and_opens_if_it_fails() {
        let dir = crate::test_support::temp_dir("held-folder");
        let file = dir.join(HELD_FILE);
        let sent = Sent::default();
        let mut queue = OpenQueue::default();
        queue.ready(MAIN);

        queue.hold(file.clone());
        queue.push(paths(&["/a.md"]), paths(&["/notes"]), &sent);

        assert!(sent.take().is_empty());
        assert_eq!(take_held(&file), paths(&["/a.md", "/notes"]));
        queue.release(&sent);
        assert_eq!(
            sent.take_events(),
            [(
                "main".to_owned(),
                OpenFilesEvent {
                    paths: paths(&["/a.md"]),
                    folder: Some("/notes".to_owned()),
                    folders_not_opened: 0,
                }
            )]
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn argv_with_no_files_gives_no_paths() {
        assert!(paths_from_args(args(&["lintel"]), "/tmp/x").is_empty());
        assert!(paths_from_args(args(&["lintel", "-psn_0_123", ""]), "/tmp/x").is_empty());
        assert!(paths_from_args(Vec::new(), "/tmp/x").is_empty());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn opened_urls_give_their_local_paths() {
        let urls = [
            tauri::Url::parse("file:///tmp/my%20notes.md").unwrap(),
            tauri::Url::parse("https://example.com/a.md").unwrap(),
        ];
        assert_eq!(paths_from_urls(&urls), ["/tmp/my notes.md"]);
    }

    #[test]
    fn paths_pushed_before_ready_are_handed_over_exactly_once() {
        let mut queue = OpenQueue::default();
        let sent = Sent::default();
        queue.push(paths(&["/a.md"]), Vec::new(), &sent);
        queue.push(paths(&["/b.md"]), Vec::new(), &sent);
        assert!(sent.take().is_empty(), "nothing is ready to hear them");

        assert_eq!(queue.ready("main").paths, ["/a.md", "/b.md"]);
        assert_eq!(queue.ready("main"), OpenFilesEvent::default());
        assert_eq!(queue.ready("w-1"), OpenFilesEvent::default());
        assert!(sent.take().is_empty());
    }

    #[test]
    fn after_ready_a_push_is_sent_not_kept() {
        let mut queue = OpenQueue::default();
        let sent = Sent::default();
        queue.ready("main");

        queue.push(paths(&["/a.md"]), Vec::new(), &sent);

        assert_eq!(sent.take(), [("main".to_owned(), paths(&["/a.md"]))]);
        assert_eq!(queue.ready("w-1"), OpenFilesEvent::default(), "nothing was kept");
    }

    #[test]
    fn an_empty_push_sends_nothing() {
        let mut queue = OpenQueue::default();
        let sent = Sent::default();
        queue.ready("main");
        queue.push(Vec::new(), Vec::new(), &sent);
        assert!(sent.take().is_empty());
    }

    #[test]
    fn settings_is_never_ready_and_takes_no_paths() {
        let mut queue = OpenQueue::default();
        let sent = Sent::default();
        queue.push(paths(&["/a.md"]), Vec::new(), &sent);

        assert_eq!(queue.ready(SETTINGS), OpenFilesEvent::default());
        queue.push(paths(&["/b.md"]), Vec::new(), &sent);

        assert!(sent.take().is_empty());
        assert_eq!(queue.ready("main").paths, ["/a.md", "/b.md"]);
    }

    #[test]
    fn paths_go_to_the_most_recently_focused_ready_window() {
        let mut queue = OpenQueue::default();
        let sent = Sent::default();
        queue.ready("main");
        queue.ready("w-1");
        queue.window_event("w-1", &WindowEvent::Focused(true), Some("w-1".to_owned()));

        queue.push(paths(&["/a.md"]), Vec::new(), &sent);

        assert_eq!(sent.take(), [("w-1".to_owned(), paths(&["/a.md"]))]);
    }

    #[test]
    fn with_no_focused_window_ready_paths_go_to_main() {
        let mut queue = OpenQueue::default();
        let sent = Sent::default();
        queue.ready("w-1");
        queue.ready("main");
        queue.window_event("w-2", &WindowEvent::Focused(true), Some("w-2".to_owned()));

        queue.push(paths(&["/a.md"]), Vec::new(), &sent);

        assert_eq!(sent.take(), [("main".to_owned(), paths(&["/a.md"]))]);
    }

    #[test]
    fn a_closed_window_gets_no_paths_and_the_next_in_focus_order_does() {
        let mut queue = OpenQueue::default();
        let sent = Sent::default();
        queue.ready("w-1");
        queue.ready("w-2");
        queue.window_event("w-1", &WindowEvent::Focused(true), Some("w-1".to_owned()));
        queue.window_event("w-1", &WindowEvent::Destroyed, Some("w-2".to_owned()));

        queue.push(paths(&["/a.md"]), Vec::new(), &sent);
        assert_eq!(sent.take(), [("w-2".to_owned(), paths(&["/a.md"]))]);

        queue.window_event("w-2", &WindowEvent::Destroyed, None);
        queue.push(paths(&["/b.md"]), Vec::new(), &sent);
        assert!(sent.take().is_empty(), "no window is left to send to");
        assert_eq!(queue.ready("w-3").paths, ["/b.md"]);
    }

    mod in_the_app {
        use super::*;
        use std::sync::Arc;
        use tauri::test::mock_builder;
        use tauri::{Listener, WebviewUrl, WebviewWindowBuilder};

        #[test]
        fn a_push_after_ready_reaches_only_the_ready_window() {
            let app = mock_builder()
                .manage(Mutex::new(OpenQueue::default()))
                .build(crate::test_support::mock_context())
                .unwrap();
            let mut heard = Vec::new();
            for label in ["main", "w-1"] {
                WebviewWindowBuilder::new(&app, label, WebviewUrl::default())
                    .build()
                    .unwrap();
                let window = app.get_webview_window(label).unwrap();
                let log = Arc::new(Mutex::new(Vec::<String>::new()));
                let sink = Arc::clone(&log);
                window.listen(OPEN_FILES, move |e| {
                    sink.lock().unwrap().push(e.payload().to_owned())
                });
                heard.push(log);
            }
            let main = app.get_webview_window("main").unwrap().as_ref().window();

            open_from_outside(app.handle(), paths(&["/a.md"]));
            assert_eq!(frontend_ready(main, app.state()).paths, ["/a.md"]);
            open_from_outside(app.handle(), paths(&["/b.md"]));

            assert_eq!(*heard[0].lock().unwrap(), [r#"{"paths":["/b.md"],"folder":null,"folders_not_opened":0}"#]);
            assert!(heard[1].lock().unwrap().is_empty());
        }
    }
}
