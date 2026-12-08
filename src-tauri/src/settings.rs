//! Every window's settings changes are applied here, one at a time (Rulings 169, 271).
//! Two windows each merging into their own copy could undo each other's change.

use std::path::Path;
use std::sync::{Mutex, PoisonError};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use tauri::{AppHandle, Emitter, Runtime, State};
use tauri_plugin_store::StoreBuilder;

use crate::ui_error::UiError;

const FILE: &str = "settings.json";
const CHANGED: &str = "lintel://settings-changed";

/// Held for each read-merge-write of settings.json. Counts the writes, so a window can
/// tell an older snapshot from a newer one (Ruling 281).
#[derive(Default)]
pub struct SettingsLock(Mutex<u64>);

/// A whole-key replacement, made only if the key still holds `from` (missing or null: none).
/// Windows use it to repair a value they cannot read (Ruling 280).
#[derive(Deserialize)]
pub struct Repair {
    from: Option<Value>,
    to: Value,
}

/// Every stored setting after a write, and that write's number.
#[derive(Serialize)]
pub struct Written {
    revision: u64,
    entries: Map<String, Value>,
}

/// The `settings-changed` event: the keys a write changed, and its number.
#[derive(Serialize, Clone)]
struct Changed<'a> {
    revision: u64,
    changes: &'a Map<String, Value>,
}

/// Merges `patch` into settings.json, applies `replace`, saves, then tells every window
/// which keys changed. `defaults` stands in for a missing or malformed stored object.
/// Async, so a burst of saves never waits on the main thread (Ruling 281).
#[tauri::command]
pub async fn update_settings<R: Runtime>(
    app: AppHandle<R>,
    lock: State<'_, SettingsLock>,
    patch: Map<String, Value>,
    defaults: Map<String, Value>,
    replace: Option<Map<String, Value>>,
) -> Result<Written, UiError> {
    let replace = parse_repairs(replace.unwrap_or_default())?;
    apply(&app, &lock, FILE, patch, &defaults, replace, |changed| {
        app.emit(CHANGED, changed)
            .map_err(|err| UiError::plain(err.to_string()))
    })
}

/// Settings > Updates' "Check automatically", on unless switched off.
pub fn auto_check<R: Runtime>(app: &AppHandle<R>) -> bool {
    let updates = StoreBuilder::new(app, FILE)
        .disable_auto_save()
        .build()
        .ok()
        .and_then(|store| store.get("updates"));
    auto_check_in(updates.as_ref())
}

// As the windows read it: anything but a stored boolean means the default.
fn auto_check_in(updates: Option<&Value>) -> bool {
    updates
        .and_then(|updates| updates.get("autoCheck"))
        .and_then(Value::as_bool)
        .unwrap_or(true)
}

fn parse_repairs(replace: Map<String, Value>) -> Result<Vec<(String, Repair)>, UiError> {
    replace
        .into_iter()
        .map(|(key, value)| {
            serde_json::from_value(value)
                .map(|repair| (key.clone(), repair))
                .map_err(|err| bad_repair(&key, err))
        })
        .collect()
}

fn bad_repair(key: &str, err: impl std::fmt::Display) -> UiError {
    UiError::new(
        "settings.badRepair",
        "Bad repair for {key}: {reason}",
        [("key", key.to_owned()), ("reason", err.to_string())],
    )
}

fn not_saved(err: impl std::fmt::Display) -> UiError {
    UiError::new(
        "settings.notSaved",
        "Could not save settings: {reason}",
        [("reason", err.to_string())],
    )
}

