//! Watches each window's open folder, so its tree updates after changes made outside Lintel
//! (sidebar spec item 9). Each window has its own debouncer; a network root is never watched.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, Weak};
use std::thread;
use std::time::Duration;

use notify::event::ModifyKind;
use notify::{EventKind, EventKindMask, RecommendedWatcher, RecursiveMode};
use notify_debouncer_full::{new_debouncer_opt, Config, DebounceEventResult, Debouncer, NoCache};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Runtime, State, Window};

use crate::files;
use crate::folders::{followed, is_skipped_name, PathMove};
use crate::ui_error::UiError;
use crate::watch::lock;

pub const FOLDER_CHANGED: &str = "lintel://folder-changed";
pub const FOLDER_WATCH_FAILED: &str = "lintel://folder-watch-failed";

const DEBOUNCE: Duration = Duration::from_millis(200);
// Past this, the front end re-lists every listed folder instead.
const MAX_PATHS: usize = 500;

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderChange {
    pub root: String,
    /// At most MAX_PATHS.
    pub paths: Vec<String>,
    /// Re-list every listed folder.
    pub rescan: bool,
    pub root_gone: bool,
}

/// Carries its root, so a window that has opened another folder since can ignore it (Ruling 86).
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderWatchFailed {
    pub root: String,
    pub error: UiError,
}

#[derive(Clone, Debug, PartialEq)]
pub enum FolderSignal {
    Changed(FolderChange),
    Failed(FolderWatchFailed),
}

/// Where folder events go, by window label.
pub trait FolderSink: Send + Sync {
    fn send(&self, label: &str, signal: FolderSignal);
}

// Called from the debouncer's thread, never from inside an event listener, where emit_to
// loses its target (AGENTS.md).
impl<R: Runtime> FolderSink for AppHandle<R> {
    fn send(&self, label: &str, signal: FolderSignal) {
        let sent = match &signal {
            FolderSignal::Changed(change) => self.emit_to(label, FOLDER_CHANGED, change),
            FolderSignal::Failed(failed) => self.emit_to(label, FOLDER_WATCH_FAILED, failed),
        };
        if let Err(err) = sent {
            eprintln!("Could not tell {label} about a folder change: {err}");
        }
    }
}

pub(crate) type Handler = Box<dyn FnMut(DebounceEventResult) + Send>;
// Boxed so tests can stand a fake in for the OS watch.
pub(crate) type Start = Arc<dyn Fn(&Path, Handler) -> notify::Result<Box<dyn OsWatch>> + Send + Sync>;

/// A started OS watch of a window's folder.
pub(crate) trait OsWatch: Send {
    /// Ends the watch and closes its handle before returning. Dropping alone may close it
    /// later on notify's own thread.
    fn close(&mut self);
}

struct RootWatch {
    debouncer: Debouncer<RecommendedWatcher, NoCache>,
    root: PathBuf,
}

impl OsWatch for RootWatch {
    fn close(&mut self) {
        // The root may be gone already, which ends its watch anyway.
        let _ = self.debouncer.unwatch(&self.root);
    }
}

#[cfg(test)]
impl OsWatch for () {
    fn close(&mut self) {}
}
type Entries = Mutex<HashMap<String, FolderWatch>>;

/// A window's open folder. Without a debouncer it is not watched: its set-up is under way
/// or failed, or the root is on the network.
pub struct FolderWatch {
    root: String,
    // The watch_folder call that made the entry; a set-up for an older one installs nothing.
    generation: u64,
    debouncer: Option<Box<dyn OsWatch>>,
}

impl FolderWatch {
    #[cfg(test)]
    fn watching(&self) -> bool {
        self.debouncer.is_some()
    }
}

/// Every window's folder watch, by label.
pub struct FolderWatches {
    entries: Arc<Entries>,
    sink: Arc<dyn FolderSink>,
    start: Start,
    generations: AtomicU64,
}

impl FolderWatches {
    pub fn for_app<R: Runtime>(app: AppHandle<R>) -> Self {
        Self::new(app, Arc::new(start_os_watch))
    }

    pub(crate) fn new(sink: impl FolderSink + 'static, start: Start) -> Self {
        Self {
            entries: Arc::default(),
            sink: Arc::new(sink),
            start,
            generations: AtomicU64::new(0),
        }
    }

    /// Makes `root` the window's folder in place of any other. Returns the set-up to run off
    /// the calling thread, or None for a network root.
    fn begin(&self, label: &str, root: String) -> Option<SetUp> {
        let generation = self.next_generation();
        let network = files::is_network_path(&root);
        let entry = FolderWatch {
            root,
            generation,
            debouncer: None,
        };
        let old = lock(&self.entries).insert(label.to_owned(), entry);
        drop_off_thread(old.and_then(|entry| entry.debouncer));
        (!network).then(|| SetUp {
            entries: Arc::clone(&self.entries),
            sink: Arc::clone(&self.sink),
            start: Arc::clone(&self.start),
            label: label.to_owned(),
            generation,
        })
    }

    /// Ends the window's watch: on Close Folder, and when the window closes.
    pub fn drop_window(&self, label: &str) {
        let old = lock(&self.entries).remove(label);
        drop_off_thread(old.and_then(|entry| entry.debouncer));
    }

    /// Watches `root` for the window, as watch_folder does.
    pub(crate) fn watch(&self, label: &str, root: String) {
        if let Some(set_up) = self.begin(label, root) {
            // OS watch calls can block on a slow disk.
            tauri::async_runtime::spawn_blocking(move || set_up.run());
        }
    }

    fn next_generation(&self) -> u64 {
        self.generations.fetch_add(1, Ordering::Relaxed) + 1
    }

    #[cfg(test)]
    pub(crate) fn is_watching(&self, label: &str) -> bool {
        lock(&self.entries).get(label).is_some_and(FolderWatch::watching)
    }

    /// The window's open folder, watched or not.
    pub(crate) fn root_of(&self, label: &str) -> Option<String> {
        lock(&self.entries).get(label).map(|entry| entry.root.clone())
    }

    /// The windows whose folder equals `path` or lies under it, watched or not.
    pub(crate) fn labels_under(&self, path: &Path) -> Vec<String> {
        lock(&self.entries)
            .iter()
            .filter(|(_, entry)| Path::new(&entry.root).starts_with(path))
            .map(|(label, _)| label.clone())
            .collect()
    }

