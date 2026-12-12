use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::{Mutex, MutexGuard};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, Runtime, State, WebviewWindow, Window, WindowEvent};

use crate::folder_watch::FolderWatches;
use crate::folders::{follow, PathMove};
use crate::open_queue::{self, OpenQueue};
use crate::watch::Watcher;
use crate::SETTINGS;

/// Sent to the window that owns a path when another window tries to open it.
pub const REVEAL_DOC: &str = "lintel://reveal-doc";
/// Sent to the document window that should build the app menu once its owner has closed.
pub const MENU_CLAIM: &str = "lintel://menu-claim";

#[derive(Clone, Serialize)]
pub struct RevealDocEvent {
    pub path: String,
}

/// Which window has each open file, so a file is never open in two places (spec), and the
/// hand-overs of docs between windows that are not yet decided.
#[derive(Default)]
pub struct PathRegistry(Mutex<Claims>);

#[derive(Default)]
struct Claims {
    /// Normalised path to window label.
    paths: HashMap<String, String>,
    handoffs: HashMap<u64, Handoff>,
    next_handoff: u64,
    /// The window each completed hand-over went to, oldest first.
    adopters: Vec<String>,
    /// (label, path) for each claim a rename moved away, so a save that read the path before
    /// the window heard of the move is refused (Ruling 114).
    moved_away: HashSet<(String, String)>,
}

/// Where hand-overs stand app-wide, for a quit round (Ruling 235).
#[derive(Debug, PartialEq, serde::Serialize)]
pub struct HandoffStatus {
    /// Hand-overs not yet decided.
    pending: usize,
    /// Hand-overs completed so far; pass it back as `since` next time.
    completed: usize,
    /// Windows that took in a doc after `since`, each once.
    adopters: Vec<String>,
}

struct Handoff {
    from: String,
    to: String,
    path: Option<String>,
    /// Set when one of the two windows has closed: only the other may then decide it.
    left_to: Option<String>,
}

impl Handoff {
    fn may_decide(&self, label: &str) -> bool {
        self.left_to
            .as_deref()
            .is_none_or(|survivor| survivor == label)
    }
}

impl PathRegistry {
    /// The label of another window that owns `path`, or None once `label` owns it.
    pub(crate) fn claim(&self, label: &str, path: &str) -> Option<String> {
        let mut claims = self.claims();
        match claims.paths.get(path) {
            Some(owner) if owner != label => Some(owner.clone()),
            _ => {
                claims.paths.insert(path.to_owned(), label.to_owned());
                claims.moved_away.remove(&(label.to_owned(), path.to_owned()));
                None
            }
        }
    }

    // A late release from the window a doc moved out of must not drop the new owner's claim.
    fn release(&self, label: &str, path: &str) {
        let paths = &mut self.claims().paths;
        if paths.get(path).is_some_and(|owner| owner == label) {
            paths.remove(path);
        }
    }

    // The path stays with `from` until the hand-over is decided.
    fn begin_handoff(&self, from: &str, to: &str, path: Option<String>) -> u64 {
        let mut claims = self.claims();
        claims.next_handoff += 1;
        let id = claims.next_handoff;
        let handoff = Handoff {
            from: from.to_owned(),
            to: to.to_owned(),
            path,
            left_to: None,
        };
        claims.handoffs.insert(id, handoff);
        id
    }

    /// True when `label` may take the doc in: the hand-over was to it and is not cancelled.
    fn complete_handoff(&self, label: &str, id: u64) -> bool {
        let mut claims = self.claims();
        if claims
            .handoffs
            .get(&id)
            .is_none_or(|h| h.to != label || !h.may_decide(label))
        {
            return false;
        }
        let Some(handoff) = claims.handoffs.remove(&id) else {
            return false;
        };
        claims.adopters.push(handoff.to.clone());
        if let Some(path) = handoff.path {
            // A third window may have the file if the opener closed meanwhile; it keeps it.
            let owner = claims.paths.get(&path);
            if owner.is_none_or(|owner| *owner == handoff.from) {
                claims.moved_away.remove(&(handoff.to.clone(), path.clone()));
                claims.paths.insert(path, handoff.to);
            }
        }
        true
    }

    fn status(&self, since: usize) -> HandoffStatus {
        let claims = self.claims();
        let mut adopters: Vec<String> = Vec::new();
        for label in claims.adopters.iter().skip(since) {
            if !adopters.contains(label) {
                adopters.push(label.clone());
            }
        }
        HandoffStatus {
            pending: claims.handoffs.len(),
            completed: claims.adopters.len(),
            adopters,
        }
    }

    /// True when `label` may keep the doc: the hand-over was from it and is not completed.
    fn cancel_handoff(&self, label: &str, id: u64) -> bool {
        let mut claims = self.claims();
        if claims
            .handoffs
            .get(&id)
            .is_none_or(|h| h.from != label || !h.may_decide(label))
        {
            return false;
        }
        claims.handoffs.remove(&id).is_some()
    }

    /// Drops a closed window's claims. Its pending hand-overs go to the other window, so
    /// the doc is not lost with it, and none is kept once both windows are gone (Ruling 217).
    pub fn drop_window(&self, label: &str) {
        let mut claims = self.claims();
        claims.paths.retain(|_, owner| owner != label);
        claims.moved_away.retain(|(owner, _)| owner != label);
        claims
            .handoffs
            .retain(|_, h| h.left_to.as_deref() != Some(label));
        for handoff in claims.handoffs.values_mut() {
            if handoff.left_to.is_some() {
                continue;
            }
            if handoff.from == label {
                handoff.left_to = Some(handoff.to.clone());
            } else if handoff.to == label {
                handoff.left_to = Some(handoff.from.clone());
            }
        }
    }

