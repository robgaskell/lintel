//! The `lintel` command and "Make Lintel the default", run for Settings > Files.

use serde::{Deserialize, Serialize};
use std::ffi::{OsStr, OsString};
use std::fs;
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::sync::Arc;
#[cfg(unix)]
use std::time::Duration;
use tauri::{AppHandle, Emitter, Listener, Runtime};

use crate::files::write_atomic;
use crate::ui_error::UiError;

const OS_ACTION: &str = "lintel://os-action";
const OS_ACTION_RESULT: &str = "lintel://os-action-result";

const BUNDLE_ID: &str = "com.robgaskell.lintel";
// Ruling 247: Lintel replaces only a file that carries this in its first lines.
const MARKER: &str = "# Installed by Lintel";
#[cfg(unix)]
const PROBE_TIMEOUT: Duration = Duration::from_secs(2);
#[cfg(unix)]
const PATH_START: &str = "<<lintel-path>>";
#[cfg(unix)]
const PATH_END: &str = "<</lintel-path>>";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TargetOs {
    MacOs,
    Windows,
    Linux,
}

impl TargetOs {
    pub const fn current() -> Self {
        if cfg!(target_os = "macos") {
            Self::MacOs
        } else if cfg!(windows) {
            Self::Windows
        } else {
            Self::Linux
        }
    }
}

/// The command's path relative to home, and its text. Only Windows uses `exe_path`.
pub fn cli_script(os: TargetOs, exe_path: &Path) -> (PathBuf, String) {
    match os {
        TargetOs::MacOs => (
            PathBuf::from(".local/bin/lintel"),
            format!("#!/bin/sh\n{MARKER}\n{ABSOLUTE_ARGS}exec open -g -b {BUNDLE_ID} \"$@\"\n"),
        ),
        // `start` returns at once, so a first launch does not hold the terminal.
        TargetOs::Windows => (
            PathBuf::from("AppData/Local/Microsoft/WindowsApps/lintel.cmd"),
            windows_cmd(exe_path, &windows_profile_dirs()),
        ),
        TargetOs::Linux => (
            PathBuf::from(".local/bin/lintel"),
            linux_script(Path::new(LINUX_PROGRAM)),
        ),
    }
}