    /// Ends the watch of each window whose folder equals `path` or lies under it, before a
    /// rename there, so no handle blocks it on Windows. Answers each window and its folder.
    pub(crate) fn release_under(&self, path: &Path) -> Vec<(String, PathBuf)> {
        let mut window_roots = Vec::new();
        let mut debouncers = Vec::new();
        {
            let mut entries = lock(&self.entries);
            for (label, entry) in entries.iter_mut() {
                if !Path::new(&entry.root).starts_with(path) {
                    continue;
                }
                // A set-up still under way then installs nothing (Ruling 85).
                entry.generation = self.next_generation();
                debouncers.extend(entry.debouncer.take());
                window_roots.push((label.clone(), PathBuf::from(&entry.root)));
            }
        }
        // Here, not off the thread: each handle must be closed before the rename.
        for mut debouncer in debouncers {
            debouncer.close();
        }
        window_roots
    }

    /// Watches each released window's folder again, where `moves` took it, unless the window
    /// has closed its folder or opened another meanwhile.
    pub(crate) fn restore(&self, released: Vec<(String, PathBuf)>, moves: &[PathMove]) {
        for (label, root) in released {
            let unchanged = lock(&self.entries)
                .get(&label)
                .is_some_and(|entry| Path::new(&entry.root) == root);
            if unchanged {
                let root = followed(&root, moves);
                self.watch(&label, root.to_string_lossy().into_owned());
            }
        }
    }
}

/// Watches `path` for the window, in place of its last folder. It returns at once; a failure
/// comes later as FOLDER_WATCH_FAILED.
#[tauri::command]
pub fn watch_folder<R: Runtime>(
    window: Window<R>,
    watches: State<'_, FolderWatches>,
    path: String,
) -> Result<(), UiError> {
    watches.watch(window.label(), path);
    Ok(())
}

#[tauri::command]
pub fn unwatch_folder<R: Runtime>(window: Window<R>, watches: State<'_, FolderWatches>) {
    watches.drop_window(window.label());
}

/// One watch_folder call's start of the OS watch.
struct SetUp {
    entries: Arc<Entries>,
    sink: Arc<dyn FolderSink>,
    start: Start,
    label: String,
    generation: u64,
}

impl SetUp {
    fn run(self) {
        // Overtaken before it began: nothing to start.
        let Some(root) = self.current(|entry| entry.root.clone()) else {
            return;
        };
        match (self.start)(Path::new(&root), self.handler(&root)) {
            Ok(debouncer) => {
                let mut debouncer = Some(debouncer);
                if let Some(entry) =
                    entry_at(&mut lock(&self.entries), &self.label, self.generation)
                {
                    entry.debouncer = debouncer.take();
                }
                // Overtaken while it started: dropped here, outside the lock.
                drop(debouncer);
            }
            Err(err) => {
                eprintln!("Could not watch {root}: {err}");
                if self.current(|_| ()).is_some() {
                    let error = watch_error(&err);
                    let failed = FolderWatchFailed { root, error };
                    self.sink.send(&self.label, FolderSignal::Failed(failed));
                }
            }
        }
    }

    fn current<T>(&self, read: impl FnOnce(&FolderWatch) -> T) -> Option<T> {
        entry_at(&mut lock(&self.entries), &self.label, self.generation).map(|entry| read(entry))
    }

    /// Sends the window each batch while this set-up's entry is still its watch.
    fn handler(&self, root: &str) -> Handler {
        // Weak: the entry owns the debouncer, which owns this handler.
        let entries = Arc::downgrade(&self.entries);
        let sink = Arc::clone(&self.sink);
        let (label, generation) = (self.label.clone(), self.generation);
        let root = PathBuf::from(root);
        let mut failed = false;
        Box::new(move |result: DebounceEventResult| {
            if !is_current(&entries, &label, generation) {
                return;
            }
            let signal = match result {
                Ok(events) => {
                    let rescan = events.iter().any(|e| e.event.need_rescan());
                    let paths = events
                        .into_iter()
                        .filter(|e| changes_names(&e.event.kind))
                        .flat_map(|e| e.event.paths)
                        .collect();
                    change_for(&root, paths, rescan).map(FolderSignal::Changed)
                }
                // One notice per folder opened (spec item 9).
                Err(errors) if !failed => {
                    failed = true;
                    stop_watching(&entries, &label, generation);
                    // The stop drops events not yet sent, which may include the root's removal.
                    if root.exists() {
                        errors.first().map(|err| {
                            FolderSignal::Failed(FolderWatchFailed {
                                root: root.to_string_lossy().into_owned(),
                                error: watch_error(err),
                            })
                        })
                    } else {
                        Some(FolderSignal::Changed(root_gone_change(&root)))
                    }
                }
                Err(_) => None,
            };
            if let Some(signal) = signal {
                sink.send(&label, signal);
            }
        })
    }
}

fn is_current(entries: &Weak<Entries>, label: &str, generation: u64) -> bool {
    entries
        .upgrade()
        .is_some_and(|entries| entry_at(&mut lock(&entries), label, generation).is_some())
}

/// The window's entry while it is still the one set up as `generation`.
fn entry_at<'a>(
    entries: &'a mut HashMap<String, FolderWatch>,
    label: &str,
    generation: u64,
) -> Option<&'a mut FolderWatch> {
    entries
        .get_mut(label)
        .filter(|entry| entry.generation == generation)
}

// Dropping an OS watch joins its thread, which can wait on a slow disk.
fn drop_off_thread(debouncer: Option<Box<dyn OsWatch>>) {
    if let Some(debouncer) = debouncer {
        thread::spawn(move || drop(debouncer));
    }
}

// A watch that fails after it started stops, so the window re-lists on focus (spec item 9).
fn stop_watching(entries: &Weak<Entries>, label: &str, generation: u64) {
    let Some(entries) = entries.upgrade() else {
        return;
    };
    let debouncer =
        entry_at(&mut lock(&entries), label, generation).and_then(|entry| entry.debouncer.take());
    drop_off_thread(debouncer);
}

// A listing shows names only, so a change to content or metadata cannot change it.
fn changes_names(kind: &EventKind) -> bool {
    !matches!(
        kind,
        EventKind::Access(_) | EventKind::Modify(ModifyKind::Data(_) | ModifyKind::Metadata(_))
    )
}

pub(crate) fn start_os_watch(root: &Path, handler: Handler) -> notify::Result<Box<dyn OsWatch>> {
    // NoCache: FileIdMap would walk the whole tree as the watch starts (spec item 9).
    // Replacing the notify config drops the debouncer's event kinds, so they are set again.
    let mut debouncer = new_debouncer_opt::<_, RecommendedWatcher, NoCache>(
        Config::default().with_timeout(DEBOUNCE).with_notify_config(
            notify::Config::default()
                .with_event_kinds(EventKindMask::CORE)
                .with_follow_symlinks(false),
        ),
        handler,
        NoCache,
    )?;
    debouncer.watch(root, RecursiveMode::Recursive)?;
    Ok(Box::new(RootWatch {
        debouncer,
        root: root.to_path_buf(),
    }))
}

