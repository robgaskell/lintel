//! Helpers shared by the tests. No test may touch the user's own folders (Ruling 351).

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use tauri::test::{noop_assets, MockRuntime};
use tauri::{Listener, Manager};

/// A path in the temp folder, unique to this call and not yet made.
pub fn temp_path(name: &str) -> PathBuf {
    static NEXT: AtomicUsize = AtomicUsize::new(0);
    let path = std::env::temp_dir().join(format!(
        "lintel-{name}-{}-{}",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::SeqCst)
    ));
    let _ = std::fs::remove_dir_all(&path);
    path
}

/// A fresh empty folder, so tests can run in parallel.
pub fn temp_dir(name: &str) -> PathBuf {
    let dir = temp_path(name);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

/// Tauri's mock context with every app folder inside `dir`: each app folder is a user
/// folder joined to the identifier, and joining an absolute path replaces the folder.
pub fn mock_context_in(dir: &Path) -> tauri::Context<MockRuntime> {
    let mut context = tauri::test::mock_context(noop_assets());
    context.config_mut().identifier = dir.to_string_lossy().into_owned();
    context
}

/// As mock_context_in, in a temp folder made only if a test writes there.
pub fn mock_context() -> tauri::Context<MockRuntime> {
    mock_context_in(&temp_path("app"))
}

/// Opens a mock window `label` in `app`.
pub fn window(app: &tauri::App<MockRuntime>, label: &str) -> tauri::Window<MockRuntime> {
    tauri::WebviewWindowBuilder::new(app, label, tauri::WebviewUrl::default())
        .build()
        .unwrap();
    app.get_webview_window(label).unwrap().as_ref().window()
}

/// The payloads of every `event` sent to `target`, in order.
pub fn heard(target: &impl Listener<MockRuntime>, event: &'static str) -> Arc<Mutex<Vec<String>>> {
    let heard = Arc::new(Mutex::new(Vec::new()));
    let log = Arc::clone(&heard);
    target.listen(event, move |e| log.lock().unwrap().push(e.payload().to_owned()));
    heard
}

/// The payloads of every `event`, whichever target it was sent to.
pub fn heard_any(app: &tauri::App<MockRuntime>, event: &'static str) -> Arc<Mutex<Vec<String>>> {
    let heard = Arc::new(Mutex::new(Vec::new()));
    let log = Arc::clone(&heard);
    app.listen_any(event, move |e| log.lock().unwrap().push(e.payload().to_owned()));
    heard
}

/// How long a test waits on the mock loop before it fails. A wait ends as soon as the
/// loop gets there, so the limit only matters on a very slow runner.
pub const LOOP_LIMIT: std::time::Duration = std::time::Duration::from_secs(30);

/// An app running the mock event loop on a thread of its own, which is its main thread.
/// The mock loop takes one message a second.
pub struct Running {
    pub handle: tauri::AppHandle<MockRuntime>,
    pub main_thread: std::thread::ThreadId,
    ended: Arc<AtomicBool>,
}

pub fn run_app(
    build: impl FnOnce() -> tauri::App<MockRuntime> + Send + 'static,
    mut on_event: impl FnMut(&tauri::AppHandle<MockRuntime>, tauri::RunEvent) + Send + 'static,
) -> Running {
    let (ready, started) = std::sync::mpsc::channel();
    let ended = Arc::new(AtomicBool::new(false));
    let loop_ended = Arc::clone(&ended);
    std::thread::spawn(move || {
        let app = build();
        let mut ready = Some(ready);
        app.run(move |handle, event| {
            // Until Ready, the mock runs a main-thread task at once on the caller's thread.
            if matches!(event, tauri::RunEvent::Ready) {
                if let Some(ready) = ready.take() {
                    let _ = ready.send((handle.clone(), std::thread::current().id()));
                }
            }
            on_event(handle, event);
        });
        loop_ended.store(true, Ordering::SeqCst);
    });
    let (handle, main_thread) = started.recv().unwrap();
    Running {
        handle,
        main_thread,
        ended,
    }
}

impl Running {
    /// Runs `work` on the app's main thread, at the loop's next turn.
    pub fn on_main(&self, work: impl FnOnce(&tauri::AppHandle<MockRuntime>) + Send + 'static) {
        let handle = self.handle.clone();
        self.handle
            .run_on_main_thread(move || work(&handle))
            .unwrap();
    }

    /// Runs `work` on the main thread and waits until the loop has handled it and every
    /// message it sent. False if the loop ended first; panics naming `step` after LOOP_LIMIT.
    pub fn step(
        &self,
        step: &str,
        work: impl FnOnce(&tauri::AppHandle<MockRuntime>) + Send + 'static,
    ) -> bool {
        self.on_main(work);
        // The loop takes messages in order: the first marker queues behind `work`, the
        // second behind the messages `work` sent.
        self.reach_marker(step) && self.reach_marker(step)
    }

    fn reach_marker(&self, step: &str) -> bool {
        let (reached, heard) = std::sync::mpsc::channel();
        let sent = self.handle.run_on_main_thread(move || {
            let _ = reached.send(());
        });
        if sent.is_err() {
            return false;
        }
        let deadline = std::time::Instant::now() + LOOP_LIMIT;
        loop {
            if heard.try_recv().is_ok() {
                return true;
            }
            if self.ended.load(Ordering::SeqCst) {
                return heard.try_recv().is_ok();
            }
            assert!(
                std::time::Instant::now() < deadline,
                "the mock loop did not finish \"{step}\" within {LOOP_LIMIT:?}"
            );
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
    }

    /// Whether the loop ended within `wait`.
    pub fn ended_within(&self, wait: std::time::Duration) -> bool {
        let deadline = std::time::Instant::now() + wait;
        while !self.ended.load(Ordering::SeqCst) {
            if std::time::Instant::now() >= deadline {
                return false;
            }
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        true
    }
}

/// A source file's code above its test module, with comments taken out and strings kept,
/// so a source check can match neither a comment nor its own test.
pub fn code_of(source: &str) -> String {
    let source = source.replace("\r\n", "\n");
    let code = source
        .split(concat!("#[cfg(test)]", "\nmod tests"))
        .next()
        .unwrap_or_default();
    without_comments(code)
}

fn without_comments(code: &str) -> String {
    let chars: Vec<char> = code.chars().collect();
    let mut out = String::new();
    let mut i = 0;
    // Copies chars[from..end] and answers where it stopped.
    let copy = |out: &mut String, from: usize, end: usize| {
        let end = end.min(chars.len());
        out.extend(&chars[from..end]);
        end
    };
    while i < chars.len() {
        let next = chars.get(i + 1).copied();
        let after_ident = i > 0 && (chars[i - 1].is_alphanumeric() || chars[i - 1] == '_');
        match (chars[i], next) {
            ('/', Some('/')) => {
                while i < chars.len() && chars[i] != '\n' {
                    i += 1;
                }
            }
            ('/', Some('*')) => {
                i += 2;
                while i < chars.len() && !(chars[i - 1] == '*' && chars[i] == '/') {
                    i += 1;
                }
                i += 1;
            }
            ('r', Some('"' | '#')) if !after_ident => {
                let hashes = chars[i + 1..].iter().take_while(|&&c| c == '#').count();
                let open = i + 1 + hashes;
                if chars.get(open) != Some(&'"') {
                    i = copy(&mut out, i, i + 1);
                    continue;
                }
                let mut end = open + 1;
                while end < chars.len()
                    && !(chars[end] == '"'
                        && chars[end + 1..].iter().take(hashes).filter(|&&c| c == '#').count() == hashes)
                {
                    end += 1;
                }
                i = copy(&mut out, i, end + 1 + hashes);
            }
            ('"', _) => {
                let mut end = i + 1;
                while end < chars.len() && chars[end] != '"' {
                    end += if chars[end] == '\\' { 2 } else { 1 };
                }
                i = copy(&mut out, i, end + 1);
            }
            // A char literal; a lone quote is a lifetime.
            ('\'', Some('\\')) => {
                let mut end = i + 2;
                while end < chars.len() && chars[end] != '\'' {
                    end += 1;
                }
                i = copy(&mut out, i, end + 1);
            }
            ('\'', Some(_)) if chars.get(i + 2) == Some(&'\'') => i = copy(&mut out, i, i + 3),
            _ => i = copy(&mut out, i, i + 1),
        }
    }
    out
}

/// `count` paths to nothing whose every lookup walks a 31-link symlink chain of about 400
/// steps a link, so checking them all takes far longer than CHECK_BUDGET on any machine.
/// For tests of what a check gives a path it never reached.
#[cfg(unix)]
pub fn slow_missing_paths(dir: &Path, count: usize) -> Vec<String> {
    use std::os::unix::fs::symlink;
    std::fs::create_dir(dir.join("d")).unwrap();
    // 200 trips into d and back, within macOS's 1024-byte limit on a link's target.
    let detour = "d/../".repeat(200);
    symlink(format!("{detour}."), dir.join("link-0")).unwrap();
    for n in 1..31 {
        let target = format!("{detour}link-{}", n - 1);
        symlink(target, dir.join(format!("link-{n}"))).unwrap();
    }
    let path = dir.join("link-30").join("missing");
    vec![path.to_string_lossy().into_owned(); count]
}

#[cfg(test)]
mod tests {
    use super::*;
    use tauri::Manager;

    #[test]
    fn code_of_drops_comments_and_the_test_module_but_keeps_strings() {
        let source = concat!(
            "fn a() { b(\"// kept\"); } // gone\r\n",
            "/* gone */ let c = r#\"/* kept */\"#; let d = '\"'; let e = r\"\\\";\n",
            "fn f<'a>(x: &'a str) {}\n",
            "#[cfg(test)]\nmod tests { gone(); }\n"
        );

        let code = code_of(source);

        assert_eq!(
            code,
            concat!(
                "fn a() { b(\"// kept\"); } \n",
                " let c = r#\"/* kept */\"#; let d = '\"'; let e = r\"\\\";\n",
                "fn f<'a>(x: &'a str) {}\n"
            )
        );
    }

    #[test]
    fn mock_apps_keep_every_app_folder_in_the_temp_folder() {
        let app = tauri::test::mock_builder().build(mock_context()).unwrap();
        let path = app.path();
        let temp = std::env::temp_dir();
        for dir in [
            path.app_data_dir(),
            path.app_config_dir(),
            path.app_local_data_dir(),
            path.app_cache_dir(),
            path.app_log_dir(),
        ] {
            let dir = dir.unwrap();
            assert!(dir.starts_with(&temp), "{} is outside {}", dir.display(), temp.display());
        }
    }
}