fn apply<R: Runtime>(
    app: &AppHandle<R>,
    lock: &SettingsLock,
    file: impl AsRef<Path>,
    patch: Map<String, Value>,
    defaults: &Map<String, Value>,
    replace: Vec<(String, Repair)>,
    notify: impl FnOnce(Changed) -> Result<(), UiError>,
) -> Result<Written, UiError> {
    let mut revision = lock.0.lock().unwrap_or_else(PoisonError::into_inner);
    // The same instance the windows load, which they open with auto-save off too.
    let store = StoreBuilder::new(app, file.as_ref())
        .disable_auto_save()
        .build()
        .map_err(|err| UiError::plain(err.to_string()))?;
    let mut changes = Map::new();
    let mut set = |key: String, value: Option<Value>| {
        match value {
            Some(value) => store.set(key.clone(), value),
            None => {
                store.delete(&key);
            }
        }
        changes.insert(key.clone(), store.get(&key).unwrap_or(Value::Null));
    };
    for (key, value) in patch {
        let base = with_defaults(store.get(&key), defaults.get(&key));
        set(key, merge(base, value));
    }
    for (key, repair) in replace {
        let held = store.get(&key).filter(|value| !value.is_null());
        let read = repair.from.filter(|value| !value.is_null());
        if same_json(held.as_ref(), read.as_ref()) {
            set(key, Some(repair.to).filter(|value| !value.is_null()));
        }
    }
    if !changes.is_empty() {
        store.set("version", 1);
        changes.insert("version".into(), Value::from(1));
        store.save().map_err(not_saved)?;
        *revision += 1;
        // Inside the lock, so windows hear the changes in the order they were saved.
        notify(Changed {
            revision: *revision,
            changes: &changes,
        })?;
    }
    Ok(Written {
        revision: *revision,
        entries: store.entries().into_iter().collect(),
    })
}

/// Equal as JSON data: numbers by value, so a stored 80.0 matches the 80 a window sends
/// back, and objects whatever their key order (Ruling 290).
fn same_json(a: Option<&Value>, b: Option<&Value>) -> bool {
    match (a, b) {
        (None, None) => true,
        (Some(Value::Number(a)), Some(Value::Number(b))) => a.as_f64() == b.as_f64(),
        (Some(Value::Array(a)), Some(Value::Array(b))) => {
            a.len() == b.len() && a.iter().zip(b).all(|(a, b)| same_json(Some(a), Some(b)))
        }
        (Some(Value::Object(a)), Some(Value::Object(b))) => {
            a.len() == b.len() && a.iter().all(|(key, a)| same_json(Some(a), b.get(key)))
        }
        (Some(a), Some(b)) => a == b,
        _ => false,
    }
}

/// Objects merge key by key, `null` deletes a key, and any other value replaces.
fn merge(base: Option<Value>, patch: Value) -> Option<Value> {
    match patch {
        Value::Null => None,
        Value::Object(patch) => {
            let mut merged = match base {
                Some(Value::Object(base)) => base,
                _ => Map::new(),
            };
            for (key, value) in patch {
                let old = merged.remove(&key);
                if let Some(value) = merge(old, value) {
                    merged.insert(key, value);
                }
            }
            Some(Value::Object(merged))
        }
        value => Some(value),
    }
}