/// What to tell the window about `paths` changed under `root`; None when only skipped names
/// changed. Over MAX_PATHS, it asks for a rescan.
pub(crate) fn change_for(root: &Path, paths: Vec<PathBuf>, rescan: bool) -> Option<FolderChange> {
    let mut seen = HashSet::new();
    let mut kept: Vec<String> = paths
        .into_iter()
        .filter(|path| !skipped_below(root, path) && seen.insert(path.clone()))
        .map(|path| path.to_string_lossy().into_owned())
        .collect();
    if kept.is_empty() && !rescan {
        return None;
    }
    let rescan = rescan || kept.len() > MAX_PATHS;
    kept.truncate(MAX_PATHS);
    Some(FolderChange {
        root: root.to_string_lossy().into_owned(),
        paths: kept,
        rescan,
        root_gone: !root.exists(),
    })
}

fn root_gone_change(root: &Path) -> FolderChange {
    FolderChange {
        root: root.to_string_lossy().into_owned(),
        paths: Vec::new(),
        rescan: false,
        root_gone: true,
    }
}

// Only the parts below the root count, so a root inside ~/.config is still watched.
fn skipped_below(root: &Path, path: &Path) -> bool {
    path.strip_prefix(root).is_ok_and(|below| {
        below
            .components()
            .any(|part| is_skipped_name(&part.as_os_str().to_string_lossy()))
    })
}