    /// Moves every claim, and every pending hand-over's path, that equals `from` or lies
    /// under it, to the same place under `to`. Returns each moved claim's window and move.
    pub(crate) fn move_under(&self, from: &Path, to: &Path) -> Vec<(String, PathMove)> {
        let new_path = |path: &str| {
            follow(Path::new(path), from, to).map(|p| p.to_string_lossy().into_owned())
        };
        let mut claims = self.claims();
        let moved: Vec<(String, String, String)> = claims
            .paths
            .iter()
            .filter_map(|(path, label)| Some((path.clone(), new_path(path)?, label.clone())))
            .collect();
        for (old, _, _) in &moved {
            claims.paths.remove(old);
        }
        let mut moves = Vec::new();
        for (old, new, label) in moved {
            claims.paths.insert(new.clone(), label.clone());
            // A rename back to an earlier name claims that name again (final review F1).
            claims.moved_away.remove(&(label.clone(), new.clone()));
            claims.moved_away.insert((label.clone(), old.clone()));
            moves.push((label, PathMove { from: old, to: new }));
        }
        // Else a hand-over decided after the move would claim the old path. The window it
        // goes to will own the doc, so it hears of the move too.
        for handoff in claims.handoffs.values_mut() {
            let Some(old) = handoff.path.clone() else {
                continue;
            };
            if let Some(new) = new_path(&old) {
                handoff.path = Some(new.clone());
                let told = (handoff.to.clone(), PathMove { from: old, to: new });
                if !moves.contains(&told) {
                    moves.push(told);
                }
            }
        }
        moves
    }

    pub(crate) fn claimed(&self) -> Vec<String> {
        self.claims().paths.keys().cloned().collect()
    }

    /// True when a rename moved `label`'s claim on `path` elsewhere, and `label` has not
    /// claimed `path` again since.
    pub(crate) fn moved_away(&self, label: &str, path: &str) -> bool {
        self.claims()
            .moved_away
            .contains(&(label.to_owned(), path.to_owned()))
    }

    #[cfg(test)]
    fn pending(&self) -> usize {
        self.claims().handoffs.len()
    }

    fn claims(&self) -> MutexGuard<'_, Claims> {
        self.0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

/// Claims `path` for the calling window, or shows it in the window that owns it and
/// returns that window's label. With `reveal` false the owner is only named, so a refused
/// export does not switch its tab (Ruling 322).
#[tauri::command]
pub fn claim_path<R: Runtime>(
    window: Window<R>,
    registry: State<'_, PathRegistry>,
    path: String,
    reveal: Option<bool>,
) -> Option<String> {
    if reveal == Some(false) {
        return registry.claim(window.label(), &path);
    }
    claim_or_reveal(&registry, window.label(), path, |owner, event| {
        if let Err(err) = window.emit_to(owner, REVEAL_DOC, event) {
            eprintln!("Could not reveal the document in {owner}: {err}");
        }
    })
}

/// Drops the calling window's claim on `path`; another window's claim stays.
#[tauri::command]
pub fn release_path<R: Runtime>(
    window: Window<R>,
    registry: State<'_, PathRegistry>,
    path: String,
) {
    registry.release(window.label(), &path);
}

/// Starts handing the calling window's doc, and its `path` if it has one, to the window
/// `to_label`. Returns the hand-over id that `complete_handoff` and `cancel_handoff` take;
/// exactly one of them succeeds, so the doc ends in one window (Ruling 213).
#[tauri::command]
pub fn transfer_path<R: Runtime>(
    window: Window<R>,
    registry: State<'_, PathRegistry>,
    path: Option<String>,
    to_label: String,
) -> u64 {
    registry.begin_handoff(window.label(), &to_label, path)
}

/// Called by the new window before it shows the doc. False means it must drop it.
#[tauri::command]
pub fn complete_handoff<R: Runtime>(
    window: Window<R>,
    registry: State<'_, PathRegistry>,
    id: u64,
) -> bool {
    registry.complete_handoff(window.label(), id)
}

/// Called by the opener when the new window did not confirm in time. False means the new
/// window has the doc after all.
#[tauri::command]
pub fn cancel_handoff<R: Runtime>(
    window: Window<R>,
    registry: State<'_, PathRegistry>,
    id: u64,
) -> bool {
    registry.cancel_handoff(window.label(), id)
}

/// Pending hand-overs and the windows that took a doc in since `since`, for a quit round.
#[tauri::command]
pub fn handoff_status(registry: State<'_, PathRegistry>, since: usize) -> HandoffStatus {
    registry.status(since)
}

fn claim_or_reveal(
    registry: &PathRegistry,
    label: &str,
    path: String,
    reveal: impl FnOnce(&str, RevealDocEvent),
) -> Option<String> {
    let owner = registry.claim(label, &path)?;
    reveal(&owner, RevealDocEvent { path });
    Some(owner)
}

/// Document windows, most recently focused first. Settings is never one.
#[derive(Default)]
pub struct FocusOrder(Mutex<Vec<String>>);

impl FocusOrder {
    fn front(&self) -> Option<String> {
        self.labels().first().cloned()
    }

