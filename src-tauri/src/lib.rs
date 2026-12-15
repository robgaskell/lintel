mod appearance;
#[cfg(any(windows, test))]
mod browser_keys;
mod files;
mod folder_watch;
mod folders;
mod lint_config;
mod menu_popup;
mod notices;
mod open_queue;
mod os_integration;
mod remote;
mod session;
mod settings;
mod spelling;
mod startup;
#[cfg(test)]
mod test_support;
mod trash;
mod ui_error;
mod updater;
mod watch;
mod windows;

use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tauri::menu::Menu;
use tauri::plugin::Plugin;
use tauri::{AppHandle, Manager, RunEvent, Runtime, Url, Window, WindowEvent};

use open_queue::OpenQueue;

/// Label of the Settings window that the frontend opens (settingsWindow.ts).
const SETTINGS: &str = "settings";

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Before the app finishes launching, so AppKit restores nothing this time either.
    #[cfg(target_os = "macos")]
    startup::disable_appkit_restoration();
    let mut builder = tauri::Builder::default()
        // The default menu's Quit skips the unsaved-changes prompt; the frontend builds the menu.
        .enable_macos_default_menu(false);
    for plugin in app_plugins() {
        builder = builder.plugin_boxed(plugin);
    }
    // Opening a file from Finder or `open -g` must not take focus from the app in front.
    #[cfg(target_os = "macos")]
    {
        builder = builder.activate_ignoring_other_apps(false);
    }
    builder
        .manage(windows::PathRegistry::default())
        .manage(windows::FocusOrder::default())
        .manage(Mutex::new(OpenQueue::default()))
        .manage(settings::SettingsLock::default())
        .manage(lint_config::Searches::default())
        .manage(spelling::PersonalWords::default())
        .on_window_event(windows::on_doc_window_event)
        .setup(|app| {
            app.manage(watch::Watcher::for_app(app.handle().clone()));
            app.manage(folder_watch::FolderWatches::for_app(app.handle().clone()));
            #[cfg(not(test))]
            app.manage(trash::AppTrash(Box::new(trash::OsTrash)));
            let args = std::env::args_os().map(|arg| arg.to_string_lossy().into_owned());
            setup_app(app, args, std::env::current_dir().ok());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            files::normalize_path,
            files::paths_exist,
            files::read_image_as_data_uri,
            files::read_text_file,
            files::write_text_file,
            files::write_binary_file,
            folders::list_folder,
            folders::classify_paths,
            folders::create_file,
            folders::create_folder,
            folders::rename_entry,
            folders::count_markdown,
            folders::trash_entry,
            folder_watch::watch_folder,
            folder_watch::unwatch_folder,
            remote::fetch_remote_image,
            windows::claim_path,
            windows::release_path,
            windows::transfer_path,
            windows::complete_handoff,
            windows::cancel_handoff,
            windows::handoff_status,
            windows::window_at,
            menu_popup::popup_menu,
            appearance::set_window_appearance,
            open_queue::frontend_ready,
            watch::watch_path,
            watch::unwatch_path,
            lint_config::find_lint_config,
            notices::copy_notices,
            settings::update_settings,
            spelling::spell_check,
            spelling::spell_suggest,
            spelling::spell_add_word,
            spelling::spell_remove_word,
            spelling::spell_words,
            updater::update_state,
            updater::install_update
        ])
        .build(tauri::generate_context!())
        .expect("error while building Lintel")
        .run(on_run_event);
}

/// For tests/folder_cap.rs only: list_folder's entry count and `truncated`, or its error.
#[doc(hidden)]
pub fn list_folder_counts(path: String) -> Result<(usize, bool), String> {
    tauri::async_runtime::block_on(folders::list_folder(path))
        .map(|listing| (listing.entries.len(), listing.truncated))
        .map_err(|e| e.message)
}

/// Every plugin, in the order it is registered; plugins set up in this order (Ruling 237).
fn app_plugins<R: Runtime>() -> Vec<Box<dyn Plugin<R>>> {
    let mut plugins: Vec<Box<dyn Plugin<R>>> = vec![
        // First, so a second launch hands over its files and exits before other plugins start.
        Box::new(tauri_plugin_single_instance::init(on_second_instance)),
        Box::new(navigation_guard()),
        Box::new(settings_window()),
        Box::new(tauri_plugin_clipboard_manager::init()),
        Box::new(tauri_plugin_dialog::init()),
        // The preview's own click handler is the one path that opens links.
        Box::new(
            tauri_plugin_opener::Builder::new()
                .open_js_links_on_click(false)
                .build(),
        ),
        Box::new(tauri_plugin_process::init()),
        Box::new(tauri_plugin_store::Builder::default().build()),
        Box::new(tauri_plugin_updater::Builder::new().build()),
    ];
    #[cfg(windows)]
    plugins.push(Box::new(browser_keys::plugin()));
    for plugin in session::geometry_plugins() {
        plugins.push(Box::new(plugin));
    }
    plugins
}