// Fills keys missing from a stored object from its default, so a patch to one nested key
// still leaves a whole, readable value.
fn with_defaults(stored: Option<Value>, default: Option<&Value>) -> Option<Value> {
    match (stored, default) {
        (Some(Value::Object(mut stored)), Some(Value::Object(default))) => {
            for (key, value) in default {
                let filled = with_defaults(stored.remove(key), Some(value));
                if let Some(filled) = filled {
                    stored.insert(key.clone(), filled);
                }
            }
            Some(Value::Object(stored))
        }
        (Some(_), Some(default)) if default.is_object() => Some(default.clone()),
        (Some(stored), _) => Some(stored),
        (None, default) => default.cloned(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::sync::{Arc, Barrier};
    use tauri::test::{mock_builder, MockRuntime};
    use tauri::{Listener, Manager};

    fn app() -> tauri::App<MockRuntime> {
        mock_builder()
            .plugin(tauri_plugin_store::Builder::default().build())
            .manage(SettingsLock::default())
            .build(crate::test_support::mock_context())
            .unwrap()
    }

    /// A fresh file per test, so tests can run in parallel. Its folder goes when dropped.
    struct TempFile(std::path::PathBuf);

    impl std::ops::Deref for TempFile {
        type Target = Path;
        fn deref(&self) -> &Path {
            &self.0
        }
    }

    impl AsRef<Path> for TempFile {
        fn as_ref(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TempFile {
        fn drop(&mut self) {
            if let Some(dir) = self.0.parent() {
                let _ = std::fs::remove_dir_all(dir);
            }
        }
    }

    #[test]
    fn a_temp_file_takes_its_folder_with_it() {
        let file = temp_file();
        let dir = file.parent().unwrap().to_path_buf();
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(&*file, "{}").unwrap();
        drop(file);
        assert!(!dir.exists(), "{} was left behind", dir.display());
    }

    fn temp_file() -> TempFile {
        TempFile(crate::test_support::temp_path("settings-test").join("settings.json"))
    }

    fn object(value: Value) -> Map<String, Value> {
        value.as_object().unwrap().clone()
    }

    fn update(
        app: &AppHandle<MockRuntime>,
        file: &Path,
        patch: Value,
    ) -> Result<Map<String, Value>, UiError> {
        let defaults = object(json!({ "lint": { "enabled": true, "rules": { "default": true } } }));
        apply(
            app,
            &app.state::<SettingsLock>(),
            file,
            object(patch),
            &defaults,
            Vec::new(),
            |changed| {
                app.emit(CHANGED, changed)
                    .map_err(|err| UiError::plain(err.to_string()))
            },
        )
        .map(|written| written.entries)
    }

    #[test]
    fn updates_are_checked_unless_auto_check_is_stored_off() {
        assert!(auto_check_in(None));
        assert!(auto_check_in(Some(&json!({ "autoCheck": true }))));
        assert!(!auto_check_in(Some(&json!({ "autoCheck": false }))));
        assert!(auto_check_in(Some(&json!({ "autoCheck": "no" }))));
        assert!(auto_check_in(Some(&json!(false))));
    }

    // The JS fake runs the same cases, so the two cannot drift apart (Ruling 280).
    #[test]
    fn every_shared_merge_case() {
        let cases: Vec<Value> =
            serde_json::from_str(include_str!("../../src/test/settings-merge-cases.json")).unwrap();
        assert!(!cases.is_empty(), "settings-merge-cases.json holds no cases");
        let app = app();
        for case in cases {
            let name = case["name"].as_str().unwrap();
            let file = temp_file();
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(&file, case["stored"].to_string()).unwrap();
            let replace =
                parse_repairs(object(case.get("replace").cloned().unwrap_or(json!({})))).unwrap();

            let mut heard = json!({});
            let written = apply(
                app.handle(),
                &app.state::<SettingsLock>(),
                &file,
                object(case["patch"].clone()),
                &object(case["defaults"].clone()),
                replace,
                |changed| {
                    heard = Value::Object(changed.changes.clone());
                    Ok(())
                },
            )
            .unwrap();

            assert_eq!(
                Value::Object(written.entries),
                case["after"],
                "{name}: stored"
            );
            assert_eq!(heard, case["changes"], "{name}: changes");
        }
    }

    #[test]
    fn tells_every_window_the_changed_keys_and_the_write_number() {
        let app = app();
        let file = temp_file();
        let heard = Arc::new(Mutex::new(Vec::new()));
        let log = Arc::clone(&heard);
        app.listen_any(CHANGED, move |e| {
            log.lock().unwrap().push(e.payload().to_owned())
        });
        update(app.handle(), &file, json!({ "theme": "dark" })).unwrap();

        update(
            app.handle(),
            &file,
            json!({ "lint": { "rules": { "MD013": false } } }),
        )
        .unwrap();

        let heard = heard.lock().unwrap();
        let last: Value = serde_json::from_str(heard.last().unwrap()).unwrap();
        assert_eq!(
            last,
            json!({
                "revision": 2,
                "changes": {
                    "lint": { "enabled": true, "rules": { "default": true, "MD013": false } },
                    "version": 1
                }
            })
        );
    }

    #[test]
    fn returns_the_write_number_which_a_write_that_changes_nothing_keeps() {
        let app = app();
        let file = temp_file();
        let lock = app.state::<SettingsLock>();
        let notified = std::cell::Cell::new(0);
        let write = |patch: Value, replace: Vec<(String, Repair)>| {
            apply(
                app.handle(),
                &lock,
                &file,
                object(patch),
                &Map::new(),
                replace,
                |_| {
                    notified.set(notified.get() + 1);
                    Ok(())
                },
            )
            .unwrap()
        };

        assert_eq!(write(json!({ "fontSize": 18 }), Vec::new()).revision, 1);
        let stale = vec![(
            "fontSize".to_owned(),
            Repair {
                from: Some(json!(3)),
                to: json!(16),
            },
        )];
        assert_eq!(write(json!({}), stale).revision, 1);
        assert_eq!(
            notified.get(),
            1,
            "told windows of a write that changed nothing"
        );
        assert_eq!(write(json!({ "fontSize": 20 }), Vec::new()).revision, 2);
    }

    // The verifier's probe: a hand-written 80.0 must still match the 80 a window sends.
    #[test]
    fn a_hand_written_float_is_still_repaired() {
        let app = app();
        let file = temp_file();
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        let hand_written =
            r#"{"version":1,"lint":{"enabled":"yes","rules":{"MD013":{"line_length":80.0}}}}"#;
        std::fs::write(&file, hand_written).unwrap();
        let from_window = r#"{"lint":{"from":{"enabled":"yes","rules":{"MD013":{"line_length":80}}},"to":{"enabled":true,"rules":{"line-length":{"line_length":80}}}}}"#;
        let repairs = parse_repairs(serde_json::from_str(from_window).unwrap()).unwrap();

        let written = apply(
            app.handle(),
            &app.state::<SettingsLock>(),
            &file,
            Map::new(),
            &Map::new(),
            repairs,
            |_| Ok(()),
        )
        .unwrap();

        assert_eq!(written.revision, 1);
        assert_eq!(written.entries["lint"]["enabled"], json!(true));
    }

    // Tauri runs a sync command on the main thread, which a burst of saves would stall.
    #[test]
    fn update_settings_is_async() {
        assert!(include_str!("settings.rs").contains(concat!("pub async fn ", "update_settings")));
    }

    #[test]
    fn a_write_waits_until_the_write_before_it_is_done() {
        let app = app();
        let file = temp_file();
        let lock = app.state::<SettingsLock>();
        let held = lock.0.lock().unwrap();
        let handle = app.handle().clone();
        let writer = std::thread::spawn(move || {
            update(&handle, &file, json!({ "fontSize": 20 })).unwrap();
        });

        std::thread::sleep(std::time::Duration::from_millis(200));
        assert!(
            !writer.is_finished(),
            "wrote while another write held the lock"
        );
        drop(held);
        writer.join().unwrap();
    }

    #[test]
    fn two_windows_writing_different_nested_keys_at_once_keep_both() {
        let app = app();
        let file = temp_file();
        const EACH: usize = 200;
        let start = Arc::new(Barrier::new(2));
        let writers: Vec<_> = ["main", "settings"]
            .into_iter()
            .map(|window| {
                let handle = app.handle().clone();
                let file = file.to_path_buf();
                let start = Arc::clone(&start);
                std::thread::spawn(move || {
                    start.wait();
                    for i in 0..EACH {
                        let patch =
                            json!({ "lint": { "rules": { format!("{window}-{i}"): false } } });
                        update(&handle, &file, patch).unwrap();
                    }
                })
            })
            .collect();
        for writer in writers {
            writer.join().unwrap();
        }

        let all = update(app.handle(), &file, json!({})).unwrap();
        let rules = all["lint"]["rules"].as_object().unwrap();
        assert_eq!(rules.len(), 2 * EACH + 1, "a write was lost");
    }

    // Spec item 7: each error keeps today's English as its message (Ruling 69).
    #[test]
    fn errors_serialise_with_their_code_args_and_english() {
        let cases = [
            (
                bad_repair("lint", "missing field `to`"),
                serde_json::json!({"code": "settings.badRepair",
                    "args": {"key": "lint", "reason": "missing field `to`"},
                    "message": "Bad repair for lint: missing field `to`"}),
            ),
            (
                not_saved("disk full"),
                serde_json::json!({"code": "settings.notSaved", "args": {"reason": "disk full"},
                    "message": "Could not save settings: disk full"}),
            ),
        ];
        for (err, expected) in cases {
            assert_eq!(serde_json::to_value(&err).unwrap(), expected);
        }
    }

    #[test]
    fn a_bad_repair_is_refused_with_its_key() {
        let replace = Map::from_iter([("lint".to_owned(), serde_json::json!({ "from": 1 }))]);

        let err = parse_repairs(replace).err().unwrap();

        assert_eq!(err.code, "settings.badRepair");
        assert_eq!(err.args["key"], "lint");
    }
}
