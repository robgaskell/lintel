//! Shows a native menu without holding the webview's resources lock (Ruling 56).
//!
//! Tauri 2.12.7's own `plugin:menu|popup` holds that lock until the menu closes. A
//! setText, setEnabled or setChecked sent meanwhile then blocks the main thread inside
//! Windows' modal menu loop, and the app hangs.

use std::sync::Arc;

use tauri::menu::{ContextMenu, Menu};
use tauri::{LogicalPosition, Manager, Resource, ResourceId, Runtime, Webview, Window};

/// Shows menu `rid` on the calling window at `x`, `y` in its CSS pixels, or at the mouse
/// when either is missing. Returns once the menu has closed.
#[tauri::command]
pub async fn popup_menu<R: Runtime>(
    webview: Webview<R>,
    window: Window<R>,
    rid: ResourceId,
    x: Option<f64>,
    y: Option<f64>,
) -> Result<(), String> {
    // Trap: menu commands now run re-entrantly inside the menu loop, where Tauri's own
    // popup would have blocked them; an app-menu rebuild there is untested on Windows.
    with_resource(&webview, rid, |menu: Arc<Menu<R>>| {
        match x.zip(y) {
            Some((x, y)) => menu.popup_at(window, LogicalPosition::new(x, y)),
            None => menu.popup(window),
        }
        .map_err(|err| err.to_string())
    })
}

/// Runs `show` on resource `rid` of `owner` with the resources table unlocked.
fn with_resource<R: Runtime, T: Resource>(
    owner: &impl Manager<R>,
    rid: ResourceId,
    show: impl FnOnce(Arc<T>) -> Result<(), String>,
) -> Result<(), String> {
    // The guard drops at the end of this statement, before the menu opens.
    let resource = owner.resources_table().get::<T>(rid).map_err(|err| err.to_string())?;
    show(resource)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;
    use std::time::Duration;
    use tauri::test::{mock_builder, MockRuntime};
    use tauri::{WebviewUrl, WebviewWindowBuilder};

    // A stand-in for the Menu: muda builds real menus only on the process's main thread.
    struct StandIn;
    impl Resource for StandIn {}

    fn main_webview() -> (tauri::App<MockRuntime>, Webview<MockRuntime>) {
        let app = mock_builder()
            .build(crate::test_support::mock_context())
            .unwrap();
        let window = WebviewWindowBuilder::new(&app, "main", WebviewUrl::default())
            .build()
            .unwrap();
        let webview = window.as_ref().clone();
        (app, webview)
    }

    #[test]
    fn leaves_the_resources_table_unlocked_while_the_menu_is_shown() {
        let (_app, webview) = main_webview();
        let rid = webview.resources_table().add(StandIn);
        let other = webview.clone();

        let shown = with_resource(&webview, rid, |_: Arc<StandIn>| {
            // A menu command arriving now locks the table from another thread.
            let (locked, heard) = mpsc::channel();
            std::thread::spawn(move || {
                drop(other.resources_table());
                let _ = locked.send(());
            });
            heard
                .recv_timeout(Duration::from_secs(5))
                .map_err(|_| "the resources table stayed locked while the menu was shown".into())
        });

        assert_eq!(shown, Ok(()));
    }

    #[test]
    fn the_command_reaches_the_table_only_through_with_resource() {
        let source = include_str!("menu_popup.rs");
        let code = &source[..source.find("#[cfg(test)]").unwrap()];
        assert_eq!(code.matches(".resources_table()").count(), 1);
        assert!(code.contains("with_resource(&webview, rid,"));
    }

    #[test]
    fn document_windows_may_call_the_command() {
        assert!(include_str!("lib.rs").contains("menu_popup::popup_menu,"));
        assert!(include_str!("../build.rs").contains("\"popup_menu\""));
        let main: serde_json::Value =
            serde_json::from_str(include_str!("../capabilities/default.json")).unwrap();
        let granted = main["permissions"].as_array().unwrap();
        assert!(granted.contains(&serde_json::json!("allow-popup-menu")));
    }

    #[test]
    fn reports_an_unknown_menu_without_showing_anything() {
        let (_app, webview) = main_webview();
        let mut called = false;

        let shown = with_resource(&webview, 9999, |_: Arc<StandIn>| {
            called = true;
            Ok(())
        });

        assert!(shown.is_err());
        assert!(!called);
    }
}