/// The status-bar notice for a watch the OS refused or ended.
pub(crate) fn watch_error(e: &notify::Error) -> UiError {
    match e.kind {
        notify::ErrorKind::MaxFilesWatch => UiError::new(
            "folders.watchLimit",
            "This folder is too large to watch. Lintel updates the list when you return to the window.",
            [],
        ),
        _ => UiError::new(
            "folders.watchFailed",
            "Lintel cannot watch this folder for changes ({reason}). It updates the list when you return to the window.",
            [("reason", e.to_string())],
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::sync::mpsc::{self, Receiver, Sender};
    use std::thread;
    use std::time::{Duration, Instant};

    use notify::event::{
        AccessKind, CreateKind, DataChange, Flag, MetadataKind, ModifyKind, RemoveKind, RenameMode,
    };
    use notify::{EventKind, RecursiveMode, Watcher as _};
    use notify_debouncer_full::DebouncedEvent;
    use tauri::test::{mock_builder, MockRuntime};
    use tauri::{Manager, WindowEvent};

    use crate::open_queue::OpenQueue;
    use crate::test_support::{heard, temp_dir, window};
    use crate::windows::{self, FocusOrder, PathRegistry};

    // Hosted CI runners are slower than this machine.
    const WAIT: Duration = Duration::from_secs(5);
    // Only a bound on a test that hangs.
    const STUCK: Duration = Duration::from_secs(30);

    type Log = Arc<Mutex<Vec<String>>>;
    type Heard = Receiver<(String, FolderSignal)>;

    struct Sent(Mutex<Sender<(String, FolderSignal)>>);

    impl FolderSink for Sent {
        fn send(&self, label: &str, signal: FolderSignal) {
            let _ = lock(&self.0).send((label.to_owned(), signal));
        }
    }

    /// Stands in for an OS watch; logs when it is dropped.
    struct FakeWatch {
        root: String,
        log: Log,
    }

    impl OsWatch for FakeWatch {
        fn close(&mut self) {
            lock(&self.log).push(format!("closed {}", self.root));
        }
    }

    impl Drop for FakeWatch {
        fn drop(&mut self) {
            lock(&self.log).push(format!("dropped {}", self.root));
        }
    }

    /// A fake start: a root holding `slow` waits for `release`, one holding `full` hits the
    /// watch limit, one holding `broken` fails otherwise. Each start is logged, and its event
    /// handler kept by root, so a test can hand it events.
    struct Fake {
        log: Log,
        release: Sender<()>,
        handlers: Arc<Mutex<HashMap<String, Handler>>>,
    }

    impl Fake {
        fn handle(&self, root: &Path, result: DebounceEventResult) {
            let root = path_str(root);
            let mut handler = lock(&self.handlers)
                .remove(&root)
                .expect("a handler for the root");
            handler(result);
            lock(&self.handlers).insert(root, handler);
        }
    }

    fn fake_start() -> (Start, Fake) {
        let log: Log = Arc::default();
        let handlers: Arc<Mutex<HashMap<String, Handler>>> = Arc::default();
        let (release, held) = mpsc::channel::<()>();
        let held = Mutex::new(held);
        let starts = Arc::clone(&log);
        let kept = Arc::clone(&handlers);
        let start: Start = Arc::new(move |root: &Path, handler: Handler| {
            let root = root.to_string_lossy().into_owned();
            lock(&starts).push(format!("started {root}"));
            lock(&kept).insert(root.clone(), handler);
            if root.contains("slow") {
                lock(&held)
                    .recv_timeout(STUCK)
                    .expect("the test released the set-up");
            }
            let failure = if root.contains("full") {
                Some(notify::Error::new(notify::ErrorKind::MaxFilesWatch))
            } else if root.contains("broken") {
                Some(notify::Error::generic("the disk said no"))
            } else {
                None
            };
            if let Some(err) = failure {
                lock(&starts).push(format!("failed {root}"));
                return Err(err);
            }
            let fake = FakeWatch {
                root,
                log: Arc::clone(&starts),
            };
            Ok(Box::new(fake) as Box<dyn OsWatch>)
        });
        (
            start,
            Fake {
                log,
                release,
                handlers,
            },
        )
    }

    fn event(kind: EventKind, path: &Path) -> DebouncedEvent {
        let event = notify::Event::new(kind).add_path(path.to_path_buf());
        DebouncedEvent::new(event, Instant::now())
    }

    fn no_signal(heard: &Heard) {
        if let Ok(signal) = heard.recv_timeout(Duration::from_millis(300)) {
            panic!("expected nothing, got {signal:?}");
        }
    }

    fn real_start() -> Start {
        Arc::new(start_os_watch)
    }

    fn app(start: Start) -> (tauri::App<MockRuntime>, Heard) {
        let app = mock_builder()
            .manage(PathRegistry::default())
            .manage(FocusOrder::default())
            .manage(Mutex::new(OpenQueue::default()))
            .build(crate::test_support::mock_context())
            .unwrap();
        let (send, heard) = mpsc::channel();
        app.manage(FolderWatches::new(Sent(Mutex::new(send)), start));
        (app, heard)
    }

    fn watch(app: &tauri::App<MockRuntime>, label: &str, root: &str) {
        let window = app.get_webview_window(label).unwrap().as_ref().window();
        watch_folder(window, app.state(), root.to_owned()).unwrap();
    }

    fn unwatch(app: &tauri::App<MockRuntime>, label: &str) {
        let window = app.get_webview_window(label).unwrap().as_ref().window();
        unwatch_folder(window, app.state());
    }

    /// The window's entry as (root, watching).
    fn entry(app: &tauri::App<MockRuntime>, label: &str) -> Option<(String, bool)> {
        let watches = app.state::<FolderWatches>();
        let entries = lock(&watches.entries);
        entries.get(label).map(|e| (e.root.clone(), e.watching()))
    }

    fn wait_until(what: &str, mut done: impl FnMut() -> bool) {
        let started = Instant::now();
        while !done() {
            assert!(started.elapsed() < WAIT, "timed out waiting until {what}");
            thread::sleep(Duration::from_millis(10));
        }
    }

    fn logged(log: &Log, line: &str) -> bool {
        lock(log).iter().any(|l| l == line)
    }

    fn path_str(path: &Path) -> String {
        path.to_str().unwrap().to_owned()
    }

    /// Watches `root` for `label` and waits until the OS watch is on.
    fn watch_now(app: &tauri::App<MockRuntime>, label: &str, root: &Path) {
        watch(app, label, &path_str(root));
        wait_until("the watch is on", || {
            entry(app, label).is_some_and(|(_, watching)| watching)
        });
    }

    // FSEvents can report changes made just before a watch starts. Once another watch has
    // seen a later write, a new one will not (as in watch.rs). The mark's name is skipped,
    // so a late report of it is dropped too.
    fn settle(dir: &Path) {
        let (seen, heard) = mpsc::channel();
        let mut probe = notify::recommended_watcher(seen).unwrap();
        probe.watch(dir, RecursiveMode::Recursive).unwrap();
        fs::write(dir.join(".mark"), "").unwrap();
        let is_mark = |event: notify::Result<notify::Event>| {
            event.unwrap().paths.iter().any(|p| p.ends_with(".mark"))
        };
        while !is_mark(heard.recv_timeout(WAIT).expect("the probe saw the mark")) {}
    }

    /// Every change sent until one names `last`.
    fn changes_until(heard: &Heard, last: &Path) -> Vec<(String, FolderChange)> {
        let last = path_str(last);
        let started = Instant::now();
        let mut changes = Vec::new();
        loop {
            let left = WAIT.saturating_sub(started.elapsed());
            match heard.recv_timeout(left) {
                Ok((label, FolderSignal::Changed(change))) => {
                    let done = change.paths.contains(&last);
                    changes.push((label, change));
                    if done {
                        return changes;
                    }
                }
                Ok((_, other)) => panic!("expected a change, got {other:?}"),
                Err(_) => panic!("no change naming {last} within {WAIT:?}; heard {changes:?}"),
            }
        }
    }

    fn remove(dir: &Path) {
        let _ = fs::remove_dir_all(dir);
    }

    // Comments and strings out, so neither can pass the source check below.
    fn strip_comments(source: &str) -> String {
        let mut out = String::new();
        let mut chars = source.chars().peekable();
        while let Some(c) = chars.next() {
            match (c, chars.peek()) {
                ('/', Some('/')) => while chars.next_if(|&c| c != '\n').is_some() {},
                ('/', Some('*')) => {
                    chars.next();
                    let mut last = ' ';
                    for c in chars.by_ref() {
                        if last == '*' && c == '/' {
                            break;
                        }
                        last = c;
                    }
                }
                ('"', _) => {
                    out.push('"');
                    while let Some(c) = chars.next() {
                        if c == '\\' {
                            chars.next();
                        } else if c == '"' {
                            break;
                        }
                    }
                    out.push('"');
                }
                _ => out.push(c),
            }
        }
        out
    }

    /// What `open` encloses, from the first `open` at or after `from`, nesting counted.
    fn enclosed(code: &str, from: usize, open: char, close: char) -> &str {
        let start = from + code[from..].find(open).unwrap() + 1;
        let mut depth = 1;
        for (i, c) in code[start..].char_indices() {
            if c == open {
                depth += 1;
            } else if c == close {
                depth -= 1;
                if depth == 0 {
                    return &code[start..start + i];
                }
            }
        }
        panic!("no closing {close}");
    }

    // NoCache and the symlink rule have no effect a macOS test can see (FSEvents never
    // follows symlinks), so the source pins them.
    #[test]
    fn the_watch_uses_no_file_id_cache_follows_no_symlinks_and_sets_up_off_the_calling_thread() {
        let source = include_str!("folder_watch.rs").replace("\r\n", "\n");
        let code = source
            .split(concat!("#[cfg(test)]", "\nmod tests"))
            .next()
            .unwrap();
        let code = strip_comments(code);

        let call = code
            .find(concat!("new_debouncer_opt", "::<"))
            .or_else(|| code.find(concat!("new_debouncer_opt", "(")))
            .expect("a new_debouncer_opt call");
        let after = &code[call..];
        // A turbofish comes before the arguments.
        let skip = if after.starts_with(concat!("new_debouncer_opt", "::<")) {
            enclosed(after, 0, '<', '>').len() + 2
        } else {
            0
        };
        let args = enclosed(after, skip, '(', ')');
        assert!(args.contains("NoCache"), "{args}");
        assert!(
            args.contains(concat!("with_follow_symlinks", "(false)")),
            "{args}"
        );
        // ALL adds access events: on Linux, listing a folder would report it changed (Ruling 88).
        assert!(args.contains(concat!("EventKindMask", "::CORE")), "{args}");

        // watch_folder hands the set-up to FolderWatches::watch, which runs it off the thread.
        let command = code
            .find(concat!("fn ", "watch_folder"))
            .expect("watch_folder");
        let body = enclosed(&code, command, '{', '}');
        assert!(body.contains(concat!("watches.watch", "(")), "{body}");
        let watch = code.find(concat!("fn ", "watch(")).expect("FolderWatches::watch");
        let body = enclosed(&code, watch, '{', '}');
        assert!(body.contains(concat!("spawn_blocking", "(")), "{body}");
    }

    #[test]
    fn a_change_is_sent_with_camel_case_names_to_its_window_only() {
        let app = mock_builder()
            .build(crate::test_support::mock_context())
            .unwrap();
        let main = window(&app, "main");
        let w1 = window(&app, "w-1");
        let changed_in_main = heard(&main, FOLDER_CHANGED);
        let changed_in_w1 = heard(&w1, FOLDER_CHANGED);
        let failed_in_w1 = heard(&w1, FOLDER_WATCH_FAILED);
        let change = FolderChange {
            root: "/notes".to_owned(),
            paths: vec!["/notes/a.md".to_owned()],
            rescan: false,
            root_gone: true,
        };
        let failure = FolderWatchFailed {
            root: "/notes".to_owned(),
            error: watch_error(&notify::Error::new(notify::ErrorKind::MaxFilesWatch)),
        };

        FolderSink::send(app.handle(), "w-1", FolderSignal::Changed(change));
        FolderSink::send(app.handle(), "w-1", FolderSignal::Failed(failure.clone()));

        assert_eq!(
            *changed_in_w1.lock().unwrap(),
            [r#"{"root":"/notes","paths":["/notes/a.md"],"rescan":false,"rootGone":true}"#]
        );
        assert_eq!(
            *failed_in_w1.lock().unwrap(),
            [serde_json::to_string(&failure).unwrap()]
        );
        assert!(changed_in_main.lock().unwrap().is_empty());
    }

    #[test]
    fn over_500_paths_ask_for_a_rescan_and_send_500_at_most() {
        let root = temp_dir("folder-watch");
        let paths = |n: usize| (0..n).map(|i| root.join(format!("{i}.md"))).collect();

        let full = change_for(&root, paths(500), false).unwrap();
        let over = change_for(&root, paths(501), false).unwrap();

        assert_eq!((full.paths.len(), full.rescan), (500, false));
        assert!(over.rescan);
        assert!(over.paths.len() <= 500, "{}", over.paths.len());
        remove(&root);
    }

    #[test]
    fn a_rescan_is_sent_even_with_no_paths() {
        let root = temp_dir("folder-watch");

        let change = change_for(&root, Vec::new(), true).unwrap();

        assert_eq!(change.root, path_str(&root));
        assert!(change.rescan && change.paths.is_empty() && !change.root_gone);
        remove(&root);
    }

    #[test]
    fn a_deleted_root_is_reported_gone() {
        let root = temp_dir("folder-watch");
        let before = change_for(&root, vec![root.clone()], false).unwrap();
        fs::remove_dir_all(&root).unwrap();

        let after = change_for(&root, vec![root.clone()], false).unwrap();

        assert!(!before.root_gone);
        assert!(after.root_gone);
    }

    // A root inside a dot-folder, such as ~/.config/notes, still reports its own changes.
    #[test]
    fn skipped_names_count_only_below_the_root() {
        let base = temp_dir("folder-watch");
        let root = base.join(".config").join("notes");
        fs::create_dir_all(&root).unwrap();
        let kept = root.join("sub").join("a.md");
        let paths = vec![
            kept.clone(),
            root.join(".git").join("x"),
            root.join("node_modules").join("y.md"),
            root.join("sub").join(".hidden.md"),
            kept.clone(),
        ];

        let change = change_for(&root, paths, false).unwrap();
        let only_skipped = change_for(&root, vec![root.join(".git").join("x")], false);

        assert_eq!(change.paths, [path_str(&kept)]);
        assert_eq!(only_skipped, None);
        remove(&base);
    }

    #[test]
    fn the_watch_limit_and_other_errors_have_their_own_words() {
        let limit = watch_error(&notify::Error::new(notify::ErrorKind::MaxFilesWatch));
        let other = watch_error(&notify::Error::generic("the disk said no"));

        assert_eq!(limit.code, "folders.watchLimit");
        assert!(limit.args.is_empty());
        assert_eq!(other.code, "folders.watchFailed");
        assert_eq!(other.args["reason"], "the disk said no");
    }

    #[test]
    fn watch_folder_returns_before_its_set_up_ends() {
        let (start, fake) = fake_start();
        let (app, _heard) = app(start);
        let main = window(&app, "main");

        let (done, returned) = mpsc::channel();
        thread::spawn(move || {
            let watches = main.state::<FolderWatches>();
            watch_folder(main.clone(), watches, "/notes/slow".to_owned()).unwrap();
            let _ = done.send(());
        });

        returned
            .recv_timeout(STUCK)
            .expect("watch_folder returned while its set-up was held");
        fake.release.send(()).unwrap();
        wait_until("the set-up finished", || {
            entry(&app, "main") == Some(("/notes/slow".to_owned(), true))
        });
    }

    #[test]
    fn a_network_root_starts_no_watch_and_sends_nothing() {
        let (start, fake) = fake_start();
        let (app, heard) = app(start);
        window(&app, "main");

        watch(&app, "main", "//server/share");

        thread::sleep(Duration::from_millis(200));
        assert!(lock(&fake.log).is_empty(), "{:?}", lock(&fake.log));
        assert_eq!(
            entry(&app, "main"),
            Some(("//server/share".to_owned(), false))
        );
        assert!(heard.try_recv().is_err());
    }

    #[test]
    fn a_watch_that_fails_to_start_is_reported_and_keeps_its_entry_unwatched() {
        let (start, _fake) = fake_start();
        let (app, heard) = app(start);
        window(&app, "main");
        window(&app, "w-1");

        watch(&app, "main", "/big/full");
        watch(&app, "w-1", "/notes/broken");

        let mut failures = [
            heard.recv_timeout(WAIT).unwrap(),
            heard.recv_timeout(WAIT).unwrap(),
        ];
        failures.sort_by(|a, b| a.0.cmp(&b.0));
        let [(main, in_main), (w1, in_w1)] = failures;
        assert_eq!(main, "main");
        assert_eq!(
            in_main,
            FolderSignal::Failed(FolderWatchFailed {
                root: "/big/full".to_owned(),
                error: watch_error(&notify::Error::new(notify::ErrorKind::MaxFilesWatch)),
            })
        );
        assert_eq!(w1, "w-1");
        let FolderSignal::Failed(failure) = in_w1 else {
            panic!("expected a failure, got {in_w1:?}");
        };
        assert_eq!(
            (failure.root.as_str(), failure.error.code),
            ("/notes/broken", "folders.watchFailed")
        );
        assert_eq!(entry(&app, "main"), Some(("/big/full".to_owned(), false)));
        assert_eq!(
            entry(&app, "w-1"),
            Some(("/notes/broken".to_owned(), false))
        );
    }

    #[test]
    fn watching_twice_keeps_one_watch() {
        let (start, fake) = fake_start();
        let (app, _heard) = app(start);
        window(&app, "main");

        watch(&app, "main", "/a");
        wait_until("a is watched", || {
            entry(&app, "main") == Some(("/a".to_owned(), true))
        });
        watch(&app, "main", "/b");

        wait_until("b is watched", || {
            entry(&app, "main") == Some(("/b".to_owned(), true))
        });
        wait_until("a's watch is dropped", || logged(&fake.log, "dropped /a"));
        assert_eq!(lock(&app.state::<FolderWatches>().entries).len(), 1);
    }

    #[test]
    fn unwatch_folder_and_closing_the_window_drop_the_watch() {
        let (start, fake) = fake_start();
        let (app, _heard) = app(start);
        window(&app, "main");
        let w1 = window(&app, "w-1");
        watch(&app, "main", "/a");
        watch(&app, "w-1", "/b");
        wait_until("both are watched", || {
            entry(&app, "main").is_some_and(|(_, on)| on)
                && entry(&app, "w-1").is_some_and(|(_, on)| on)
        });

        unwatch(&app, "main");
        windows::on_doc_window_event(&w1, &WindowEvent::Destroyed);

        assert_eq!(entry(&app, "main"), None);
        assert_eq!(entry(&app, "w-1"), None);
        wait_until("both watches are dropped", || {
            logged(&fake.log, "dropped /a") && logged(&fake.log, "dropped /b")
        });
    }

    // Ruling 85: a set-up that ends after something newer installs nothing.
    #[test]
    fn a_set_up_overtaken_by_a_newer_watch_installs_nothing() {
        let (start, fake) = fake_start();
        let (app, _heard) = app(start);
        window(&app, "main");

        watch(&app, "main", "/a/slow");
        wait_until("the slow set-up began", || {
            logged(&fake.log, "started /a/slow")
        });
        watch(&app, "main", "/b");
        wait_until("b is watched", || {
            entry(&app, "main") == Some(("/b".to_owned(), true))
        });
        fake.release.send(()).unwrap();

        wait_until("the late watch is dropped", || {
            logged(&fake.log, "dropped /a/slow")
        });
        assert_eq!(entry(&app, "main"), Some(("/b".to_owned(), true)));
        assert!(!logged(&fake.log, "dropped /b"));
    }

    #[test]
    fn a_set_up_overtaken_by_unwatch_folder_installs_nothing() {
        let (start, fake) = fake_start();
        let (app, _heard) = app(start);
        window(&app, "main");

        watch(&app, "main", "/a/slow");
        wait_until("the slow set-up began", || {
            logged(&fake.log, "started /a/slow")
        });
        unwatch(&app, "main");
        fake.release.send(()).unwrap();

        wait_until("the late watch is dropped", || {
            logged(&fake.log, "dropped /a/slow")
        });
        assert_eq!(entry(&app, "main"), None);
    }

    #[test]
    fn a_set_up_overtaken_by_the_window_closing_installs_nothing() {
        let (start, fake) = fake_start();
        let (app, _heard) = app(start);
        let main = window(&app, "main");

        watch(&app, "main", "/a/slow");
        wait_until("the slow set-up began", || {
            logged(&fake.log, "started /a/slow")
        });
        windows::on_doc_window_event(&main, &WindowEvent::Destroyed);
        fake.release.send(()).unwrap();

        wait_until("the late watch is dropped", || {
            logged(&fake.log, "dropped /a/slow")
        });
        assert_eq!(entry(&app, "main"), None);
    }

    #[test]
    fn a_new_file_in_a_sub_folder_is_sent() {
        let root = temp_dir("folder-watch");
        fs::create_dir_all(root.join("sub")).unwrap();
        settle(&root);
        let (app, heard) = app(real_start());
        window(&app, "main");
        watch_now(&app, "main", &root);

        let new = root.join("sub").join("new.md");
        fs::write(&new, "# new\n").unwrap();

        let changes = changes_until(&heard, &new);
        let (label, change) = changes.last().unwrap();
        assert_eq!(label, "main");
        assert_eq!(change.root, path_str(&root));
        remove(&root);
    }

    #[test]
    fn changes_under_skipped_names_send_nothing() {
        let root = temp_dir("folder-watch");
        for dir in [".git", "node_modules", "sub"] {
            fs::create_dir_all(root.join(dir)).unwrap();
        }
        settle(&root);
        let (app, heard) = app(real_start());
        window(&app, "main");
        watch_now(&app, "main", &root);

        fs::write(root.join(".git").join("x"), "x").unwrap();
        fs::write(root.join("node_modules").join("y.md"), "y").unwrap();
        // Written last: once it is heard, anything sent for the two above has been too.
        let last = root.join("sub").join("last.md");
        fs::write(&last, "z").unwrap();

        let sent: Vec<String> = changes_until(&heard, &last)
            .into_iter()
            .flat_map(|(_, change)| change.paths)
            .collect();
        let skipped: Vec<&String> = sent
            .iter()
            .filter(|p| p.contains(".git") || p.contains("node_modules"))
            .collect();
        assert!(skipped.is_empty(), "{skipped:?}");
        remove(&root);
    }

    #[cfg(unix)]
    #[test]
    fn a_change_inside_a_symlinked_folder_s_target_sends_nothing() {
        let root = temp_dir("folder-watch");
        let outside = temp_dir("folder-watch-outside");
        fs::create_dir_all(root.join("sub")).unwrap();
        std::os::unix::fs::symlink(&outside, root.join("link")).unwrap();
        settle(&root);
        let (app, heard) = app(real_start());
        window(&app, "main");
        watch_now(&app, "main", &root);

        fs::write(outside.join("o.md"), "o").unwrap();
        let last = root.join("sub").join("last.md");
        fs::write(&last, "z").unwrap();

        let sent: Vec<String> = changes_until(&heard, &last)
            .into_iter()
            .flat_map(|(_, change)| change.paths)
            .collect();
        let followed: Vec<&String> = sent.iter().filter(|p| p.ends_with("o.md")).collect();
        assert!(followed.is_empty(), "{followed:?}");
        remove(&root);
        remove(&outside);
    }

    #[test]
    fn two_windows_on_one_folder_each_get_their_own_events() {
        let root = temp_dir("folder-watch");
        settle(&root);
        let (app, heard) = app(real_start());
        window(&app, "main");
        window(&app, "w-1");
        watch_now(&app, "main", &root);
        watch_now(&app, "w-1", &root);

        let new = root.join("new.md");
        fs::write(&new, "# new\n").unwrap();

        let mut labels: Vec<String> = Vec::new();
        let started = Instant::now();
        while labels.len() < 2 {
            let left = WAIT.saturating_sub(started.elapsed());
            let (label, signal) = heard.recv_timeout(left).expect("a change for each window");
            if let FolderSignal::Changed(change) = signal {
                if change.paths.contains(&path_str(&new)) && !labels.contains(&label) {
                    labels.push(label);
                }
            }
        }
        labels.sort();
        assert_eq!(labels, ["main", "w-1"]);
        remove(&root);
    }

    // Spec item 9 follows adds, removes and renames; a listing shows no content (Ruling 90).
    #[test]
    fn content_only_changes_send_nothing() {
        let root = temp_dir("folder-watch");
        let (start, fake) = fake_start();
        let (app, heard) = app(start);
        window(&app, "main");
        watch_now(&app, "main", &root);
        let (a, b, c) = (root.join("a.md"), root.join("b.md"), root.join("c.md"));

        fake.handle(
            &root,
            Ok(vec![
                event(EventKind::Modify(ModifyKind::Data(DataChange::Content)), &a),
                event(
                    EventKind::Modify(ModifyKind::Metadata(MetadataKind::Any)),
                    &a,
                ),
                event(EventKind::Access(AccessKind::Any), &root),
            ]),
        );
        no_signal(&heard);
        fake.handle(
            &root,
            Ok(vec![
                event(EventKind::Create(CreateKind::File), &a),
                event(EventKind::Modify(ModifyKind::Name(RenameMode::Any)), &b),
                event(EventKind::Remove(RemoveKind::Any), &c),
            ]),
        );

        let (label, signal) = heard
            .recv_timeout(WAIT)
            .expect("the add, rename and delete");
        let FolderSignal::Changed(change) = signal else {
            panic!("expected a change, got {signal:?}");
        };
        assert_eq!(label, "main");
        assert_eq!(change.paths, [path_str(&a), path_str(&b), path_str(&c)]);
        remove(&root);
    }

    // An inotify queue overflow arrives as a Rescan flag with no paths.
    #[test]
    fn a_rescan_flag_asks_for_a_rescan() {
        let root = temp_dir("folder-watch");
        let (start, fake) = fake_start();
        let (app, heard) = app(start);
        window(&app, "main");
        watch_now(&app, "main", &root);

        let overflow = notify::Event::new(EventKind::Other).set_flag(Flag::Rescan);
        fake.handle(
            &root,
            Ok(vec![DebouncedEvent::new(overflow, Instant::now())]),
        );

        let (_, signal) = heard.recv_timeout(WAIT).expect("a rescan");
        let FolderSignal::Changed(change) = signal else {
            panic!("expected a change, got {signal:?}");
        };
        assert!(change.rescan && change.paths.is_empty(), "{change:?}");
        remove(&root);
    }

    #[test]
    fn a_replaced_watch_sends_nothing_more() {
        let (a, b) = (temp_dir("folder-watch"), temp_dir("folder-watch"));
        let (start, fake) = fake_start();
        let (app, heard) = app(start);
        window(&app, "main");
        watch_now(&app, "main", &a);
        watch_now(&app, "main", &b);

        fake.handle(
            &a,
            Ok(vec![event(
                EventKind::Create(CreateKind::File),
                &a.join("x.md"),
            )]),
        );

        no_signal(&heard);
        remove(&a);
        remove(&b);
    }

    #[test]
    fn a_watch_that_fails_later_says_so_once_and_stops_watching() {
        let root = temp_dir("folder-watch");
        let (start, fake) = fake_start();
        let (app, heard) = app(start);
        window(&app, "main");
        watch_now(&app, "main", &root);

        fake.handle(
            &root,
            Err(vec![notify::Error::generic("the share went away")]),
        );
        fake.handle(&root, Err(vec![notify::Error::generic("still gone")]));

        let (_, signal) = heard.recv_timeout(WAIT).expect("a failure");
        let FolderSignal::Failed(failure) = signal else {
            panic!("expected a failure, got {signal:?}");
        };
        assert_eq!(failure.error.code, "folders.watchFailed");
        assert_eq!(failure.error.args["reason"], "the share went away");
        no_signal(&heard);
        assert_eq!(entry(&app, "main"), Some((path_str(&root), false)));
        wait_until("the failed watch is dropped", || {
            logged(&fake.log, &format!("dropped {}", path_str(&root)))
        });
        remove(&root);
    }

    // On Windows the error can come before the removal events, which the stop then loses.
    #[test]
    fn a_watch_error_after_the_root_was_deleted_reports_it_gone() {
        let root = temp_dir("folder-watch");
        let (start, fake) = fake_start();
        let (app, heard) = app(start);
        window(&app, "main");
        watch_now(&app, "main", &root);
        remove(&root);

        fake.handle(
            &root,
            Err(vec![notify::Error::generic("Access is denied.")]),
        );

        let (_, signal) = heard.recv_timeout(WAIT).expect("a signal");
        let FolderSignal::Changed(change) = signal else {
            panic!("expected the root reported gone, got {signal:?}");
        };
        assert_eq!(change.root, path_str(&root));
        assert!(change.root_gone);
        no_signal(&heard);
        wait_until("the dead watch is dropped", || {
            logged(&fake.log, &format!("dropped {}", path_str(&root)))
        });
    }

    #[test]
    fn a_set_up_that_fails_after_it_was_overtaken_sends_nothing() {
        let b = temp_dir("folder-watch");
        let (start, fake) = fake_start();
        let (app, heard) = app(start);
        window(&app, "main");

        watch(&app, "main", "/a/slow-broken");
        wait_until("the slow set-up began", || {
            logged(&fake.log, "started /a/slow-broken")
        });
        watch_now(&app, "main", &b);
        fake.release.send(()).unwrap();

        wait_until("the late set-up failed", || {
            logged(&fake.log, "failed /a/slow-broken")
        });
        no_signal(&heard);
        remove(&b);
    }

    #[test]
    fn a_set_up_overtaken_before_it_began_starts_no_watch() {
        let (start, fake) = fake_start();
        let (send, _heard) = mpsc::channel();
        let watches = FolderWatches::new(Sent(Mutex::new(send)), start);

        let first = watches.begin("main", "/a".to_owned()).unwrap();
        watches.begin("main", "/b".to_owned()).unwrap().run();
        first.run();

        assert_eq!(*lock(&fake.log), ["started /b"]);
    }

    #[test]
    fn deleting_the_watched_root_reports_it_gone() {
        let root = temp_dir("folder-watch");
        fs::create_dir_all(root.join("sub")).unwrap();
        fs::write(root.join("sub").join("a.md"), "a").unwrap();
        settle(&root);
        let (app, heard) = app(real_start());
        window(&app, "main");
        watch_now(&app, "main", &root);

        fs::remove_dir_all(&root).unwrap();

        let started = Instant::now();
        loop {
            let left = WAIT.saturating_sub(started.elapsed());
            match heard.recv_timeout(left) {
                Ok((_, FolderSignal::Changed(change))) if change.root_gone => break,
                Ok(_) => {}
                Err(_) => panic!("no root_gone within {WAIT:?}"),
            }
        }
    }

    fn joined(base: &str, rest: &str) -> String {
        Path::new(base).join(rest).to_string_lossy().into_owned()
    }

    fn moved(from: &str, to: &str) -> [PathMove; 1] {
        [PathMove {
            from: from.to_owned(),
            to: to.to_owned(),
        }]
    }

    #[test]
    fn a_release_drops_each_watch_at_or_under_the_path_before_it_returns() {
        let (start, fake) = fake_start();
        let (app, _heard) = app(start);
        for label in ["main", "w-1", "w-2", "w-3"] {
            window(&app, label);
        }
        let inner = joined("/n/docs", "inner");
        watch_now(&app, "main", Path::new("/n/docs"));
        watch_now(&app, "w-1", Path::new(&inner));
        watch_now(&app, "w-2", Path::new("/n"));
        watch_now(&app, "w-3", Path::new("/n/docs2"));

        let mut released = app
            .state::<FolderWatches>()
            .release_under(Path::new("/n/docs"));
        released.sort();

        assert_eq!(
            released,
            [
                ("main".to_owned(), PathBuf::from("/n/docs")),
                ("w-1".to_owned(), PathBuf::from(&inner)),
            ]
        );
        // On the calling thread, so no handle is left open when the rename runs.
        assert!(logged(&fake.log, "dropped /n/docs"));
        assert!(logged(&fake.log, &format!("dropped {inner}")));
        assert_eq!(entry(&app, "main"), Some(("/n/docs".to_owned(), false)));
        assert_eq!(entry(&app, "w-2"), Some(("/n".to_owned(), true)));
        assert_eq!(entry(&app, "w-3"), Some(("/n/docs2".to_owned(), true)));
    }

    #[test]
    fn a_release_stops_a_set_up_still_under_way_so_it_installs_nothing() {
        let (start, fake) = fake_start();
        let (app, _heard) = app(start);
        window(&app, "main");
        watch(&app, "main", "/n/slow");
        wait_until("the set-up began", || logged(&fake.log, "started /n/slow"));

        let released = app.state::<FolderWatches>().release_under(Path::new("/n"));
        fake.release.send(()).unwrap();

        wait_until("the overtaken set-up dropped its watch", || {
            logged(&fake.log, "dropped /n/slow")
        });
        assert_eq!(entry(&app, "main"), Some(("/n/slow".to_owned(), false)));
        assert_eq!(released, [("main".to_owned(), PathBuf::from("/n/slow"))]);
    }

    #[test]
    fn a_restore_watches_each_released_window_again_at_its_new_root() {
        let (start, fake) = fake_start();
        let (app, _heard) = app(start);
        window(&app, "main");
        window(&app, "w-1");
        watch_now(&app, "main", Path::new("/n/docs"));
        watch_now(&app, "w-1", Path::new(&joined("/n/docs", "inner")));
        let watches = app.state::<FolderWatches>();

        let released = watches.release_under(Path::new("/n/docs"));
        watches.restore(released, &moved("/n/docs", "/n/old"));

        let inner = joined("/n/old", "inner");
        wait_until("both watch again at the new roots", || {
            entry(&app, "main") == Some(("/n/old".to_owned(), true))
                && entry(&app, "w-1") == Some((inner.clone(), true))
        });
        assert!(logged(&fake.log, "started /n/old"));
    }

    #[test]
    fn a_restore_passes_over_a_window_that_opened_another_folder_or_closed_its_own() {
        let (start, fake) = fake_start();
        let (app, _heard) = app(start);
        for label in ["main", "w-1", "w-2"] {
            window(&app, label);
        }
        watch_now(&app, "main", Path::new("/n/docs"));
        watch_now(&app, "w-1", Path::new(&joined("/n/docs", "a")));
        watch_now(&app, "w-2", Path::new(&joined("/n/docs", "b")));
        let watches = app.state::<FolderWatches>();

        let released = watches.release_under(Path::new("/n/docs"));
        watch_now(&app, "main", Path::new("/m/else"));
        unwatch(&app, "w-1");
        watches.restore(released, &moved("/n/docs", "/n/old"));

        let b = joined("/n/old", "b");
        wait_until("w-2 watches at its new root", || {
            entry(&app, "w-2") == Some((b.clone(), true))
        });
        assert_eq!(entry(&app, "main"), Some(("/m/else".to_owned(), true)));
        assert_eq!(entry(&app, "w-1"), None);
        assert!(!logged(&fake.log, "started /n/old"));
        assert!(!logged(&fake.log, &format!("started {}", joined("/n/old", "a"))));
    }

    #[test]
    fn labels_under_names_each_window_whose_folder_is_inside_watched_or_not() {
        let (start, _fake) = fake_start();
        let (app, heard) = app(start);
        for label in ["main", "w-1", "w-2", "w-3"] {
            window(&app, label);
        }
        watch(&app, "main", &joined("/n/docs", "broken"));
        let (label, signal) = heard.recv_timeout(WAIT).expect("the failure");
        assert!(matches!((label.as_str(), signal), ("main", FolderSignal::Failed(_))));
        watch_now(&app, "w-1", Path::new("/n/docs"));
        watch_now(&app, "w-2", Path::new("/n"));
        watch_now(&app, "w-3", Path::new("/n/docs2"));

        let mut labels = app
            .state::<FolderWatches>()
            .labels_under(Path::new("/n/docs"));
        labels.sort();

        assert_eq!(labels, ["main", "w-1"]);
    }

    #[test]
    fn a_release_closes_each_watch_before_dropping_it() {
        let (start, fake) = fake_start();
        let (app, _heard) = app(start);
        window(&app, "main");
        watch_now(&app, "main", Path::new("/n/docs"));

        app.state::<FolderWatches>()
            .release_under(Path::new("/n/docs"));

        // Dropping a notify watch on Windows closes its handle later, on notify's thread.
        let log = lock(&fake.log).clone();
        let at = |line: &str| log.iter().position(|l| l == line);
        let (closed, dropped) = (at("closed /n/docs"), at("dropped /n/docs"));
        assert!(closed.is_some() && closed < dropped, "{log:?}");
    }
}