/// Runs once the app is built. `args` and `cwd` are this launch's, `cwd` None when it
/// could not be read.
fn setup_app<R: Runtime>(
    app: &tauri::App<R>,
    args: impl IntoIterator<Item = String>,
    cwd: Option<PathBuf>,
) {
    #[cfg(target_os = "macos")]
    startup::disable_window_tabbing();
    // The run that installed an update relaunched this one.
    let relaunched = updater::take_relaunch_marker(app.handle());
    #[cfg(target_os = "macos")]
    if relaunched {
        startup::activate_app();
    }
    if let Some(window) = app.get_webview_window("main") {
        startup::prepare_main_window(&window);
    }
    os_integration::listen_for_os_actions(app.handle());
    updater::start(app.handle());
    let cwd = cwd.map(|dir| dir.to_string_lossy().into_owned()).unwrap_or_default();
    // A relaunch may carry the last run's file arguments; its session brings those back.
    let mut paths = if relaunched {
        Vec::new()
    } else {
        open_queue::paths_from_args(args, &cwd)
    };
    // Files opened while the last run installed an update (Ruling 349).
    if let Some(file) = open_queue::held_file(app.handle()) {
        paths.extend(open_queue::take_held(&file));
    }
    open_queue::open_from_outside(app.handle(), paths);
}

// The plugin sends "" as `cwd` when the second launch's folder could not be read.
fn on_second_instance<R: Runtime>(app: &AppHandle<R>, args: Vec<String>, cwd: String) {
    open_queue::open_from_outside(app, open_queue::paths_from_args(args, &cwd));
}

fn on_run_event<R: Runtime>(app: &AppHandle<R>, event: RunEvent) {
    // While an update installs, no window closes and the app does not quit (Rulings 351,
    // 353). On macOS a Dock Quit or log out never comes here: tao offers no way to refuse
    // them (known-issues.md).
    match &event {
        RunEvent::ExitRequested { code, api, .. } if updater::holds_exit(app, *code) => {
            api.prevent_exit();
        }
        RunEvent::WindowEvent {
            event: WindowEvent::CloseRequested { api, .. },
            ..
        } if updater::installing(app) => api.prevent_close(),
        _ => {}
    }
    #[cfg(target_os = "macos")]
    if matches!(event, RunEvent::Exit) {
        updater::relaunch_at_exit(app);
    }
    // macOS passes files from Finder, `open` and the Dock here, not through argv.
    #[cfg(target_os = "macos")]
    if let RunEvent::Opened { urls } = event {
        open_queue::open_from_outside(app, open_queue::paths_from_urls(&urls));
    }
}

/// Lets each webview load the app once; any later top-level navigation, even to the
/// app's own URL, is refused. A reload would drop every unsaved edit (Ruling 84).
fn navigation_guard<R: Runtime>() -> tauri::plugin::TauriPlugin<R> {
    let loaded = Arc::new(LoadedWebviews::default());
    let on_destroyed = Arc::clone(&loaded);
    tauri::plugin::Builder::new("navigation-guard")
        .on_navigation(move |webview, url| {
            let dev_url = dev_server(tauri::is_dev(), webview.config().build.dev_url.as_ref());
            loaded.allow(webview.label(), url, dev_url)
        })
        .on_event(move |_, event| {
            // A new window may reuse a closed window's label.
            if let RunEvent::WindowEvent {
                label,
                event: WindowEvent::Destroyed,
                ..
            } = event
            {
                on_destroyed.forget(label);
            }
        })
        .build()
}

/// The Settings window has no menu bar of its own, and closes with the last document
/// window, whose webview runs every menu command (Rulings 142, 190).
fn settings_window<R: Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri::plugin::Builder::new("settings-window")
        .on_window_ready(|window| {
            // macOS has one app-wide menu bar; elsewhere each window shows its own.
            if cfg!(not(target_os = "macos")) && window.label() == SETTINGS {
                if let Err(err) = hide_menu_bar(&window) {
                    eprintln!("Could not hide the Settings menu bar: {err}");
                }
            }
        })
        .on_event(|app, event| {
            if let RunEvent::WindowEvent {
                label,
                event: WindowEvent::Destroyed,
                ..
            } = event
            {
                let open = app.webview_windows();
                on_window_destroyed(label, open.keys().map(String::as_str), || {
                    if let Some(settings) = app.get_webview_window(SETTINGS) {
                        let _ = settings.destroy();
                    }
                });
            }
        })
        .build()
}

// `open` may still list the destroyed window.
fn on_window_destroyed<'a>(
    label: &str,
    open: impl IntoIterator<Item = &'a str>,
    close_settings: impl FnOnce(),
) {
    if label == SETTINGS {
        return;
    }
    let doc_window_left = open.into_iter().any(|other| other != label && other != SETTINGS);
    if !doc_window_left {
        close_settings();
    }
}

// An empty menu of its own, not none: a window with no menu is given the app menu
// again on every rebuild of the menu bar.
fn hide_menu_bar<R: Runtime>(window: &Window<R>) -> tauri::Result<()> {
    window.set_menu(Menu::new(window)?)?;
    window.hide_menu()
}