// Ruling 248: absolute paths, so a name starting with "-" is never read as an option.
const ABSOLUTE_ARGS: &str = r#"for arg do
  shift
  case $arg in
    /*) set -- "$@" "$arg" ;;
    *) set -- "$@" "$PWD/$arg" ;;
  esac
done
"#;

/// The profile folders a per-user install sits under, most specific first.
fn windows_profile_dirs() -> Vec<(&'static str, OsString)> {
    ["LOCALAPPDATA", "USERPROFILE"]
        .into_iter()
        .filter_map(|name| Some((name, std::env::var_os(name)?)))
        .collect()
}

// cmd.exe reads a .cmd in the console's code page, so a non-ASCII path breaks. A profile
// folder is named by its variable; any other path runs under code page 65001 (Ruling 252).
fn windows_cmd(exe_path: &Path, profile_dirs: &[(&str, OsString)]) -> String {
    let exe = exe_path.to_string_lossy();
    let in_profile = profile_dirs.iter().find_map(|(name, dir)| {
        let rest = strip_folder(&exe, &dir.to_string_lossy())?;
        Some(format!("%{name}%{}", rest.replace('%', "%%")))
    });
    let head = format!("@echo off\r\nrem {MARKER}\r\n");
    match in_profile {
        Some(path) if path.is_ascii() => format!("{head}start \"\" \"{path}\" %*\r\n"),
        in_profile => {
            let path = in_profile.unwrap_or_else(|| exe.replace('%', "%%"));
            format!(
                "{head}setlocal\r\n\
                 for /f \"tokens=2 delims=:.\" %%c in ('chcp') do set \"LINTEL_CP=%%c\"\r\n\
                 chcp 65001 >nul\r\n\
                 start \"\" \"{path}\" %*\r\n\
                 chcp %LINTEL_CP% >nul\r\n"
            )
        }
    }
}

/// The rest of `path` after the folder `dir`, from its separator on. Case is ignored for
/// ASCII letters only, which covers the drive and the usual folder names.
fn strip_folder<'a>(path: &'a str, dir: &str) -> Option<&'a str> {
    let dir = dir.trim_end_matches(['\\', '/']);
    let head = path.as_bytes().get(..dir.len())?;
    if dir.is_empty() || !head.eq_ignore_ascii_case(dir.as_bytes()) {
        return None;
    }
    let rest = path.get(dir.len()..)?;
    rest.starts_with(['\\', '/']).then_some(rest)
}

// Ruling 253: Lintel runs detached, so closing the terminal never takes it down.
const LINUX_LAUNCH: &str = r#"if [ ! -x "$program" ]; then
  echo "lintel: Lintel is not installed at $program" >&2
  exit 127
fi
if command -v setsid >/dev/null 2>&1; then
  exec setsid -f "$program" "$@" >/dev/null 2>&1
fi
nohup "$program" "$@" >/dev/null 2>&1 &
"#;

// Ruling 338: the .deb and the .rpm both install Lintel here; there is no AppImage.
const LINUX_PROGRAM: &str = "/usr/bin/lintel";

fn linux_script(program: &Path) -> String {
    format!(
        "#!/bin/sh\n{MARKER}\nprogram={}\n{LINUX_LAUNCH}",
        shell_quote(program)
    )
}

fn shell_quote(path: &Path) -> String {
    format!("'{}'", path.to_string_lossy().replace('\'', r"'\''"))
}

/// Installs the `lintel` command for this user and resolves to its path.
pub fn install_cli() -> Result<String, UiError> {
    let exe = std::env::current_exe().map_err(|e| own_program_not_found(e.to_string()))?;
    let path = install_cli_in(&home()?, TargetOs::current(), &exe)?;
    Ok(path.display().to_string())
}

/// The folder the command goes in for this user.
fn cli_folder(home: &Path, os: TargetOs) -> PathBuf {
    let (relative, _) = cli_script(os, Path::new(""));
    home.join(relative.parent().unwrap_or(Path::new("")))
}

fn install_cli_in(home: &Path, os: TargetOs, exe_path: &Path) -> Result<PathBuf, UiError> {
    let (relative, script) = cli_script(os, exe_path);
    let path = home.join(relative);
    let failed = |e: io::Error| cli_not_installed(e.to_string());
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).map_err(failed)?;
    }
    if !may_replace(&path).map_err(failed)? {
        return Err(cli_not_replaced(path.display().to_string()));
    }
    write_atomic(&path, script.as_bytes(), executable()).map_err(failed)?;
    Ok(path)
}

/// True when nothing is at `path` or it is a script Lintel wrote. A link is never
/// replaced, even one to Lintel's own script (Ruling 247).
fn may_replace(path: &Path) -> io::Result<bool> {
    let meta = match fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(true),
        Err(e) => return Err(e),
    };
    if !meta.is_file() {
        return Ok(false);
    }
    let mut head = Vec::new();
    fs::File::open(path)?.take(512).read_to_end(&mut head)?;
    let head = String::from_utf8_lossy(&head);
    Ok(head.lines().take(3).any(|line| line.contains(MARKER)))
}

#[cfg(unix)]
fn executable() -> Option<fs::Permissions> {
    use std::os::unix::fs::PermissionsExt;
    Some(fs::Permissions::from_mode(0o755))
}

#[cfg(not(unix))]
fn executable() -> Option<fs::Permissions> {
    None
}

fn home() -> Result<PathBuf, UiError> {
    // Debug builds only, so a manual check can install somewhere other than the real home.
    if cfg!(debug_assertions) {
        if let Some(home) = std::env::var_os("LINTEL_DEBUG_HOME") {
            return Ok(PathBuf::from(home));
        }
    }
    std::env::home_dir().ok_or_else(no_home_folder)
}

/// Whether the command's folder is on the PATH a terminal gets.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum OnPath {
    Yes,
    No,
    /// The PATH could not be read.
    Unknown,
}

fn folder_on_path(dir: &Path, search_path: Option<&OsStr>) -> OnPath {
    match search_path {
        Some(search) if std::env::split_paths(search).any(|entry| same_dir(&entry, dir)) => {
            OnPath::Yes
        }
        Some(_) => OnPath::No,
        None => OnPath::Unknown,
    }
}

fn same_dir(a: &Path, b: &Path) -> bool {
    if cfg!(windows) {
        a.to_string_lossy()
            .trim_end_matches(['\\', '/'])
            .to_lowercase()
            == b.to_string_lossy()
                .trim_end_matches(['\\', '/'])
                .to_lowercase()
    } else {
        a == b
    }
}

/// `folder` is the command's folder as shown; `made_folder` is whether this install created it.
/// One whole sentence per case, so a translation can order each its own way (spec item 6).
fn install_message(
    os: TargetOs,
    path: &str,
    folder: &str,
    on_path: OnPath,
    made_folder: bool,
) -> UiError {
    // Ruling 253: a Linux desktop session's PATH was set before the folder existed.
    let new_terminal = os == TargetOs::Linux && made_folder;
    let (path, folder) = (path.to_owned(), folder.to_owned());
    match (on_path, new_terminal) {
        (OnPath::Yes, false) => UiError::new(
            "os.cliInstalled",
            "Installed the lintel command at {path}.",
            [("path", path)],
        ),
        (OnPath::Yes, true) => UiError::new(
            "os.cliInstalledNewTerminal",
            "Installed the lintel command at {path}. Open a new terminal (or log in again) to use it.",
            [("path", path)],
        ),
        (OnPath::No, false) => UiError::new(
            "os.cliInstalledAddToPath",
            "Installed the lintel command at {path}. Add {folder} to your PATH.",
            [("path", path), ("folder", folder)],
        ),
        (OnPath::No, true) => UiError::new(
            "os.cliInstalledAddToPathNewTerminal",
            "Installed the lintel command at {path}. Add {folder} to your PATH. Open a new terminal (or log in again) to use it.",
            [("path", path), ("folder", folder)],
        ),
        (OnPath::Unknown, false) => UiError::new(
            "os.cliInstalledMaybeAddToPath",
            "Installed the lintel command at {path}. If `lintel` is not found, add {folder} to your PATH.",
            [("path", path), ("folder", folder)],
        ),
        (OnPath::Unknown, true) => UiError::new(
            "os.cliInstalledMaybeAddToPathNewTerminal",
            "Installed the lintel command at {path}. If `lintel` is not found, add {folder} to your PATH. Open a new terminal (or log in again) to use it.",
            [("path", path), ("folder", folder)],
        ),
    }
}

fn own_program_not_found(reason: String) -> UiError {
    UiError::new(
        "os.ownProgramNotFound",
        "Could not find Lintel's own program: {reason}",
        [("reason", reason)],
    )
}

fn cli_not_installed(reason: String) -> UiError {
    UiError::new(
        "os.cliNotInstalled",
        "Could not install the lintel command: {reason}",
        [("reason", reason)],
    )
}

fn cli_not_replaced(path: String) -> UiError {
    UiError::new(
        "os.cliNotReplaced",
        "A different `lintel` already exists at {path}, so it was not replaced.",
        [("path", path)],
    )
}

fn no_home_folder() -> UiError {
    UiError::new(
        "os.noHomeFolder",
        "Lintel could not find your home folder.",
        [],
    )
}

fn unknown_action(action: String) -> UiError {
    UiError::new(
        "os.unknownAction",
        "Lintel does not know the action {action}.",
        [("action", action)],
    )
}

// Ruling 83: built and tested on every OS, though only Windows or Linux shows each.
#[cfg_attr(not(windows), allow(dead_code))]
fn default_apps_not_opened(reason: String) -> UiError {
    UiError::new(
        "os.defaultAppsNotOpened",
        "Could not open the Default apps settings: {reason}",
        [("reason", reason)],
    )
}

#[cfg_attr(any(target_os = "macos", windows), allow(dead_code))]
fn xdg_mime_not_run(reason: String) -> UiError {
    UiError::new(
        "os.xdgMimeNotRun",
        "Could not run xdg-mime: {reason}",
        [("reason", reason)],
    )
}

#[cfg_attr(any(target_os = "macos", windows), allow(dead_code))]
fn xdg_mime_refused(status: String) -> UiError {
    UiError::new(
        "os.xdgMimeRefused",
        "xdg-mime could not make Lintel the default ({status}).",
        [("status", status)],
    )
}

/// The PATH a terminal gets. On macOS and Linux an app started from the desktop has a bare
/// PATH, so the login shell is asked (Ruling 246).
#[cfg(unix)]
fn user_search_path() -> Option<OsString> {
    login_shell_path(&std::env::var_os("SHELL")?, PROBE_TIMEOUT).map(OsString::from)
}

#[cfg(not(unix))]
fn user_search_path() -> Option<OsString> {
    std::env::var_os("PATH")
}

#[cfg(unix)]
fn login_shell_path(shell: &OsStr, timeout: Duration) -> Option<String> {
    use std::process::{Command, Stdio};
    // Interactive too, since zsh reads ~/.zshrc only then (Ruling 253).
    let command = format!("printf '{PATH_START}%s{PATH_END}' \"$PATH\"");
    let mut child = Command::new(shell)
        .args(["-l", "-i", "-c", &command])
        .env("TERM", "dumb")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let mut stdout = child.stdout.take()?;
    let (sent, received) = std::sync::mpsc::channel();
    // A thread, so a shell that never closes its output cannot hold up the timeout.
    std::thread::spawn(move || {
        let mut out = Vec::new();
        let _ = sent.send(stdout.read_to_end(&mut out).map(|_| out));
    });
    let output = received.recv_timeout(timeout).ok().and_then(Result::ok);
    let _ = child.kill();
    let _ = child.wait();
    let text = String::from_utf8_lossy(&output?).into_owned();
    // The markers set PATH apart from whatever rc files print.
    let start = text.rfind(PATH_START)? + PATH_START.len();
    let len = text[start..].find(PATH_END)?;
    let path = &text[start..start + len];
    (!path.is_empty()).then(|| path.to_owned())
}

/// Makes Lintel the default app for Markdown files. Windows apps may not do this
/// themselves, so there it opens the Default apps settings page.
#[cfg(target_os = "macos")]
pub fn make_default_handler() -> Result<(), UiError> {
    launch_services::make_default("net.daringfireball.markdown", BUNDLE_ID)
}

#[cfg(windows)]
pub fn make_default_handler() -> Result<(), UiError> {
    tauri_plugin_opener::open_url("ms-settings:defaultapps", None::<&str>)
        .map_err(|e| default_apps_not_opened(e.to_string()))
}

#[cfg(not(any(target_os = "macos", windows)))]
pub fn make_default_handler() -> Result<(), UiError> {
    let (program, args) = xdg_mime_default();
    let status = std::process::Command::new(program)
        .args(args)
        .status()
        .map_err(|e| xdg_mime_not_run(e.to_string()))?;
    if status.success() {
        Ok(())
    } else {
        Err(xdg_mime_refused(status.to_string()))
    }
}

#[cfg(target_os = "macos")]
mod launch_services {
    use core_foundation::base::TCFType;
    use core_foundation::string::{CFString, CFStringRef};

    use crate::ui_error::UiError;

    // core-foundation does not export these.
    const K_LS_ROLES_ALL: u32 = 0xFFFF_FFFF;
    const K_LS_APPLICATION_NOT_FOUND_ERR: i32 = -10814;

    #[link(name = "CoreServices", kind = "framework")]
    extern "C" {
        fn LSSetDefaultRoleHandlerForContentType(
            content_type: CFStringRef,
            role: u32,
            handler_bundle_id: CFStringRef,
        ) -> i32;
    }

    pub fn make_default(content_type: &str, bundle_id: &str) -> Result<(), UiError> {
        let content_type = CFString::new(content_type);
        let bundle_id = CFString::new(bundle_id);
        // SAFETY: both CFStrings outlive the call, which does not keep them.
        let status = unsafe {
            LSSetDefaultRoleHandlerForContentType(
                content_type.as_concrete_TypeRef(),
                K_LS_ROLES_ALL,
                bundle_id.as_concrete_TypeRef(),
            )
        };
        result(status)
    }

    pub fn result(status: i32) -> Result<(), UiError> {
        match status {
            0 => Ok(()),
            K_LS_APPLICATION_NOT_FOUND_ERR => Err(UiError::new(
                "os.appNotFound",
                "macOS does not know where Lintel is installed. Open Lintel from your Applications folder, then try again.",
                [],
            )),
            other => Err(UiError::new(
                "os.launchServicesFailed",
                "macOS could not make Lintel the default (error {status}).",
                [("status", other.to_string())],
            )),
        }
    }
}

// Ruling 342: the entry the package installs, so no second launcher is written.
#[cfg(any(test, not(any(target_os = "macos", windows))))]
fn xdg_mime_default() -> (&'static str, [&'static str; 3]) {
    ("xdg-mime", ["default", "Lintel.desktop", "text/markdown"])
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum OsAction {
    InstallCli,
    MakeDefault,
}

impl OsAction {
    fn named(name: &str) -> Option<Self> {
        match name {
            "install-cli" => Some(Self::InstallCli),
            "make-default" => Some(Self::MakeDefault),
            _ => None,
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OsActionRequest {
    action: String,
    request_id: String,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct OsActionResult {
    request_id: String,
    ok: bool,
    /// Rust's words for a success as well as a failure (Ruling 78).
    #[serde(flatten)]
    outcome: UiError,
}

/// Settings has no app commands (Ruling 160), so its buttons ask by event (Ruling 245).
pub fn listen_for_os_actions<R: Runtime>(app: &AppHandle<R>) {
    answer_os_actions(app, run_action);
}

fn answer_os_actions<R, F>(app: &AppHandle<R>, run: F)
where
    R: Runtime,
    F: Fn(OsAction) -> Result<UiError, UiError> + Send + Sync + 'static,
{
    let run = Arc::new(run);
    let handle = app.clone();
    app.listen(OS_ACTION, move |event| {
        let Ok(request) = serde_json::from_str::<OsActionRequest>(event.payload()) else {
            eprintln!("Ignored a malformed {OS_ACTION}: {}", event.payload());
            return;
        };
        let (handle, run) = (handle.clone(), Arc::clone(&run));
        // The PATH probe can take 2 s, and the emitter waits for its listeners.
        std::thread::spawn(move || {
            let outcome = match OsAction::named(&request.action) {
                Some(action) => run(action),
                None => Err(unknown_action(request.action)),
            };
            let (ok, outcome) = match outcome {
                Ok(outcome) => (true, outcome),
                Err(outcome) => (false, outcome),
            };
            let result = OsActionResult {
                request_id: request.request_id,
                ok,
                outcome,
            };
            if let Err(err) = handle.emit_to(crate::SETTINGS, OS_ACTION_RESULT, result) {
                eprintln!("Could not answer Settings: {err}");
            }
        });
    });
}

fn run_action(action: OsAction) -> Result<UiError, UiError> {
    match action {
        OsAction::InstallCli => {
            let made_folder = !cli_folder(&home()?, TargetOs::current()).is_dir();
            let path = install_cli()?;
            let dir = Path::new(&path).parent().unwrap_or(Path::new(""));
            let shown = match TargetOs::current() {
                TargetOs::Windows => dir.display().to_string(),
                _ => "~/.local/bin".to_owned(),
            };
            let on_path = folder_on_path(dir, user_search_path().as_deref());
            Ok(install_message(
                TargetOs::current(),
                &path,
                &shown,
                on_path,
                made_folder,
            ))
        }
        // Settings words the success itself (Default apps opens on Windows).
        OsAction::MakeDefault => make_default_handler().map(|()| UiError::plain(String::new())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Mutex;
    use std::time::{Duration, Instant};

    /// A fresh empty folder per test, so tests can run in parallel. Removed when dropped.
    struct TempDir(PathBuf);

    impl std::ops::Deref for TempDir {
        type Target = Path;
        fn deref(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn temp_dir() -> TempDir {
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        let dir = std::env::temp_dir().join(format!(
            "lintel-os-test-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::SeqCst)
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        TempDir(dir)
    }

    #[test]
    fn test_folders_are_removed_afterwards() {
        let dir = temp_dir();
        fs::write(dir.join("file"), "x").unwrap();
        let path = dir.to_path_buf();
        drop(dir);
        assert!(!path.exists());
    }

    #[test]
    fn settings_and_rust_use_the_same_event_names() {
        assert_eq!(OS_ACTION, "lintel://os-action");
        assert_eq!(OS_ACTION_RESULT, "lintel://os-action-result");
        let ipc = include_str!("../../src/lib/ipc.ts");
        assert!(ipc.contains("export const OS_ACTION = 'lintel://os-action';"));
        assert!(ipc.contains("export const OS_ACTION_RESULT = 'lintel://os-action-result';"));
    }

    fn mac_script() -> String {
        cli_script(TargetOs::MacOs, Path::new("/x/lintel")).1
    }

    #[test]
    fn macos_script_opens_files_in_the_background_from_local_bin() {
        let (path, script) = cli_script(TargetOs::MacOs, Path::new("/x/lintel"));
        assert_eq!(path, PathBuf::from(".local/bin/lintel"));
        assert!(
            script.starts_with("#!/bin/sh\n# Installed by Lintel\n"),
            "{script}"
        );
        assert!(
            script.ends_with("\nexec open -g -b com.robgaskell.lintel \"$@\"\n"),
            "{script}"
        );
    }

    #[test]
    fn the_script_opens_this_app_by_its_bundle_id() {
        let conf: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        assert_eq!(conf["identifier"], BUNDLE_ID);
        assert!(mac_script().contains(&format!("-b {BUNDLE_ID} ")));
    }

    #[test]
    fn windows_script_is_a_cmd_in_windows_apps_calling_the_exe() {
        let exe = Path::new(r"C:\Program Files\Lintel\lintel.exe");
        let (path, script) = cli_script(TargetOs::Windows, exe);
        assert_eq!(
            path,
            PathBuf::from("AppData/Local/Microsoft/WindowsApps/lintel.cmd")
        );
        assert!(script.starts_with("@echo off\r\nrem # Installed by Lintel\r\n"));
        assert!(script.contains("start \"\" \"C:\\Program Files\\Lintel\\lintel.exe\" %*\r\n"));
    }

    fn profile_dirs() -> Vec<(&'static str, OsString)> {
        vec![
            ("LOCALAPPDATA", r"C:\Users\José\AppData\Local".into()),
            ("USERPROFILE", r"C:\Users\José".into()),
        ]
    }

    // cmd.exe reads a .cmd in the console's code page, not UTF-8 (Ruling 252).
    #[test]
    fn windows_script_names_a_per_user_exe_through_localappdata() {
        let exe = Path::new(r"C:\Users\José\AppData\Local\Lintel\lintel.exe");
        assert_eq!(
            windows_cmd(exe, &profile_dirs()),
            "@echo off\r\nrem # Installed by Lintel\r\nstart \"\" \"%LOCALAPPDATA%\\Lintel\\lintel.exe\" %*\r\n"
        );
    }

    #[test]
    fn windows_script_names_an_exe_elsewhere_in_the_profile_through_userprofile() {
        let exe = Path::new(r"c:\users\josé\Apps\Lintel\lintel.exe");
        let script = windows_cmd(exe, &profile_dirs());
        assert!(script.is_ascii(), "{script}");
        assert!(
            script.contains("start \"\" \"%USERPROFILE%\\Apps\\Lintel\\lintel.exe\" %*\r\n"),
            "{script}"
        );
    }

    #[test]
    fn windows_script_switches_to_utf8_for_an_exe_outside_the_profile() {
        let exe = Path::new(r"D:\Programme\Lintel – Éditeur\lintel.exe");
        assert_eq!(
            windows_cmd(exe, &profile_dirs()),
            concat!(
                "@echo off\r\n",
                "rem # Installed by Lintel\r\n",
                "setlocal\r\n",
                "for /f \"tokens=2 delims=:.\" %%c in ('chcp') do set \"LINTEL_CP=%%c\"\r\n",
                "chcp 65001 >nul\r\n",
                "start \"\" \"D:\\Programme\\Lintel – Éditeur\\lintel.exe\" %*\r\n",
                "chcp %LINTEL_CP% >nul\r\n",
            )
        );
    }

    #[test]
    fn windows_script_switches_to_utf8_for_a_non_ascii_tail_under_a_profile_variable() {
        let exe = Path::new(r"C:\Users\José\AppData\Local\Lintel Éditeur\lintel.exe");
        let script = windows_cmd(exe, &profile_dirs());
        assert!(script.contains("chcp 65001 >nul\r\n"), "{script}");
        assert!(
            script.contains("start \"\" \"%LOCALAPPDATA%\\Lintel Éditeur\\lintel.exe\" %*\r\n"),
            "{script}"
        );
    }

    #[test]
    fn windows_script_does_not_take_a_lookalike_folder_for_the_profile() {
        let exe = Path::new(r"C:\Users\JoséX\lintel.exe");
        let script = windows_cmd(exe, &profile_dirs());
        assert!(
            script.contains(r#""C:\Users\JoséX\lintel.exe" %*"#),
            "{script}"
        );
        assert!(script.contains("chcp 65001"), "{script}");
    }

    #[test]
    fn windows_script_keeps_a_percent_sign_in_the_exe_path() {
        let script = windows_cmd(Path::new(r"C:\100%\lintel.exe"), &profile_dirs());
        assert!(script.contains(r#""C:\100%%\lintel.exe" %*"#), "{script}");
        let script = windows_cmd(
            Path::new(r"C:\Users\José\AppData\Local\100%\lintel.exe"),
            &profile_dirs(),
        );
        assert!(
            script.contains(r#""%LOCALAPPDATA%\100%%\lintel.exe" %*"#),
            "{script}"
        );
    }

    #[test]
    fn linux_script_calls_the_installed_package_program() {
        let (path, script) = cli_script(TargetOs::Linux, Path::new("/tmp/.mount_x/lintel"));
        assert_eq!(path, PathBuf::from(".local/bin/lintel"));
        assert!(
            script.starts_with("#!/bin/sh\n# Installed by Lintel\nprogram='/usr/bin/lintel'\n"),
            "{script}"
        );
    }

    // Runs the Linux script against a stand-in Lintel that records its arguments.
    #[cfg(unix)]
    struct LinuxRun {
        dir: TempDir,
        program: PathBuf,
    }

    #[cfg(unix)]
    impl LinuxRun {
        fn new() -> Self {
            let dir = temp_dir();
            fs::create_dir_all(dir.join("bin")).unwrap();
            let program = dir.join("lintel");
            let record =
                "#!/bin/sh\nprintf '%s\\n' \"$@\" > \"$LOG.tmp\"\n/bin/mv \"$LOG.tmp\" \"$LOG\"\n";
            write_program(&program, record);
            Self { dir, program }
        }

        fn run(&self, program: &Path, path: &str) -> std::process::Output {
            let script = self.dir.join("lintel-command");
            fs::write(&script, linux_script(program)).unwrap();
            std::process::Command::new("/bin/sh")
                .arg(&script)
                .arg("a b.md")
                .env("PATH", path)
                .env("LOG", self.log())
                .output()
                .unwrap()
        }

        fn log(&self) -> PathBuf {
            self.dir.join("log")
        }

        fn wait_for_log(&self) -> String {
            let start = Instant::now();
            while !self.log().exists() && start.elapsed() < Duration::from_secs(5) {
                std::thread::sleep(Duration::from_millis(10));
            }
            fs::read_to_string(self.log()).unwrap_or_default()
        }
    }

    // Ruling 253: detached, so closing the terminal never takes Lintel with it.
    #[cfg(unix)]
    #[test]
    fn linux_script_starts_lintel_in_its_own_session_through_setsid() {
        let run = LinuxRun::new();
        let setsid = "#!/bin/sh\nprintf '%s\\n' \"$@\" > \"$LOG\"\n";
        write_program(&run.dir.join("bin/setsid"), setsid);
        let path = format!("{}:/usr/bin:/bin", run.dir.join("bin").display());
        let output = run.run(&run.program, &path);
        assert!(output.status.success(), "{output:?}");
        assert_eq!(
            fs::read_to_string(run.log()).unwrap(),
            format!("-f\n{}\na b.md\n", run.program.display())
        );
    }

    #[cfg(unix)]
    #[test]
    fn linux_script_falls_back_to_nohup_in_the_background() {
        let run = LinuxRun::new();
        // Only nohup on PATH, so the script cannot find setsid.
        let nohup = ["/usr/bin/nohup", "/bin/nohup"]
            .into_iter()
            .find(|p| Path::new(p).exists())
            .unwrap();
        std::os::unix::fs::symlink(nohup, run.dir.join("bin/nohup")).unwrap();
        let output = run.run(&run.program, &run.dir.join("bin").display().to_string());
        assert!(output.status.success(), "{output:?}");
        assert!(
            output.stdout.is_empty() && output.stderr.is_empty(),
            "{output:?}"
        );
        assert_eq!(run.wait_for_log(), "a b.md\n");
    }

    // The program sleeps and writes output: a script that waits or leaks it is caught.
    #[cfg(unix)]
    #[test]
    fn linux_nohup_fallback_returns_at_once_and_prints_nothing() {
        let run = LinuxRun::new();
        let nohup = ["/usr/bin/nohup", "/bin/nohup"]
            .into_iter()
            .find(|p| Path::new(p).exists())
            .unwrap();
        std::os::unix::fs::symlink(nohup, run.dir.join("bin/nohup")).unwrap();
        let chatty = run.dir.join("chatty");
        write_program(&chatty, "#!/bin/sh\necho out\necho err >&2\n/bin/sleep 3\n");
        let start = Instant::now();
        let output = run.run(&chatty, &run.dir.join("bin").display().to_string());
        assert!(start.elapsed() < Duration::from_millis(1500), "{output:?}");
        assert!(output.status.success(), "{output:?}");
        assert!(
            output.stdout.is_empty() && output.stderr.is_empty(),
            "{output:?}"
        );
    }

    #[cfg(unix)]
    #[test]
    fn linux_script_says_when_lintel_is_missing() {
        let run = LinuxRun::new();
        let missing = run.dir.join("gone");
        let output = run.run(&missing, "/usr/bin:/bin");
        assert_eq!(output.status.code(), Some(127));
        assert_eq!(
            String::from_utf8_lossy(&output.stderr),
            format!("lintel: Lintel is not installed at {}\n", missing.display())
        );
    }

    // A stand-in `open` records its arguments, so the test never reaches LaunchServices.
    #[cfg(unix)]
    #[test]
    fn macos_script_passes_absolute_paths_and_returns_open_s_status() {
        use std::process::Command;
        let dir = temp_dir();
        let bin = dir.join("bin");
        let work = dir.join("work");
        fs::create_dir_all(&bin).unwrap();
        fs::create_dir_all(&work).unwrap();
        let open = "#!/bin/sh\nprintf '%s\\n' \"$@\" > \"$LOG\"\nexit 3\n";
        write_program(&bin.join("open"), open);
        let script = dir.join("lintel");
        fs::write(&script, mac_script()).unwrap();

        let status = Command::new("/bin/sh")
            .arg(&script)
            .args(["a.md", "-n.md", "/abs/b.md", "sub dir/c.md", "--"])
            .current_dir(&work)
            .env_remove("PWD")
            .env("PATH", format!("{}:/usr/bin:/bin", bin.display()))
            .env("LOG", dir.join("log"))
            .status()
            .unwrap();

        assert_eq!(status.code(), Some(3));
        let cwd = fs::canonicalize(&work).unwrap();
        let cwd = cwd.display();
        let expected = format!(
            "-g\n-b\ncom.robgaskell.lintel\n{cwd}/a.md\n{cwd}/-n.md\n/abs/b.md\n{cwd}/sub dir/c.md\n{cwd}/--\n"
        );
        assert_eq!(fs::read_to_string(dir.join("log")).unwrap(), expected);
    }

    fn install(home: &Path) -> Result<PathBuf, UiError> {
        install_cli_in(home, TargetOs::MacOs, Path::new("/x/lintel"))
    }

    #[test]
    fn cli_folder_is_where_install_puts_the_command() {
        let home = temp_dir();
        for os in [TargetOs::MacOs, TargetOs::Windows, TargetOs::Linux] {
            let path = install_cli_in(&home, os, Path::new("x")).unwrap();
            assert_eq!(
                Some(cli_folder(&home, os).as_path()),
                path.parent(),
                "{os:?}"
            );
        }
    }

    #[test]
    fn install_creates_the_folder_and_writes_the_script() {
        let home = temp_dir();
        let path = install(&home).unwrap();
        assert_eq!(path, home.join(".local/bin/lintel"));
        assert_eq!(fs::read_to_string(&path).unwrap(), mac_script());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(&path).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o755);
        }
    }

    #[test]
    fn install_replaces_a_script_lintel_wrote_before() {
        let home = temp_dir();
        let path = home.join(".local/bin/lintel");
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, "#!/bin/sh\n# Installed by Lintel\nexec old \"$@\"\n").unwrap();
        install(&home).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), mac_script());
    }

    fn refusal(path: &Path) -> String {
        format!(
            "A different `lintel` already exists at {}, so it was not replaced.",
            path.display()
        )
    }

    #[test]
    fn install_leaves_a_different_lintel_alone() {
        let home = temp_dir();
        let path = home.join(".local/bin/lintel");
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        // The marker below the first lines does not count.
        let other = "#!/bin/sh\n# another tool\n\n\necho '# Installed by Lintel'\n";
        fs::write(&path, other).unwrap();
        assert_eq!(
            install(&home).map_err(|err| err.message),
            Err(refusal(&path))
        );
        assert_eq!(fs::read_to_string(&path).unwrap(), other);
    }

    #[test]
    fn install_leaves_a_folder_named_lintel_alone() {
        let home = temp_dir();
        let path = home.join(".local/bin/lintel");
        fs::create_dir_all(&path).unwrap();
        assert_eq!(
            install(&home).map_err(|err| err.message),
            Err(refusal(&path))
        );
        assert!(path.is_dir());
    }

    #[cfg(unix)]
    #[test]
    fn install_never_writes_through_a_symlink() {
        let home = temp_dir();
        let path = home.join(".local/bin/lintel");
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        // Even a link to a script Lintel wrote stays as it is.
        let target = home.join("dev-lintel");
        let ours = "#!/bin/sh\n# Installed by Lintel\nexec dev \"$@\"\n";
        fs::write(&target, ours).unwrap();
        std::os::unix::fs::symlink(&target, &path).unwrap();
        assert_eq!(
            install(&home).map_err(|err| err.message),
            Err(refusal(&path))
        );
        assert_eq!(fs::read_to_string(&target).unwrap(), ours);
        assert!(fs::symlink_metadata(&path)
            .unwrap()
            .file_type()
            .is_symlink());
    }

    #[test]
    fn install_reports_a_folder_it_cannot_make() {
        let home = temp_dir();
        fs::write(home.join(".local"), "a file where the folder goes").unwrap();
        let err = install(&home).unwrap_err().message;
        assert!(
            err.starts_with("Could not install the lintel command: "),
            "{err}"
        );
    }

    fn search_path(dirs: &[&str]) -> std::ffi::OsString {
        std::env::join_paths(dirs).unwrap()
    }

    #[test]
    fn the_folder_is_on_path_when_any_entry_names_it() {
        let dir = Path::new("/h/.local/bin");
        for dirs in [["/usr/bin", "/h/.local/bin"], ["/h/.local/bin/", "/bin"]] {
            let path = search_path(&dirs);
            assert_eq!(folder_on_path(dir, Some(&path)), OnPath::Yes, "{dirs:?}");
        }
    }

    #[test]
    fn the_folder_is_missing_from_path_when_no_entry_names_it() {
        let path = search_path(&["/usr/bin", "/h/.local/binx"]);
        assert_eq!(
            folder_on_path(Path::new("/h/.local/bin"), Some(&path)),
            OnPath::No
        );
    }

    #[test]
    fn the_folder_is_unknown_when_path_could_not_be_read() {
        assert_eq!(
            folder_on_path(Path::new("/h/.local/bin"), None),
            OnPath::Unknown
        );
    }

    fn installed(os: TargetOs, on_path: OnPath, made_folder: bool) -> serde_json::Value {
        let message = install_message(
            os,
            "/h/.local/bin/lintel",
            "~/.local/bin",
            on_path,
            made_folder,
        );
        serde_json::to_value(message).unwrap()
    }

    // One whole sentence per case (spec item 6), each worded as before.
    #[test]
    fn install_message_names_the_path_then_the_hint() {
        let path = "/h/.local/bin/lintel";
        let folder = "~/.local/bin";
        assert_eq!(
            installed(TargetOs::MacOs, OnPath::Yes, true),
            serde_json::json!({"code": "os.cliInstalled", "args": {"path": path},
                "message": "Installed the lintel command at /h/.local/bin/lintel."})
        );
        assert_eq!(
            installed(TargetOs::MacOs, OnPath::No, false),
            serde_json::json!({"code": "os.cliInstalledAddToPath", "args": {"path": path, "folder": folder},
                "message": "Installed the lintel command at /h/.local/bin/lintel. Add ~/.local/bin to your PATH."})
        );
        assert_eq!(
            installed(TargetOs::Windows, OnPath::Unknown, true),
            serde_json::json!({"code": "os.cliInstalledMaybeAddToPath", "args": {"path": path, "folder": folder},
                "message": "Installed the lintel command at /h/.local/bin/lintel. If `lintel` is not found, add ~/.local/bin to your PATH."})
        );
    }

    // Ruling 253: the desktop session's PATH was set before the folder existed.
    #[test]
    fn linux_message_says_to_open_a_new_terminal_when_the_folder_is_new() {
        let path = "/h/.local/bin/lintel";
        let folder = "~/.local/bin";
        assert_eq!(
            installed(TargetOs::Linux, OnPath::Yes, true),
            serde_json::json!({"code": "os.cliInstalledNewTerminal", "args": {"path": path},
                "message": "Installed the lintel command at /h/.local/bin/lintel. Open a new terminal (or log in again) to use it."})
        );
        assert_eq!(
            installed(TargetOs::Linux, OnPath::No, true),
            serde_json::json!({"code": "os.cliInstalledAddToPathNewTerminal", "args": {"path": path, "folder": folder},
                "message": "Installed the lintel command at /h/.local/bin/lintel. Add ~/.local/bin to your PATH. Open a new terminal (or log in again) to use it."})
        );
        assert_eq!(
            installed(TargetOs::Linux, OnPath::Unknown, true),
            serde_json::json!({"code": "os.cliInstalledMaybeAddToPathNewTerminal", "args": {"path": path, "folder": folder},
                "message": "Installed the lintel command at /h/.local/bin/lintel. If `lintel` is not found, add ~/.local/bin to your PATH. Open a new terminal (or log in again) to use it."})
        );
        assert_eq!(
            installed(TargetOs::Linux, OnPath::Yes, false),
            installed(TargetOs::MacOs, OnPath::Yes, false)
        );
    }

    // Ruling 83: the Windows and Linux texts are built here too, so every OS tests them.
    #[test]
    fn errors_serialise_with_their_code_args_and_english() {
        let cases = [
            (
                own_program_not_found("gone".to_owned()),
                serde_json::json!({"code": "os.ownProgramNotFound", "args": {"reason": "gone"},
                    "message": "Could not find Lintel's own program: gone"}),
            ),
            (
                cli_not_installed("denied".to_owned()),
                serde_json::json!({"code": "os.cliNotInstalled", "args": {"reason": "denied"},
                    "message": "Could not install the lintel command: denied"}),
            ),
            (
                cli_not_replaced("/h/.local/bin/lintel".to_owned()),
                serde_json::json!({"code": "os.cliNotReplaced", "args": {"path": "/h/.local/bin/lintel"},
                    "message": "A different `lintel` already exists at /h/.local/bin/lintel, so it was not replaced."}),
            ),
            (
                no_home_folder(),
                serde_json::json!({"code": "os.noHomeFolder", "args": {},
                    "message": "Lintel could not find your home folder."}),
            ),
            (
                unknown_action("format-disk".to_owned()),
                serde_json::json!({"code": "os.unknownAction", "args": {"action": "format-disk"},
                    "message": "Lintel does not know the action format-disk."}),
            ),
            (
                default_apps_not_opened("denied".to_owned()),
                serde_json::json!({"code": "os.defaultAppsNotOpened", "args": {"reason": "denied"},
                    "message": "Could not open the Default apps settings: denied"}),
            ),
            (
                xdg_mime_not_run("not found".to_owned()),
                serde_json::json!({"code": "os.xdgMimeNotRun", "args": {"reason": "not found"},
                    "message": "Could not run xdg-mime: not found"}),
            ),
            (
                xdg_mime_refused("exit status: 1".to_owned()),
                serde_json::json!({"code": "os.xdgMimeRefused", "args": {"status": "exit status: 1"},
                    "message": "xdg-mime could not make Lintel the default (exit status: 1)."}),
            ),
        ];
        for (err, expected) in cases {
            assert_eq!(serde_json::to_value(&err).unwrap(), expected);
        }
    }

    #[test]
    fn a_refused_install_names_the_path_in_its_args() {
        let home = temp_dir();
        let path = home.join(".local/bin/lintel");
        fs::create_dir_all(&path).unwrap();
        let err = install(&home).unwrap_err();
        assert_eq!(err.code, "os.cliNotReplaced");
        assert_eq!(err.args["path"], path.display().to_string());
    }

    // The folder goes with the shell, so it lives as long as the test holds it.
    #[cfg(unix)]
    fn fake_shell(body: &str) -> (TempDir, PathBuf) {
        let dir = temp_dir();
        let shell = dir.join("shell");
        write_program(&shell, &format!("#!/bin/sh\n{body}\n"));
        (dir, shell)
    }

    // Written by a child: a write handle held here could leak into a process another test
    // is starting, and running the program would then fail with "Text file busy".
    #[cfg(unix)]
    fn write_program(path: &Path, text: &str) {
        use std::io::Write;
        use std::process::{Command, Stdio};
        let mut child = Command::new("/bin/sh")
            .args(["-c", "cat > \"$1\" && chmod 755 \"$1\"", "sh"])
            .arg(path)
            .stdin(Stdio::piped())
            .spawn()
            .unwrap();
        child
            .stdin
            .take()
            .unwrap()
            .write_all(text.as_bytes())
            .unwrap();
        assert!(child.wait().unwrap().success());
    }

    // Ruling 253: interactive too, since zsh reads ~/.zshrc only then.
    #[cfg(unix)]
    #[test]
    fn login_shell_path_asks_an_interactive_login_shell_with_a_dumb_terminal() {
        let (dir, shell) = fake_shell(
            "printf '%s|' \"$1\" \"$2\" \"$3\" \"$TERM\" > \"${0%/*}/asked\"\nPATH=/stub/bin:/usr/bin /bin/sh -c \"$4\"",
        );
        assert_eq!(
            login_shell_path(shell.as_os_str(), PROBE_TIMEOUT).as_deref(),
            Some("/stub/bin:/usr/bin")
        );
        assert_eq!(
            fs::read_to_string(dir.join("asked")).unwrap(),
            "-l|-i|-c|dumb|"
        );
    }

    // Like an rc file that greets, prints half a line and says goodbye on exit.
    #[cfg(unix)]
    #[test]
    fn login_shell_path_ignores_what_rc_files_print() {
        let (_dir, shell) = fake_shell(
            "echo 'Welcome back!'\nprintf 'no newline'\nPATH=/a:/b /bin/sh -c \"$4\"\necho\necho 'Logged out.'",
        );
        assert_eq!(
            login_shell_path(shell.as_os_str(), PROBE_TIMEOUT).as_deref(),
            Some("/a:/b")
        );
    }

    #[cfg(unix)]
    #[test]
    fn login_shell_path_is_none_when_the_shell_prints_no_path() {
        let (_dir, shell) = fake_shell("echo 'nothing useful'");
        assert_eq!(login_shell_path(shell.as_os_str(), PROBE_TIMEOUT), None);
    }

    #[cfg(unix)]
    #[test]
    fn login_shell_path_gives_up_on_a_slow_shell() {
        let (_dir, shell) = fake_shell("exec sleep 10");
        let start = Instant::now();
        assert_eq!(
            login_shell_path(shell.as_os_str(), Duration::from_millis(200)),
            None
        );
        assert!(start.elapsed() < Duration::from_secs(2));
    }

    #[cfg(unix)]
    #[test]
    fn login_shell_path_is_none_without_a_shell() {
        assert_eq!(
            login_shell_path(OsStr::new("/no/such/shell"), PROBE_TIMEOUT),
            None
        );
    }

    // Stands in for stdin being /dev/null: any other stdin gets no PATH out of the shell.
    #[cfg(unix)]
    #[test]
    fn login_shell_path_gives_the_shell_no_stdin() {
        let (_dir, shell) =
            fake_shell("[ /dev/stdin -ef /dev/null ] || exit 0\nPATH=/ok /bin/sh -c \"$4\"");
        assert_eq!(
            login_shell_path(shell.as_os_str(), PROBE_TIMEOUT).as_deref(),
            Some("/ok")
        );
    }

    #[cfg(unix)]
    #[test]
    fn login_shell_path_takes_the_last_start_marker() {
        let (_dir, shell) =
            fake_shell("printf '<<lintel-path>>/from/rc'\nPATH=/real /bin/sh -c \"$4\"");
        assert_eq!(
            login_shell_path(shell.as_os_str(), PROBE_TIMEOUT).as_deref(),
            Some("/real")
        );
    }

    #[cfg(unix)]
    #[test]
    fn login_shell_path_is_none_for_an_empty_path() {
        let (_dir, shell) = fake_shell("PATH= /bin/sh -c \"$4\"");
        assert_eq!(login_shell_path(shell.as_os_str(), PROBE_TIMEOUT), None);
    }

    // The .deb and .rpm install the entry as <productName>.desktop; xdg-mime matches case.
    #[test]
    fn linux_make_default_points_markdown_at_the_packaged_desktop_entry() {
        let conf: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let packaged = format!("{}.desktop", conf["productName"].as_str().unwrap());
        assert_eq!(
            xdg_mime_default(),
            ("xdg-mime", ["default", packaged.as_str(), "text/markdown"])
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn launch_services_errors_say_what_went_wrong() {
        assert_eq!(launch_services::result(0), Ok(()));
        let sent =
            |status| serde_json::to_value(launch_services::result(status).unwrap_err()).unwrap();
        assert_eq!(
            sent(-10814),
            serde_json::json!({"code": "os.appNotFound", "args": {},
                "message": "macOS does not know where Lintel is installed. Open Lintel from your Applications folder, then try again."})
        );
        assert_eq!(
            sent(-50),
            serde_json::json!({"code": "os.launchServicesFailed", "args": {"status": "-50"},
                "message": "macOS could not make Lintel the default (error -50)."})
        );
    }

    // The real home and login shell stay untouched: both come from temp folders.
    #[cfg(unix)]
    #[test]
    fn install_cli_action_reports_the_hint_and_the_new_folder() {
        static ENV: Mutex<()> = Mutex::new(());
        let _env = ENV.lock().unwrap_or_else(|e| e.into_inner());
        let home = temp_dir();
        let bin = home.join(".local/bin");
        let on_path = format!("PATH={}:/usr/bin /bin/sh -c \"$4\"", bin.display());
        let (_on, shell_on) = fake_shell(&on_path);
        let (_off, shell_off) = fake_shell("PATH=/usr/bin /bin/sh -c \"$4\"");
        std::env::set_var("LINTEL_DEBUG_HOME", &*home);
        let ran = |shell: &Path| {
            std::env::set_var("SHELL", shell);
            run_action(OsAction::InstallCli).unwrap().message
        };
        let installed = format!(
            "Installed the lintel command at {}.",
            bin.join("lintel").display()
        );
        let new_terminal = if cfg!(target_os = "linux") {
            " Open a new terminal (or log in again) to use it."
        } else {
            ""
        };

        // First run makes the folder, and the folder is on PATH, so no hint.
        assert_eq!(ran(&shell_on), format!("{installed}{new_terminal}"));
        // Second run finds the folder; PATH lacks it, so the hint names it.
        assert_eq!(
            ran(&shell_off),
            format!("{installed} Add ~/.local/bin to your PATH.")
        );
    }

    mod events {
        use super::*;
        use tauri::test::mock_builder;
        use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

        type Heard = Arc<Mutex<Vec<serde_json::Value>>>;

        fn settings_app() -> (tauri::App<tauri::test::MockRuntime>, Heard) {
            let app = mock_builder().build(crate::test_support::mock_context()).unwrap();
            let settings = WebviewWindowBuilder::new(&app, crate::SETTINGS, WebviewUrl::default())
                .build()
                .unwrap();
            let heard = Heard::default();
            let log = Arc::clone(&heard);
            settings.listen(OS_ACTION_RESULT, move |e| {
                log.lock()
                    .unwrap()
                    .push(serde_json::from_str(e.payload()).unwrap())
            });
            app.listen_any(FLUSH, |_| {});
            (app, heard)
        }

        // An answer sent while another event is being delivered can wait in tauri's
        // queue until the next event that has a listener. Each poll sends one.
        const FLUSH: &str = "test-flush";

        fn wait_for(
            app: &tauri::App<tauri::test::MockRuntime>,
            heard: &Heard,
            count: usize,
        ) -> Vec<serde_json::Value> {
            let start = Instant::now();
            while heard.lock().unwrap().len() < count && start.elapsed() < Duration::from_secs(5) {
                app.emit(FLUSH, ()).unwrap();
                std::thread::sleep(Duration::from_millis(10));
            }
            let mut answers = heard.lock().unwrap().clone();
            answers.sort_by_key(|a| a["requestId"].as_str().unwrap_or_default().to_owned());
            answers
        }

        #[test]
        fn settings_hears_each_action_s_outcome() {
            let (app, heard) = settings_app();
            answer_os_actions(app.handle(), |action| match action {
                OsAction::InstallCli => Ok(UiError::plain("Installed.")),
                OsAction::MakeDefault => Err(UiError::plain("Refused.")),
            });
            let ask = |action: &str, id: &str| {
                let request = serde_json::json!({ "action": action, "requestId": id });
                app.emit(OS_ACTION, request).unwrap();
            };
            ask("install-cli", "r1");
            ask("make-default", "r2");
            ask("format-disk", "r3");

            assert_eq!(
                wait_for(&app, &heard, 3),
                [
                    serde_json::json!({ "requestId": "r1", "ok": true, "code": "uiError.plain", "args": { "text": "Installed." }, "message": "Installed." }),
                    serde_json::json!({ "requestId": "r2", "ok": false, "code": "uiError.plain", "args": { "text": "Refused." }, "message": "Refused." }),
                    serde_json::json!({ "requestId": "r3", "ok": false, "code": "os.unknownAction", "args": { "action": "format-disk" }, "message": "Lintel does not know the action format-disk." }),
                ]
            );
        }

        // Setup's own listener answers too; an unknown action keeps the test off this Mac.
        #[test]
        fn setup_listens_for_settings_actions() {
            let (app, heard) = settings_app();
            app.manage(std::sync::Mutex::new(
                crate::open_queue::OpenQueue::default(),
            ));
            crate::setup_app(&app, Vec::<String>::new(), None);
            let request = serde_json::json!({ "action": "nothing", "requestId": "s1" });
            app.emit(OS_ACTION, request).unwrap();
            assert_eq!(
                wait_for(&app, &heard, 1),
                [
                    serde_json::json!({ "requestId": "s1", "ok": false, "code": "os.unknownAction", "args": { "action": "nothing" }, "message": "Lintel does not know the action nothing." })
                ]
            );
        }
    }
}