    fn labels(&self) -> MutexGuard<'_, Vec<String>> {
        self.0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

/// The document window that runs a request no window made, such as Settings' Restart now:
/// the last one focused, else any open one.
pub fn front_doc_window<R: Runtime>(app: &AppHandle<R>) -> Option<String> {
    let open = app.webview_windows().into_keys().collect();
    let focus = app.try_state::<FocusOrder>();
    front_open(focus.as_deref().unwrap_or(&FocusOrder::default()), open)
}

/// The document window in front among `open`: the last one focused, else the lowest label,
/// so the choice never rests on HashMap order.
fn front_open(focus: &FocusOrder, open: Vec<String>) -> Option<String> {
    let open: Vec<String> = open.into_iter().filter(|label| label != SETTINGS).collect();
    let focused = focus.labels().iter().find(|label| open.contains(label)).cloned();
    focused.or_else(|| open.into_iter().min())
}

/// The app's window-event hook: keeps the registry, focus order, open queue, file watches and
/// folder watches current, and hands the app menu on when a document window closes.
pub fn on_doc_window_event<R: Runtime>(window: &Window<R>, event: &WindowEvent) {
    let app = window.app_handle();
    let open = || app.webview_windows().into_keys().collect();
    let registry = window.state::<PathRegistry>();
    let focus = window.state::<FocusOrder>();
    let claim = on_window_event(&registry, &focus, window.label(), event, open);
    if matches!(event, WindowEvent::Destroyed) {
        if let Some(watcher) = window.try_state::<Watcher>() {
            watcher.drop_window(window.label());
        }
        if let Some(folders) = window.try_state::<FolderWatches>() {
            folders.drop_window(window.label());
        }
    }
    open_queue::lock(&window.state::<Mutex<OpenQueue>>()).window_event(
        window.label(),
        event,
        focus.front(),
    );
    if let Some(owner) = claim {
        if let Err(err) = app.emit_to(owner.as_str(), MENU_CLAIM, ()) {
            eprintln!("Could not hand the menu to {owner}: {err}");
        }
    }
}

/// Keeps the registry and the focus order current. Returns the window that should take
/// the app menu, when the window that closed may have owned it (Ruling 198).
pub fn on_window_event(
    registry: &PathRegistry,
    focus: &FocusOrder,
    label: &str,
    event: &WindowEvent,
    open: impl FnOnce() -> Vec<String>,
) -> Option<String> {
    match event {
        WindowEvent::Focused(true) if label != SETTINGS => {
            let mut order = focus.labels();
            order.retain(|other| other != label);
            order.insert(0, label.to_owned());
            None
        }
        WindowEvent::Destroyed => {
            registry.drop_window(label);
            focus.labels().retain(|other| other != label);
            if label == SETTINGS {
                return None;
            }
            // `open` may still list the closed window, and a new window may not have had focus yet.
            let open = open().into_iter().filter(|other| other != label).collect();
            front_open(focus, open)
        }
        _ => None,
    }
}

/// The document window under the drop point, and the point itself.
#[derive(Debug, PartialEq, Serialize)]
pub struct WindowAt {
    /// None over another app's window, the desktop, Settings, or a hidden or minimised window.
    label: Option<String>,
    x: f64,
    y: f64,
}

/// Finds the document window under a screen point (Ruling 42). Physical pixels on Windows and
/// Linux. macOS ignores the point given and reads the cursor, in points from the primary
/// screen's top-left: WKWebView's screenY is not known to count from there (Ruling 50).
#[tauri::command]
pub fn window_at<R: Runtime>(
    window: Window<R>,
    focus: State<'_, FocusOrder>,
    x: f64,
    y: f64,
) -> WindowAt {
    let app = window.app_handle();
    let windows: Vec<WebviewWindow<R>> = app
        .webview_windows()
        .into_values()
        .filter(|each| each.label() != SETTINGS)
        .collect();
    #[cfg(target_os = "macos")]
    {
        let _ = focus;
        macos_window_at(app, windows, x, y)
    }
    #[cfg(windows)]
    {
        let _ = focus;
        let label = win32_window_at(&windows, x, y);
        WindowAt { label, x, y }
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        let _ = app;
        let label = linux_window_at(&windows, &focus, x, y);
        WindowAt { label, x, y }
    }
}

// Cocoa counts y up from the primary screen's bottom edge; the drop point counts it down from
// that screen's top.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn from_cocoa(x: f64, y: f64, primary_height: f64) -> (f64, f64) {
    (x, primary_height - y)
}

/// A document window's outer frame, in the units of the point it is tested against.
#[derive(Debug, Clone)]
struct Frame {
    label: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    shown: bool,
}

/// A document window with the OS's own id for it.
#[derive(Debug, Clone)]
struct NativeWindow {
    label: String,
    id: isize,
    shown: bool,
}

/// The first of `frames`, topmost first, that holds the point.
// Used on Linux only; tested on every OS.
#[cfg_attr(any(target_os = "macos", windows), allow(dead_code))]
fn topmost_at(x: f64, y: f64, frames: &[Frame]) -> Option<String> {
    frames
        .iter()
        .filter(|frame| frame.shown && frame.label != SETTINGS)
        .find(|f| x >= f.x && x < f.x + f.width && y >= f.y && y < f.y + f.height)
        .map(|frame| frame.label.clone())
}

// X11 gives no stacking order, so the window focused last counts as the top one. A window
// never focused counts below every focused one.
#[cfg_attr(any(target_os = "macos", windows), allow(dead_code))]
fn stack_by_focus(frames: &mut [Frame], order: &[String]) {
    frames.sort_by_key(|frame| {
        order
            .iter()
            .position(|label| *label == frame.label)
            .unwrap_or(usize::MAX)
    });
}

/// The document window that is `hit`, the frontmost window of any app at the point.
// Used on macOS and Windows only; tested on every OS.
#[cfg_attr(not(any(target_os = "macos", windows)), allow(dead_code))]
fn window_with_id(hit: isize, windows: &[NativeWindow]) -> Option<String> {
    windows
        .iter()
        .find(|each| each.id == hit && each.shown && each.label != SETTINGS)
        .map(|each| each.label.clone())
}

fn is_shown<R: Runtime>(window: &WebviewWindow<R>) -> bool {
    window.is_visible().unwrap_or(false) && !window.is_minimized().unwrap_or(true)
}

#[cfg(not(any(target_os = "macos", windows)))]
fn linux_window_at<R: Runtime>(
    windows: &[WebviewWindow<R>],
    focus: &FocusOrder,
    x: f64,
    y: f64,
) -> Option<String> {
    let mut frames: Vec<Frame> = windows
        .iter()
        .filter_map(|each| {
            let at = each.outer_position().ok()?;
            let size = each.outer_size().ok()?;
            Some(Frame {
                label: each.label().to_owned(),
                x: f64::from(at.x),
                y: f64::from(at.y),
                width: f64::from(size.width),
                height: f64::from(size.height),
                shown: is_shown(each),
            })
        })
        .collect();
    stack_by_focus(&mut frames, &focus.labels());
    topmost_at(x, y, &frames)
}

#[cfg(windows)]
fn win32_window_at<R: Runtime>(windows: &[WebviewWindow<R>], x: f64, y: f64) -> Option<String> {
    use ::windows::Win32::Foundation::POINT;
    use ::windows::Win32::UI::WindowsAndMessaging::{GetAncestor, WindowFromPoint, GA_ROOT};
    let point = POINT {
        x: x.round() as i32,
        y: y.round() as i32,
    };
    // WindowFromPoint finds the deepest child, here the webview; GA_ROOT is its top-level window.
    // SAFETY: plain Win32 calls that keep no pointer.
    let hit = unsafe { GetAncestor(WindowFromPoint(point), GA_ROOT) };
    let ours: Vec<NativeWindow> = windows
        .iter()
        .filter_map(|each| {
            Some(NativeWindow {
                label: each.label().to_owned(),
                id: each.hwnd().ok()?.0 as isize,
                shown: is_shown(each),
            })
        })
        .collect();
    window_with_id(hit.0 as isize, &ours)
}

#[cfg(target_os = "macos")]
fn macos_window_at<R: Runtime>(
    app: &tauri::AppHandle<R>,
    windows: Vec<WebviewWindow<R>>,
    x: f64,
    y: f64,
) -> WindowAt {
    use objc2_app_kit::{NSEvent, NSScreen, NSWindow};
    on_main_thread(app, move |mtm| {
        let cursor = NSEvent::mouseLocation();
        // The first screen is the one Cocoa's coordinates start from.
        let primary = NSScreen::screens(mtm).firstObject()?;
        let (x, y) = from_cocoa(cursor.x, cursor.y, primary.frame().size.height);
        let hit = NSWindow::windowNumberAtPoint_belowWindowWithWindowNumber(cursor, 0, mtm);
        let ours: Vec<NativeWindow> = windows
            .iter()
            .filter_map(|each| {
                let ns_window = each.ns_window().ok()?;
                if ns_window.is_null() {
                    return None;
                }
                // SAFETY: tauri hands over the live NSWindow, and this runs on the main thread.
                let id = unsafe { &*(ns_window as *const NSWindow) }.windowNumber();
                Some(NativeWindow {
                    label: each.label().to_owned(),
                    id,
                    shown: is_shown(each),
                })
            })
            .collect();
        Some(WindowAt {
            label: window_with_id(hit, &ours),
            x,
            y,
        })
    })
    .flatten()
    .unwrap_or(WindowAt { label: None, x, y })
}

// AppKit's hit test needs the main thread. A sync command already runs there; the
// hand-off is a fallback.
#[cfg(target_os = "macos")]
fn on_main_thread<R: Runtime, T: Send + 'static>(
    app: &tauri::AppHandle<R>,
    run: impl FnOnce(objc2::MainThreadMarker) -> T + Send + 'static,
) -> Option<T> {
    use objc2::MainThreadMarker;
    if let Some(mtm) = MainThreadMarker::new() {
        return Some(run(mtm));
    }
    let (tx, rx) = std::sync::mpsc::channel();
    app.run_on_main_thread(move || {
        if let Some(mtm) = MainThreadMarker::new() {
            let _ = tx.send(run(mtm));
        }
    })
    .ok()?;
    rx.recv_timeout(std::time::Duration::from_secs(1)).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    mod window_at {
        use super::*;

        fn frame(label: &str, x: f64, y: f64, width: f64, height: f64) -> Frame {
            Frame {
                label: label.to_owned(),
                x,
                y,
                width,
                height,
                shown: true,
            }
        }

        fn native(label: &str, id: isize) -> NativeWindow {
            NativeWindow {
                label: label.to_owned(),
                id,
                shown: true,
            }
        }

        // main at 0,0 1000x800; w-1 at 1200,0 800x600, with a 200 px gap between them.
        fn apart() -> Vec<Frame> {
            vec![
                frame("main", 0.0, 0.0, 1000.0, 800.0),
                frame("w-1", 1200.0, 0.0, 800.0, 600.0),
            ]
        }

        #[test]
        fn finds_the_window_a_point_is_inside() {
            assert_eq!(topmost_at(10.0, 10.0, &apart()), Some("main".to_owned()));
            assert_eq!(topmost_at(1500.0, 300.0, &apart()), Some("w-1".to_owned()));
            assert_eq!(topmost_at(999.0, 799.0, &apart()), Some("main".to_owned()));
        }

        #[test]
        fn finds_none_between_or_outside_windows() {
            assert_eq!(topmost_at(1100.0, 300.0, &apart()), None);
            assert_eq!(topmost_at(1000.0, 10.0, &apart()), None);
            assert_eq!(topmost_at(1500.0, 700.0, &apart()), None);
            assert_eq!(topmost_at(-5.0, 10.0, &apart()), None);
            assert_eq!(topmost_at(3000.0, 3000.0, &apart()), None);
        }

        #[test]
        fn takes_the_topmost_of_two_overlapping_windows() {
            let frames = vec![
                frame("w-1", 500.0, 400.0, 800.0, 600.0),
                frame("main", 0.0, 0.0, 1000.0, 800.0),
            ];
            assert_eq!(topmost_at(600.0, 500.0, &frames), Some("w-1".to_owned()));
            assert_eq!(topmost_at(100.0, 100.0, &frames), Some("main".to_owned()));
        }

        #[test]
        fn never_finds_settings_but_the_window_under_it() {
            let frames = vec![
                frame(SETTINGS, 0.0, 0.0, 600.0, 400.0),
                frame("main", 0.0, 0.0, 1000.0, 800.0),
            ];
            assert_eq!(topmost_at(100.0, 100.0, &frames), Some("main".to_owned()));
            assert_eq!(topmost_at(100.0, 100.0, &frames[..1]), None);
        }

        #[test]
        fn skips_a_hidden_or_minimised_window() {
            let mut frames = vec![
                frame("w-1", 0.0, 0.0, 1000.0, 800.0),
                frame("main", 0.0, 0.0, 1000.0, 800.0),
            ];
            frames[0].shown = false;
            assert_eq!(topmost_at(100.0, 100.0, &frames), Some("main".to_owned()));
        }

        #[test]
        fn stacks_the_window_focused_last_on_top_and_never_focused_ones_below() {
            let mut frames = vec![
                frame("w-2", 0.0, 0.0, 1000.0, 800.0),
                frame("main", 0.0, 0.0, 1000.0, 800.0),
                frame("w-1", 0.0, 0.0, 1000.0, 800.0),
            ];
            stack_by_focus(&mut frames, &["w-1".to_owned(), "main".to_owned()]);
            let labels: Vec<&str> = frames.iter().map(|f| f.label.as_str()).collect();
            assert_eq!(labels, ["w-1", "main", "w-2"]);
            assert_eq!(topmost_at(10.0, 10.0, &frames), Some("w-1".to_owned()));
        }

        #[test]
        fn names_the_document_window_the_os_hit_test_found() {
            let ours = [native("main", 11), native("w-1", 12)];
            assert_eq!(window_with_id(12, &ours), Some("w-1".to_owned()));
            assert_eq!(window_with_id(11, &ours), Some("main".to_owned()));
        }

        #[test]
        fn finds_none_when_another_app_or_settings_is_in_front() {
            let ours = [native("main", 11), native(SETTINGS, 13)];
            assert_eq!(window_with_id(99, &ours), None);
            assert_eq!(window_with_id(0, &ours), None);
            assert_eq!(window_with_id(13, &ours), None);
        }

        #[test]
        fn turns_a_cocoa_point_into_one_from_the_primary_screens_top_left() {
            // A 900 pt tall primary screen; a screen above it has negative y.
            assert_eq!(from_cocoa(200.0, 800.0, 900.0), (200.0, 100.0));
            assert_eq!(from_cocoa(-300.0, 1200.0, 900.0), (-300.0, -300.0));
        }

        #[test]
        fn finds_none_for_a_hit_on_a_hidden_window() {
            let mut hidden = native("w-1", 12);
            hidden.shown = false;
            assert_eq!(window_with_id(12, &[hidden]), None);
        }
    }

    #[test]
    fn a_second_window_is_told_the_first_owner() {
        let registry = PathRegistry::default();
        assert_eq!(registry.claim("main", "/notes/a.md"), None);
        assert_eq!(
            registry.claim("w-1", "/notes/a.md"),
            Some("main".to_owned())
        );
        assert_eq!(
            registry.claim("w-2", "/notes/a.md"),
            Some("main".to_owned())
        );
    }

    #[test]
    fn the_owner_can_claim_its_own_path_again() {
        let registry = PathRegistry::default();
        assert_eq!(registry.claim("main", "/notes/a.md"), None);
        assert_eq!(registry.claim("main", "/notes/a.md"), None);
    }

    #[test]
    fn a_released_path_can_be_claimed_by_another_window() {
        let registry = PathRegistry::default();
        registry.claim("main", "/notes/a.md");
        registry.release("main", "/notes/a.md");
        assert_eq!(registry.claim("w-1", "/notes/a.md"), None);
        assert_eq!(
            registry.claim("main", "/notes/a.md"),
            Some("w-1".to_owned())
        );
    }

    #[test]
    fn only_the_owner_can_release_a_path() {
        let registry = PathRegistry::default();
        registry.claim("w-1", "/notes/a.md");
        registry.release("main", "/notes/a.md");
        assert_eq!(
            registry.claim("main", "/notes/a.md"),
            Some("w-1".to_owned())
        );
    }

    const A: &str = "/notes/a.md";

    #[test]
    fn a_completed_hand_over_gives_the_path_to_the_new_window() {
        let registry = PathRegistry::default();
        registry.claim("main", A);
        let id = registry.begin_handoff("main", "w-1", Some(A.to_owned()));
        assert_eq!(
            registry.claim("w-2", A),
            Some("main".to_owned()),
            "still the opener's"
        );
        assert!(registry.complete_handoff("w-1", id));
        assert!(!registry.cancel_handoff("main", id), "too late to cancel");
        assert_eq!(registry.claim("main", A), Some("w-1".to_owned()));
    }

    #[test]
    fn a_path_handed_back_to_a_window_a_rename_took_it_from_is_its_own_again() {
        let registry = PathRegistry::default();
        registry.claim("w-1", A);
        registry.move_under(Path::new(A), Path::new("/notes/b.md"));
        assert!(registry.moved_away("w-1", A));
        // A new a.md, opened in main, then dragged to w-1.
        registry.claim("main", A);
        let id = registry.begin_handoff("main", "w-1", Some(A.to_owned()));

        assert!(registry.complete_handoff("w-1", id));

        assert!(!registry.moved_away("w-1", A));
    }

    #[test]
    fn a_cancelled_hand_over_leaves_the_path_with_the_opener() {
        let registry = PathRegistry::default();
        registry.claim("main", A);
        let id = registry.begin_handoff("main", "w-1", Some(A.to_owned()));
        assert!(registry.cancel_handoff("main", id));
        assert!(
            !registry.complete_handoff("w-1", id),
            "too late to take it in"
        );
        assert_eq!(registry.claim("w-1", A), Some("main".to_owned()));
    }

    #[test]
    fn the_new_window_takes_the_doc_when_the_opener_dies_mid_hand_over() {
        let registry = PathRegistry::default();
        registry.claim("main", A);
        let id = registry.begin_handoff("main", "w-1", Some(A.to_owned()));
        registry.drop_window("main");
        assert!(!registry.cancel_handoff("main", id));
        assert!(registry.complete_handoff("w-1", id));
        assert_eq!(registry.claim("w-2", A), Some("w-1".to_owned()));
        assert_eq!(registry.pending(), 0);
    }

    #[test]
    fn the_opener_keeps_the_doc_when_the_new_window_dies_mid_hand_over() {
        let registry = PathRegistry::default();
        let id = registry.begin_handoff("main", "w-1", Some(A.to_owned()));
        registry.drop_window("w-1");
        assert!(!registry.complete_handoff("w-1", id));
        assert!(registry.cancel_handoff("main", id));
        assert_eq!(registry.pending(), 0);
    }

    #[test]
    fn reports_pending_hand_overs_and_the_windows_that_took_docs_in() {
        let registry = PathRegistry::default();
        let first = registry.begin_handoff("main", "w-1", None);
        let second = registry.begin_handoff("main", "w-2", None);
        assert_eq!(
            registry.status(0),
            HandoffStatus { pending: 2, completed: 0, adopters: vec![] }
        );
        assert!(registry.complete_handoff("w-1", first));
        let mark = registry.status(0);
        assert_eq!(mark.pending, 1);
        assert_eq!(mark.adopters, ["w-1"]);
        assert!(registry.cancel_handoff("main", second));
        let third = registry.begin_handoff("w-2", "w-1", None);
        assert!(registry.complete_handoff("w-1", third));
        let later = registry.status(mark.completed);
        assert_eq!((later.pending, later.completed), (0, 2));
        assert_eq!(later.adopters, ["w-1"], "only since the mark, each window once");
    }

    #[test]
    fn no_hand_over_is_kept_once_both_windows_are_gone() {
        let registry = PathRegistry::default();
        registry.begin_handoff("main", "w-1", None);
        registry.begin_handoff("main", "w-2", None);
        registry.drop_window("main");
        registry.drop_window("w-1");
        assert_eq!(registry.pending(), 1, "w-2 may still take its doc");
        registry.drop_window("w-2");
        assert_eq!(registry.pending(), 0);
    }

    #[test]
    fn only_the_two_windows_of_a_hand_over_can_decide_it() {
        let registry = PathRegistry::default();
        let id = registry.begin_handoff("main", "w-1", None);
        assert!(!registry.complete_handoff("main", id));
        assert!(!registry.complete_handoff("w-2", id));
        assert!(!registry.cancel_handoff("w-1", id));
        assert!(!registry.complete_handoff("w-1", id + 1));
        assert!(registry.complete_handoff("w-1", id));
    }

    #[test]
    fn a_new_window_that_dies_mid_hand_over_leaves_the_file_with_the_opener() {
        let registry = PathRegistry::default();
        registry.claim("main", A);
        let id = registry.begin_handoff("main", "w-1", Some(A.to_owned()));
        registry.drop_window("w-1");
        assert_eq!(
            registry.claim("w-2", A),
            Some("main".to_owned()),
            "a third window cannot take it"
        );
        assert!(registry.cancel_handoff("main", id));
        assert_eq!(registry.claim("w-2", A), Some("main".to_owned()));
    }

    #[test]
    fn completing_never_takes_the_file_from_a_third_window() {
        let registry = PathRegistry::default();
        registry.claim("main", A);
        let id = registry.begin_handoff("main", "w-1", Some(A.to_owned()));
        registry.drop_window("main");
        registry.claim("w-2", A);
        assert!(registry.complete_handoff("w-1", id));
        assert_eq!(registry.claim("w-1", A), Some("w-2".to_owned()));
    }

    /// `parts` joined below `/n` with the OS's separator, as claim keys are.
    fn under_n(parts: &[&str]) -> String {
        let mut path = Path::new("/n").to_path_buf();
        path.extend(parts);
        path.to_string_lossy().into_owned()
    }

    fn moved(from: &str, to: &str) -> PathMove {
        PathMove {
            from: from.to_owned(),
            to: to.to_owned(),
        }
    }

    #[test]
    fn a_move_takes_every_claim_at_or_under_the_old_folder_and_no_other() {
        let registry = PathRegistry::default();
        let (a, b) = (under_n(&["docs", "a.md"]), under_n(&["docs", "sub", "b.md"]));
        let beside = under_n(&["docs2", "c.md"]);
        registry.claim("main", &a);
        registry.claim("w-1", &b);
        registry.claim("w-2", &beside);

        let mut moves = registry.move_under(
            Path::new(&under_n(&["docs"])),
            Path::new(&under_n(&["old"])),
        );
        moves.sort();

        let (new_a, new_b) = (under_n(&["old", "a.md"]), under_n(&["old", "sub", "b.md"]));
        assert_eq!(
            moves,
            [
                ("main".to_owned(), moved(&a, &new_a)),
                ("w-1".to_owned(), moved(&b, &new_b)),
            ]
        );
        assert_eq!(registry.claim("w-3", &new_a), Some("main".to_owned()));
        assert_eq!(registry.claim("w-3", &new_b), Some("w-1".to_owned()));
        assert_eq!(registry.claim("w-3", &beside), Some("w-2".to_owned()));
        assert_eq!(registry.claim("w-3", &a), None, "the old path is free");
    }

    #[test]
    fn a_file_move_takes_the_claim_on_the_file_itself() {
        let registry = PathRegistry::default();
        let (old, new) = (under_n(&["notes.md"]), under_n(&["Notes.md"]));
        registry.claim("main", &old);

        let moves = registry.move_under(Path::new(&old), Path::new(&new));

        assert_eq!(moves, [("main".to_owned(), moved(&old, &new))]);
        assert_eq!(registry.claim("w-1", &new), Some("main".to_owned()));
    }

    #[test]
    fn a_hand_over_pending_across_a_move_completes_at_the_new_path() {
        let registry = PathRegistry::default();
        let (old, new) = (under_n(&["docs", "a.md"]), under_n(&["old", "a.md"]));
        registry.claim("main", &old);
        let id = registry.begin_handoff("main", "w-1", Some(old.clone()));

        registry.move_under(
            Path::new(&under_n(&["docs"])),
            Path::new(&under_n(&["old"])),
        );
        assert!(registry.complete_handoff("w-1", id));

        assert_eq!(registry.claim("w-2", &new), Some("w-1".to_owned()));
        assert_eq!(registry.claim("w-2", &old), None, "no stale claim at the old path");
    }

    #[test]
    fn a_move_also_names_the_window_a_pending_hand_over_goes_to() {
        let registry = PathRegistry::default();
        let (old, new) = (under_n(&["docs", "a.md"]), under_n(&["old", "a.md"]));
        registry.claim("main", &old);
        registry.begin_handoff("main", "w-1", Some(old.clone()));

        let mut moves = registry.move_under(
            Path::new(&under_n(&["docs"])),
            Path::new(&under_n(&["old"])),
        );
        moves.sort();

        assert_eq!(
            moves,
            [
                ("main".to_owned(), moved(&old, &new)),
                ("w-1".to_owned(), moved(&old, &new)),
            ]
        );
    }

    #[test]
    fn a_second_claim_reveals_the_doc_in_its_owner() {
        let registry = PathRegistry::default();
        let mut revealed = Vec::new();
        let mut claim = |label: &str| {
            claim_or_reveal(
                &registry,
                label,
                "/notes/a.md".to_owned(),
                |owner, event| revealed.push((owner.to_owned(), event.path)),
            )
        };
        assert_eq!(claim("w-1"), None);
        assert_eq!(claim("main"), Some("w-1".to_owned()));
        assert_eq!(claim("w-1"), None, "the owner is never revealed to itself");
        assert_eq!(revealed, [("w-1".to_owned(), "/notes/a.md".to_owned())]);
    }

    fn event(
        registry: &PathRegistry,
        focus: &FocusOrder,
        label: &str,
        event: WindowEvent,
        open: &[&str],
    ) -> Option<String> {
        let open: Vec<String> = open.iter().map(|l| l.to_string()).collect();
        on_window_event(registry, focus, label, &event, || open)
    }

    #[test]
    fn a_destroyed_window_drops_its_claims() {
        let registry = PathRegistry::default();
        let focus = FocusOrder::default();
        registry.claim("w-1", "/notes/a.md");
        event(&registry, &focus, "w-1", WindowEvent::Destroyed, &["main"]);
        assert_eq!(registry.claim("main", "/notes/a.md"), None);
    }

    #[test]
    fn the_menu_goes_to_the_most_recently_focused_document_window() {
        let registry = PathRegistry::default();
        let focus = FocusOrder::default();
        for label in ["main", "w-2", "w-1", SETTINGS] {
            event(&registry, &focus, label, WindowEvent::Focused(true), &[]);
        }
        let open = ["main", "w-1", "w-2", SETTINGS];
        assert_eq!(
            event(&registry, &focus, "w-1", WindowEvent::Destroyed, &open),
            Some("w-2".to_owned())
        );
        assert_eq!(
            event(
                &registry,
                &focus,
                "w-2",
                WindowEvent::Destroyed,
                &["main", SETTINGS]
            ),
            Some("main".to_owned())
        );
    }

    #[test]
    fn the_menu_goes_to_a_window_never_focused_rather_than_nowhere() {
        let registry = PathRegistry::default();
        let focus = FocusOrder::default();
        event(&registry, &focus, "main", WindowEvent::Focused(true), &[]);
        assert_eq!(
            event(
                &registry,
                &focus,
                "main",
                WindowEvent::Destroyed,
                &["main", "w-1", SETTINGS]
            ),
            Some("w-1".to_owned())
        );
    }

    #[test]
    fn with_no_open_window_focused_the_menu_goes_to_the_lowest_label_not_the_first_listed() {
        let registry = PathRegistry::default();
        let focus = FocusOrder::default();
        assert_eq!(
            event(
                &registry,
                &focus,
                "main",
                WindowEvent::Destroyed,
                &["w-3", SETTINGS, "w-2"]
            ),
            Some("w-2".to_owned())
        );
    }

    #[test]
    fn the_front_open_window_is_the_last_focused_else_the_lowest_label_and_never_settings() {
        let open = |labels: &[&str]| labels.iter().map(|l| l.to_string()).collect::<Vec<_>>();
        let focus = FocusOrder::default();
        assert_eq!(
            front_open(&focus, open(&["w-3", SETTINGS, "w-2"])),
            Some("w-2".to_owned())
        );
        assert_eq!(front_open(&focus, open(&[SETTINGS])), None);

        for label in ["w-3", SETTINGS, "w-1"] {
            event(&PathRegistry::default(), &focus, label, WindowEvent::Focused(true), &[]);
        }
        assert_eq!(
            front_open(&focus, open(&["w-2", "w-3", "w-1"])),
            Some("w-1".to_owned())
        );
        assert_eq!(
            front_open(&focus, open(&["w-2", "w-3"])),
            Some("w-3".to_owned())
        );
    }

    #[test]
    fn closing_settings_or_the_last_window_gives_the_menu_to_no_one() {
        let registry = PathRegistry::default();
        let focus = FocusOrder::default();
        event(&registry, &focus, "main", WindowEvent::Focused(true), &[]);
        assert_eq!(
            event(
                &registry,
                &focus,
                SETTINGS,
                WindowEvent::Destroyed,
                &["main"]
            ),
            None
        );
        assert_eq!(
            event(
                &registry,
                &focus,
                "main",
                WindowEvent::Destroyed,
                &[SETTINGS]
            ),
            None
        );
    }

    #[test]
    fn destroying_a_window_drops_its_claims_only() {
        let registry = PathRegistry::default();
        registry.claim("w-1", "/notes/a.md");
        registry.claim("w-1", "/notes/b.md");
        registry.claim("main", "/notes/c.md");
        registry.drop_window("w-1");
        assert_eq!(registry.claim("w-2", "/notes/a.md"), None);
        assert_eq!(registry.claim("w-2", "/notes/b.md"), None);
        assert_eq!(
            registry.claim("w-2", "/notes/c.md"),
            Some("main".to_owned())
        );
    }

    mod in_the_app {
        use super::*;
        use crate::test_support::{heard, window};
        use tauri::test::{mock_builder, MockRuntime};

        fn app() -> tauri::App<MockRuntime> {
            mock_builder()
                .manage(PathRegistry::default())
                .manage(FocusOrder::default())
                .manage(Mutex::new(OpenQueue::default()))
                .build(crate::test_support::mock_context())
                .unwrap()
        }

        #[test]
        fn claim_path_reveals_the_doc_in_the_owner_only() {
            let app = app();
            let main = window(&app, "main");
            let w1 = window(&app, "w-1");
            let in_main = heard(&main, REVEAL_DOC);
            let in_w1 = heard(&w1, REVEAL_DOC);

            assert_eq!(
                claim_path(w1.clone(), app.state(), A.to_owned(), None),
                None
            );
            assert_eq!(
                claim_path(main.clone(), app.state(), A.to_owned(), None),
                Some("w-1".to_owned())
            );

            assert_eq!(*in_w1.lock().unwrap(), [r#"{"path":"/notes/a.md"}"#]);
            assert!(in_main.lock().unwrap().is_empty());
        }

        #[test]
        fn claim_path_without_reveal_names_the_owner_but_shows_nothing() {
            let app = app();
            let main = window(&app, "main");
            let w1 = window(&app, "w-1");
            let in_w1 = heard(&w1, REVEAL_DOC);

            assert_eq!(
                claim_path(w1.clone(), app.state(), A.to_owned(), None),
                None
            );
            assert_eq!(
                claim_path(main.clone(), app.state(), A.to_owned(), Some(false)),
                Some("w-1".to_owned())
            );
            assert_eq!(
                claim_path(
                    main.clone(),
                    app.state(),
                    "/notes/b.md".to_owned(),
                    Some(false)
                ),
                None
            );

            assert!(in_w1.lock().unwrap().is_empty());
        }

        #[test]
        fn a_destroyed_window_loses_its_claims_and_the_menu_goes_on() {
            let app = app();
            let main = window(&app, "main");
            let w1 = window(&app, "w-1");
            let claims_in_main = heard(&main, MENU_CLAIM);
            on_doc_window_event(&main, &WindowEvent::Focused(true));
            on_doc_window_event(&w1, &WindowEvent::Focused(true));
            claim_path(w1.clone(), app.state(), A.to_owned(), None);

            on_doc_window_event(&w1, &WindowEvent::Destroyed);

            assert_eq!(
                claim_path(main.clone(), app.state(), A.to_owned(), None),
                None
            );
            assert_eq!(claims_in_main.lock().unwrap().len(), 1);
        }

        #[test]
        fn opened_files_follow_the_focus_and_skip_a_closed_window() {
            let app = app();
            let main = window(&app, "main");
            let w1 = window(&app, "w-1");
            let in_main = heard(&main, open_queue::OPEN_FILES);
            let in_w1 = heard(&w1, open_queue::OPEN_FILES);
            open_queue::frontend_ready(main.clone(), app.state());
            open_queue::frontend_ready(w1.clone(), app.state());
            on_doc_window_event(&main, &WindowEvent::Focused(true));
            on_doc_window_event(&w1, &WindowEvent::Focused(true));

            open_queue::open_from_outside(app.handle(), vec!["/a.md".to_owned()]);
            on_doc_window_event(&w1, &WindowEvent::Destroyed);
            open_queue::open_from_outside(app.handle(), vec!["/b.md".to_owned()]);

            assert_eq!(*in_w1.lock().unwrap(), [r#"{"paths":["/a.md"],"folder":null,"folders_not_opened":0}"#]);
            assert_eq!(*in_main.lock().unwrap(), [r#"{"paths":["/b.md"],"folder":null,"folders_not_opened":0}"#]);
        }
    }
}