/// Only `tauri dev` loads from the dev server; built apps serve their own assets.
fn dev_server(is_dev: bool, configured: Option<&Url>) -> Option<&Url> {
    configured.filter(|_| is_dev)
}

/// Labels of the webviews that have already loaded the app.
#[derive(Default)]
struct LoadedWebviews(Mutex<HashSet<String>>);

impl LoadedWebviews {
    fn allow(&self, label: &str, url: &Url, dev_url: Option<&Url>) -> bool {
        // Vite's hot reload navigates the page again, so dev keeps reloads.
        if dev_url.is_some_and(|dev| same_origin(url, dev)) {
            return true;
        }
        same_origin(url, &app_origin()) && self.labels().insert(label.to_owned())
    }

    fn forget(&self, label: &str) {
        self.labels().remove(label);
    }

    fn labels(&self) -> std::sync::MutexGuard<'_, HashSet<String>> {
        self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

fn app_origin() -> Url {
    let origin = if cfg!(windows) {
        "http://tauri.localhost"
    } else {
        "tauri://localhost"
    };
    Url::parse(origin).expect("valid app origin")
}

// Url::origin is opaque for tauri://, so compare the parts.
fn same_origin(a: &Url, b: &Url) -> bool {
    a.scheme() == b.scheme()
        && a.host_str() == b.host_str()
        && a.port_or_known_default() == b.port_or_known_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn registers_single_instance_first_and_the_geometry_plugins_in_order() {
        let names: Vec<String> = app_plugins::<tauri::test::MockRuntime>()
            .iter()
            .map(|plugin| plugin.name().to_owned())
            .collect();
        assert_eq!(names.first().map(String::as_str), Some("single-instance"));
        let at = |name: &str| names.iter().position(|n| n == name).expect(name);
        // The prune edits window-state's file before window-state reads it, and the size
        // keeper's exit hook runs after window-state's save.
        assert!(at("store") < at("prune-geometry"));
        assert!(at("updater") < at("prune-geometry"));
        assert_eq!(
            names[at("prune-geometry")..],
            ["prune-geometry", "window-state", "keep-window-sizes"]
        );
    }

    #[test]
    fn turns_off_browser_keys_on_windows_only() {
        let names: Vec<String> = app_plugins::<tauri::test::MockRuntime>()
            .iter()
            .map(|plugin| plugin.name().to_owned())
            .collect();
        assert_eq!(
            names.iter().any(|name| name == "browser-keys"),
            cfg!(windows)
        );
        // Registered only on Windows, so it is checked as written too; Windows checks out CRLF.
        let lib = include_str!("lib.rs").replace("\r\n", "\n");
        let wiring = concat!(
            "#[cfg(windows)]\n    plugins.push(Box::new(browser_keys::",
            "plugin()));"
        );
        assert_eq!(lib.matches(wiring).count(), 1);
    }

    // Tauri's builder cannot be read back, so its wiring is checked as written.
    #[test]
    fn run_wires_every_open_route_and_launches_without_activating() {
        let source = include_str!("lib.rs");
        for wiring in [
            concat!("tauri_plugin_single_instance::init(", "on_second_instance)"),
            concat!(".run(", "on_run_event)"),
            concat!("setup_app(", "app, args, std::env::current_dir().ok())"),
            concat!("builder = builder.", "activate_ignoring_other_apps(false);"),
        ] {
            assert_eq!(source.matches(wiring).count(), 1, "{wiring}");
        }
    }

    // Their paths are Unix paths.
    #[cfg(not(windows))]
    mod open_routes {
        use super::*;
        use std::path::Path;
        use std::sync::Arc;
        use tauri::test::{mock_builder, MockRuntime};
        use tauri::{Listener, WebviewUrl, WebviewWindowBuilder};

        type Heard = Arc<Mutex<Vec<String>>>;

        // An app whose main window is ready and records the files sent to it.
        fn app() -> (tauri::App<MockRuntime>, Heard) {
            let app = mock_builder()
                .manage(Mutex::new(OpenQueue::default()))
                .build(crate::test_support::mock_context())
                .unwrap();
            let main = WebviewWindowBuilder::new(&app, "main", WebviewUrl::default())
                .build()
                .unwrap();
            let heard = Heard::default();
            let log = Arc::clone(&heard);
            main.listen(open_queue::OPEN_FILES, move |e| {
                log.lock().unwrap().push(e.payload().to_owned())
            });
            open_queue::frontend_ready(main.as_ref().window(), app.state());
            (app, heard)
        }

        fn args(list: &[&str]) -> Vec<String> {
            list.iter().map(|s| s.to_string()).collect()
        }

        #[test]
        fn a_second_launch_opens_its_files_from_its_own_folder() {
            let (app, heard) = app();
            on_second_instance(app.handle(), args(&["lintel", "a.md"]), "/tmp/x".to_owned());
            assert_eq!(*heard.lock().unwrap(), [r#"{"paths":["/tmp/x/a.md"],"folder":null,"folders_not_opened":0}"#]);
        }

        #[test]
        fn setup_opens_the_launch_arguments() {
            let (app, heard) = app();
            setup_app(&app, args(&["lintel", "a.md", "-v"]), Some("/tmp/x".into()));
            assert_eq!(*heard.lock().unwrap(), [r#"{"paths":["/tmp/x/a.md"],"folder":null,"folders_not_opened":0}"#]);
        }

        #[test]
        fn setup_also_opens_the_files_held_while_the_last_run_installed_an_update() {
            let (app, heard) = app();
            let file = open_queue::held_file(app.handle()).unwrap();
            assert!(file.starts_with(std::env::temp_dir()), "{}", file.display());
            let dir = file.parent().unwrap().to_owned();
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(&file, r#"["/tmp/held.md"]"#).unwrap();

            setup_app(&app, args(&["lintel", "a.md"]), Some("/tmp/x".into()));

            assert_eq!(
                *heard.lock().unwrap(),
                [r#"{"paths":["/tmp/x/a.md","/tmp/held.md"],"folder":null,"folders_not_opened":0}"#]
            );
            assert!(!file.exists(), "they open once");
            std::fs::remove_dir_all(&dir).unwrap();
        }

        #[test]
        fn a_relaunch_for_an_update_opens_no_launch_arguments_but_the_held_files() {
            let (app, heard) = app();
            let file = open_queue::held_file(app.handle()).unwrap();
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(&file, r#"["/tmp/held.md"]"#).unwrap();
            let marker = updater::relaunch_marker(app.handle()).unwrap();
            updater::write_relaunch_marker(&marker).unwrap();

            setup_app(&app, args(&["lintel", "a.md", "b.md"]), Some("/tmp/x".into()));

            assert_eq!(*heard.lock().unwrap(), [r#"{"paths":["/tmp/held.md"],"folder":null,"folders_not_opened":0}"#]);
            assert!(!marker.exists(), "once only");
            setup_app(&app, args(&["lintel", "a.md"]), Some("/tmp/x".into()));
            assert_eq!(heard.lock().unwrap().last().unwrap(), r#"{"paths":["/tmp/x/a.md"],"folder":null,"folders_not_opened":0}"#);
        }

        // The payload a window gets for `folder` alone.
        fn folder_event(folder: &Path) -> String {
            serde_json::to_string(&open_queue::OpenFilesEvent {
                paths: Vec::new(),
                folder: Some(folder.to_string_lossy().into_owned()),
                folders_not_opened: 0,
            })
            .unwrap()
        }

        // `lintel ~/notes`: the shell gives the folder as an absolute path (spec item 6).
        #[test]
        fn a_folder_given_to_a_second_launch_or_at_launch_opens_as_the_folder() {
            let dir = crate::test_support::temp_dir("argv-folder");
            let (app, heard) = app();
            let folder = dir.to_string_lossy().into_owned();

            on_second_instance(app.handle(), args(&["lintel", &folder]), "/tmp/x".to_owned());
            setup_app(&app, args(&["lintel", &folder]), Some("/tmp/x".into()));

            assert_eq!(*heard.lock().unwrap(), [folder_event(&dir), folder_event(&dir)]);
            std::fs::remove_dir_all(&dir).unwrap();
        }

        #[test]
        fn a_folder_held_while_the_last_run_installed_an_update_opens_as_the_folder() {
            let dir = crate::test_support::temp_dir("held-folder-launch");
            let (app, heard) = app();
            let file = open_queue::held_file(app.handle()).unwrap();
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(&file, serde_json::to_string(&[&dir]).unwrap()).unwrap();

            setup_app(&app, args(&["lintel"]), Some("/tmp/x".into()));

            assert_eq!(*heard.lock().unwrap(), [folder_event(&dir)]);
            assert!(!file.exists(), "it opens once");
            std::fs::remove_dir_all(&dir).unwrap();
        }

        #[test]
        fn setup_leaves_relative_paths_relative_when_its_folder_is_unknown() {
            let (app, heard) = app();
            setup_app(&app, args(&["lintel", "a.md"]), None);
            assert_eq!(*heard.lock().unwrap(), [r#"{"paths":["a.md"],"folder":null,"folders_not_opened":0}"#]);
        }

        // The last run's relaunch writes the marker; this run's setup must find it there.
        #[cfg(target_os = "macos")]
        #[test]
        fn setup_takes_the_marker_the_last_run_wrote_before_its_relaunch() {
            let (app, _) = app();
            let relaunch = || updater::relaunch_when_installed(app.handle());
            assert!(std::panic::catch_unwind(std::panic::AssertUnwindSafe(relaunch)).is_err());
            let marker = updater::relaunch_marker(app.handle()).unwrap();
            assert!(marker.exists(), "the relaunch wrote its marker");

            setup_app(&app, args(&["lintel"]), None);

            assert!(!marker.exists(), "setup took it");
        }

        #[cfg(target_os = "macos")]
        #[test]
        fn files_macos_opens_with_lintel_are_opened() {
            let (app, heard) = app();
            let urls = vec![Url::parse("file:///tmp/my%20notes.md").unwrap()];
            on_run_event(app.handle(), RunEvent::Opened { urls });
            assert_eq!(*heard.lock().unwrap(), [r#"{"paths":["/tmp/my notes.md"],"folder":null,"folders_not_opened":0}"#]);
        }

        #[cfg(target_os = "macos")]
        #[test]
        fn a_folder_macos_opens_with_lintel_opens_as_the_folder() {
            let dir = crate::test_support::temp_dir("opened-folder");
            let (app, heard) = app();
            let urls = vec![Url::from_directory_path(&dir).unwrap()];
            on_run_event(app.handle(), RunEvent::Opened { urls });
            let folder = heard.lock().unwrap()[0].clone();
            let folder: serde_json::Value = serde_json::from_str(&folder).unwrap();
            assert_eq!(folder["paths"], serde_json::json!([]));
            assert!(Path::new(folder["folder"].as_str().unwrap()).is_dir());
            std::fs::remove_dir_all(&dir).unwrap();
        }
    }

    #[test]
    fn settings_closes_with_the_last_document_window() {
        let closed = |label: &str, open: &[&str]| {
            let mut closed = false;
            on_window_destroyed(label, open.iter().copied(), || closed = true);
            closed
        };
        assert!(closed("main", &[SETTINGS]));
        assert!(closed("main", &["main", SETTINGS]), "the closing window does not count");
        assert!(closed("w-1", &[SETTINGS]));
        assert!(!closed("main", &["w-1", SETTINGS]));
        assert!(!closed("w-1", &["main", SETTINGS]));
        assert!(!closed(SETTINGS, &[]));
    }

    #[test]
    fn settings_capability_grants_no_files_dialogs_links_or_other_app_commands() {
        let capability: serde_json::Value =
            serde_json::from_str(include_str!("../capabilities/settings.json")).unwrap();
        assert_eq!(capability["windows"], serde_json::json!([SETTINGS]));
        let granted: Vec<&str> = capability["permissions"]
            .as_array()
            .unwrap()
            .iter()
            .map(|p| p.as_str().expect("plain permission ids only"))
            .collect();
        // Writing settings (Ruling 271), and listing and removing saved words (spelling
        // Ruling 1), are the only app commands it may call.
        let app_commands = ["allow-update-settings", "allow-spell-words", "allow-spell-remove-word"];
        for id in granted.iter().filter(|id| !app_commands.contains(id)) {
            let plugin = id.split(':').next().unwrap();
            assert!(
                matches!(plugin, "core" | "store"),
                "{id} is more than Settings needs"
            );
            assert!(id.contains(':'), "{id} is an app command");
        }
        let main: serde_json::Value =
            serde_json::from_str(include_str!("../capabilities/default.json")).unwrap();
        assert_eq!(main["windows"], serde_json::json!(["main", "w-*"]));
    }

    #[test]
    fn every_window_may_set_its_own_background() {
        for capability in [
            include_str!("../capabilities/default.json"),
            include_str!("../capabilities/settings.json"),
        ] {
            let value: serde_json::Value = serde_json::from_str(capability).unwrap();
            let granted = value["permissions"].as_array().unwrap();
            assert!(granted.contains(&serde_json::json!("core:window:allow-set-background-color")));
            assert!(granted.contains(&serde_json::json!(
                "core:webview:allow-set-webview-background-color"
            )));
        }
    }

    #[test]
    fn the_opener_may_open_only_the_cached_copy_of_the_notices() {
        let main: serde_json::Value =
            serde_json::from_str(include_str!("../capabilities/default.json")).unwrap();
        let open_path: Vec<&serde_json::Value> = main["permissions"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|p| p.as_str().or(p["identifier"].as_str()) == Some("opener:allow-open-path"))
            .collect();
        assert_eq!(
            open_path,
            [&serde_json::json!({
                "identifier": "opener:allow-open-path",
                "allow": [{ "path": "$APPCACHE/THIRD_PARTY_NOTICES.md" }]
            })]
        );
        let conf: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        assert_eq!(
            conf["bundle"]["resources"]["../THIRD_PARTY_NOTICES.md"],
            "THIRD_PARTY_NOTICES.md"
        );
    }

    // Ruling 333: no AppImage, no MSI. The bundler skips targets that do not fit the host.
    #[test]
    fn release_builds_only_the_shipped_packages_with_signed_updates() {
        let conf: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let bundle = &conf["bundle"];
        assert_eq!(
            bundle["targets"],
            serde_json::json!(["app", "dmg", "nsis", "deb", "rpm"])
        );
        assert_eq!(bundle["createUpdaterArtifacts"], true);
        assert_eq!(bundle["macOS"]["signingIdentity"], "-");
        // The public half of the key the release workflow signs with (key id 7D003332D294B971).
        assert_eq!(
            conf["plugins"]["updater"]["pubkey"],
            "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDdEMDAzMzMyRDI5NEI5NzEKUldSeHVaVFNNak1BZlpWdXR3OXZqUlQyNE1wVElnVUYxY1V3eWhzUFFhaFBRZ3RodFJES1lmRU4K"
        );
    }

    #[test]
    fn every_window_writes_settings_through_the_one_command() {
        assert!(include_str!("../build.rs").contains("\"update_settings\""));
        for capability in [
            include_str!("../capabilities/default.json"),
            include_str!("../capabilities/settings.json"),
        ] {
            let value: serde_json::Value = serde_json::from_str(capability).unwrap();
            let granted = value["permissions"].as_array().unwrap();
            assert!(granted.contains(&serde_json::json!("allow-update-settings")));
        }
    }

    // Ruling 343: the updater runs in Rust; windows only ask for its state and the install.
    #[test]
    fn no_window_may_call_the_updater_and_only_document_windows_may_install() {
        let main = include_str!("../capabilities/default.json");
        let settings = include_str!("../capabilities/settings.json");
        for capability in [main, settings] {
            assert!(!capability.contains("\"updater:"), "{capability}");
        }
        let build = include_str!("../build.rs");
        for permission in ["allow-update-state", "allow-install-update"] {
            assert!(main.contains(&format!("\"{permission}\"")));
            assert!(!settings.contains(permission));
        }
        assert!(build.contains("\"update_state\"") && build.contains("\"install_update\""));
    }

    #[test]
    fn updates_come_from_the_latest_github_release_at_a_fixed_url() {
        let conf: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        assert_eq!(
            conf["plugins"]["updater"]["endpoints"],
            serde_json::json!([
                "https://github.com/robgaskell/lintel/releases/latest/download/latest.json"
            ])
        );
    }

    // Through the mock event loop, which raises close and exit requests as a desktop does.
    #[test]
    fn while_an_update_installs_no_window_closes_and_the_app_does_not_quit() {
        use crate::test_support::{mock_context, run_app, LOOP_LIMIT};
        use tauri::{WebviewUrl, WebviewWindowBuilder};

        let seen = Arc::new(Mutex::new(Vec::<String>::new()));
        let log = Arc::clone(&seen);
        let running = run_app(
            || {
                let app = tauri::test::mock_builder()
                    .manage(Mutex::new(OpenQueue::default()))
                    .build(mock_context())
                    .unwrap();
                let handle = app.handle();
                updater::start(handle);
                WebviewWindowBuilder::new(&app, "main", WebviewUrl::default())
                    .build()
                    .unwrap();
                updater::set_installing(app.handle(), true);
                app
            },
            move |app, event| {
                let name = match &event {
                    RunEvent::ExitRequested { .. } => Some("exit requested".to_owned()),
                    RunEvent::Exit => Some("exit".to_owned()),
                    RunEvent::WindowEvent {
                        label,
                        event: WindowEvent::CloseRequested { .. },
                        ..
                    } => Some(format!("close {label}")),
                    _ => None,
                };
                if let Some(name) = name {
                    log.lock().unwrap().push(name);
                }
                on_run_event(app, event);
            },
        );
        let seen = |name: &str| seen.lock().unwrap().iter().any(|s| s == name);

        // A closed last window would ask to exit; a refused close asks nothing.
        let still_running = running.step("close main", |app| {
            app.get_webview_window("main").unwrap().close().unwrap()
        });
        assert!(still_running, "the app quit on a close");
        assert!(seen("close main"), "the close was never requested");
        assert!(!seen("exit requested"), "the window closed during the install");

        let still_running = running.step("destroy main", |app| {
            app.get_webview_window("main").unwrap().destroy().unwrap()
        });
        assert!(still_running, "the app quit during the install");
        assert!(seen("exit requested"), "the exit was never requested");
        assert!(!seen("exit"));

        // The install failed: windows close and the app quits again.
        running.on_main(|app| {
            updater::set_installing(app, false);
            let window = WebviewWindowBuilder::new(app, "w-2", WebviewUrl::default())
                .build()
                .unwrap();
            window.close().unwrap();
        });
        assert!(running.ended_within(LOOP_LIMIT), "the app did not quit after the install failed");
        assert!(seen("close w-2") && seen("exit"));
    }

    // The hook itself is tested in updater.rs.
    #[test]
    fn the_updater_starts_with_the_app() {
        let lib = include_str!("lib.rs");
        assert_eq!(lib.matches(concat!("updater::", "start(app.handle());")).count(), 1);
    }

    #[test]
    fn document_windows_may_set_every_windows_appearance() {
        let main: serde_json::Value =
            serde_json::from_str(include_str!("../capabilities/default.json")).unwrap();
        let granted = main["permissions"].as_array().unwrap();
        assert!(granted.contains(&serde_json::json!("allow-set-window-appearance")));
    }

    #[test]
    fn only_document_windows_may_print() {
        // On macOS, window.print() is a call to the webview plugin.
        let main: serde_json::Value =
            serde_json::from_str(include_str!("../capabilities/default.json")).unwrap();
        let settings: serde_json::Value =
            serde_json::from_str(include_str!("../capabilities/settings.json")).unwrap();
        let print = serde_json::json!("core:webview:allow-print");
        assert!(main["permissions"].as_array().unwrap().contains(&print));
        assert!(!settings["permissions"].as_array().unwrap().contains(&print));
    }

    #[test]
    fn document_windows_may_ask_for_opened_files() {
        let main: serde_json::Value =
            serde_json::from_str(include_str!("../capabilities/default.json")).unwrap();
        let granted = main["permissions"].as_array().unwrap();
        assert!(granted.contains(&serde_json::json!("allow-frontend-ready")));
    }

    #[test]
    fn document_windows_may_watch_files_and_find_lint_configs() {
        let main: serde_json::Value =
            serde_json::from_str(include_str!("../capabilities/default.json")).unwrap();
        let granted = main["permissions"].as_array().unwrap();
        let build = include_str!("../build.rs");
        for command in ["watch_path", "unwatch_path", "find_lint_config"] {
            assert!(
                build.contains(&format!("\"{command}\"")),
                "{command} in build.rs"
            );
            let permission = format!("allow-{}", command.replace('_', "-"));
            assert!(granted.contains(&serde_json::json!(permission)));
        }
    }

    #[test]
    fn only_document_windows_may_use_folder_commands() {
        let main: serde_json::Value =
            serde_json::from_str(include_str!("../capabilities/default.json")).unwrap();
        let settings: serde_json::Value =
            serde_json::from_str(include_str!("../capabilities/settings.json")).unwrap();
        let build = include_str!("../build.rs");
        for command in [
            "list_folder",
            "classify_paths",
            "watch_folder",
            "unwatch_folder",
            "create_file",
            "create_folder",
            "rename_entry",
            "count_markdown",
            "trash_entry",
        ] {
            assert!(build.contains(&format!("\"{command}\"")), "{command} in build.rs");
            let permission = serde_json::json!(format!("allow-{}", command.replace('_', "-")));
            assert!(main["permissions"].as_array().unwrap().contains(&permission), "{permission}");
            assert!(!settings["permissions"].as_array().unwrap().contains(&permission), "{permission}");
        }
    }

    #[test]
    fn only_document_windows_may_write_exports() {
        assert!(include_str!("../build.rs").contains("\"write_binary_file\""));
        let main: serde_json::Value =
            serde_json::from_str(include_str!("../capabilities/default.json")).unwrap();
        let settings: serde_json::Value =
            serde_json::from_str(include_str!("../capabilities/settings.json")).unwrap();
        let write = serde_json::json!("allow-write-binary-file");
        assert!(main["permissions"].as_array().unwrap().contains(&write));
        assert!(!settings["permissions"].as_array().unwrap().contains(&write));
    }

    // Ruling 357: no unused plugin or permission ships.
    #[test]
    fn ships_no_file_plugin_and_no_restart_permission() {
        let names: Vec<String> = app_plugins::<tauri::test::MockRuntime>()
            .iter()
            .map(|plugin| plugin.name().to_owned())
            .collect();
        assert!(!names.iter().any(|n| n == "fs"), "{names:?}");
        assert!(!include_str!("../Cargo.toml").contains("tauri-plugin-fs"));
        assert!(!include_str!("../../package.json").contains("@tauri-apps/plugin-fs"));
        assert!(!include_str!("../capabilities/default.json").contains("process:allow-restart"));
    }

    #[test]
    fn the_settings_capability_says_it_may_write_settings_files() {
        let settings: serde_json::Value =
            serde_json::from_str(include_str!("../capabilities/settings.json")).unwrap();
        let description = settings["description"].as_str().unwrap();
        assert!(!description.contains("no files"), "{description}");
        assert!(description.contains("settings files"), "{description}");
    }

    #[test]
    fn no_window_may_write_files_through_plugin_fs() {
        // Exports go through write_binary_file, which writes atomically (Ruling 327).
        for capability in [
            include_str!("../capabilities/default.json"),
            include_str!("../capabilities/settings.json"),
        ] {
            assert!(!capability.contains("\"fs:"), "{capability}");
        }
    }

    #[test]
    fn markdown_files_are_associated_with_lintel() {
        let conf: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        assert_eq!(
            conf["bundle"]["fileAssociations"],
            serde_json::json!([{
                "ext": ["md", "markdown"],
                "contentTypes": ["net.daringfireball.markdown"],
                "mimeType": "text/markdown",
                "name": "Lintel.Markdown",
                "description": "Markdown document",
                "role": "Editor",
                "rank": "Default"
            }])
        );
    }

    #[test]
    fn windows_installer_adds_lintel_to_open_with_and_puts_the_default_back() {
        let conf: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        assert_eq!(
            conf["bundle"]["windows"]["nsis"]["installerHooks"],
            "windows/installer-hooks.nsh"
        );
        // APP_ASSOCIATE names its ProgID and backup value after the association's name.
        let name = conf["bundle"]["fileAssociations"][0]["name"].as_str().unwrap();
        let hooks = include_str!("../windows/installer-hooks.nsh");
        assert!(hooks.contains(&format!("\"{name}_backup\"")));
        for ext in ["md", "markdown"] {
            assert!(hooks.contains(&format!("!insertmacro LINTEL_OPEN_WITH \"{ext}\"")));
            let open_with = format!("\"Software\\Classes\\.{ext}\\OpenWithProgids\" \"{name}\"");
            assert!(hooks.contains(&open_with), "the uninstaller leaves Lintel in {ext} Open with");
        }
        assert!(hooks.contains("\\OpenWithProgids\" \"Lintel.Markdown\" \"\""));
    }

    #[test]
    fn macos_imports_the_markdown_type_rather_than_exporting_it() {
        let plist = include_str!("../Info.plist");
        assert!(plist.contains("<key>UTImportedTypeDeclarations</key>"));
        assert!(plist.contains("<string>net.daringfireball.markdown</string>"));
        assert!(!plist.contains("UTExportedTypeDeclarations"));
    }

    #[test]
    fn linux_desktop_entry_passes_the_files_it_opens() {
        let conf: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        for format in ["deb", "rpm"] {
            assert_eq!(
                conf["bundle"]["linux"][format]["desktopTemplate"],
                "linux/lintel.desktop"
            );
        }
        let entry = include_str!("../linux/lintel.desktop");
        assert!(entry.lines().any(|l| l == "Exec=lintel %F"));
        assert!(entry
            .lines()
            .any(|l| l == "MimeType=text/markdown;text/x-markdown;"));
    }

    fn url(s: &str) -> Url {
        Url::parse(s).unwrap()
    }

    fn app(path: &str) -> Url {
        app_origin().join(path).unwrap()
    }

    #[test]
    fn allows_only_the_first_load_of_the_app() {
        let loaded = LoadedWebviews::default();
        assert!(loaded.allow("main", &app("/"), None));
        assert!(!loaded.allow("main", &app("/"), None), "a reload is refused");
        assert!(!loaded.allow("main", &app("/other.md"), None));
        assert!(!loaded.allow("main", &app("/?x"), None));
    }

    #[test]
    fn each_webview_gets_its_own_first_load() {
        let loaded = LoadedWebviews::default();
        assert!(loaded.allow("main", &app("/"), None));
        assert!(loaded.allow("doc-2", &app("/"), None));
        loaded.forget("main");
        assert!(loaded.allow("main", &app("/"), None), "a reused label loads again");
    }

    #[test]
    fn a_refused_navigation_does_not_use_up_the_first_load() {
        let loaded = LoadedWebviews::default();
        assert!(!loaded.allow("main", &url("https://example.com/"), None));
        assert!(loaded.allow("main", &app("/"), None));
    }

    #[test]
    fn allows_only_this_platforms_app_origin() {
        let other = if cfg!(windows) {
            "tauri://localhost/"
        } else {
            "http://tauri.localhost/"
        };
        assert!(!LoadedWebviews::default().allow("main", &url(other), None));
    }

    #[test]
    fn refuses_foreign_urls_even_as_the_first_load() {
        for s in [
            "https://example.com/",
            "https://tauri.localhost/",
            "http://tauri.localhost:8080/",
            "http://tauri.localhost.evil.com/",
            "http://tauri.localhost@evil.com/",
            "tauri://evil/",
            "file:///etc/passwd",
            "about:blank",
            "data:text/html,hi",
            "javascript:alert(1)",
            "http://localhost:1420/",
        ] {
            let loaded = LoadedWebviews::default();
            assert!(!loaded.allow("main", &url(s), None), "{s} should be refused");
        }
    }

    #[test]
    fn dev_server_reloads_are_allowed_in_dev_only() {
        let dev = url("http://localhost:1420");
        let loaded = LoadedWebviews::default();
        for _ in 0..2 {
            assert!(loaded.allow("main", &url("http://localhost:1420/"), Some(&dev)));
        }
        assert!(!loaded.allow("main", &url("http://localhost:1421/"), Some(&dev)));
        assert_eq!(dev_server(true, Some(&dev)), Some(&dev));
        assert_eq!(dev_server(false, Some(&dev)), None);
    }

    // Tauri's mock runtime raises no window events, so the hook's registration is checked
    // as written; the hook itself is tested in windows.rs (Ruling 217).
    #[test]
    fn every_window_event_goes_to_the_document_window_hook() {
        let registration = concat!(".on_window_event(", "windows::on_doc_window_event)");
        assert_eq!(include_str!("lib.rs").matches(registration).count(), 1);
    }

    #[test]
    fn csp_matches_ruling_69() {
        const RULING_69: &str = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' ipc: http://ipc.localhost; object-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'";
        let conf: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        assert_eq!(conf["app"]["security"]["csp"], RULING_69);
    }
}
