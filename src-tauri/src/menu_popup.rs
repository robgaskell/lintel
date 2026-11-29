//! Shows a native menu without holding the webview's resources lock (v0.2 Ruling 56).
//!
//! Tauri 2.12.7's own `plugin:menu|popup` holds that lock until the menu closes. A
//! setText, setEnabled or setChecked sent meanwhile then blocks the main thread inside
//! Windows' modal menu loop, and the app hangs.

use std::sync::Arc;

use tauri::menu::{ContextMenu, Menu};
use tauri::{LogicalPosition, Manager, Position, Resource, ResourceId, Runtime, Webview, Window};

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
    // Menu calls now run while the menu is open. Never append, insert or remove items on
    // an open menu: muda keeps a RefCell borrow of it across the menu loop, so that panics.
    let at = point(x, y);
    with_resource(&webview, rid, |menu: Arc<Menu<R>>| {
        match at {
            Some(at) => menu.popup_at(window, at),
            None => menu.popup(window),
        }
        .map_err(|err| err.to_string())
    })
}

/// The page's point, in CSS pixels, as Tauri's logical position; none opens at the mouse.
fn point(x: Option<f64>, y: Option<f64>) -> Option<Position> {
    x.zip(y).map(|(x, y)| LogicalPosition::new(x, y).into())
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
    fn reads_the_point_as_logical_css_pixels() {
        assert_eq!(
            point(Some(30.5), Some(40.0)),
            Some(Position::Logical(LogicalPosition::new(30.5, 40.0)))
        );
    }

    #[test]
    fn opens_at_the_mouse_without_a_whole_point() {
        assert_eq!(point(None, None), None);
        assert_eq!(point(Some(30.5), None), None);
        assert_eq!(point(None, Some(40.0)), None);
    }

    // The command needs a window, which the mock runtime cannot pop a menu on, so its
    // wiring is checked as written.
    #[test]
    fn the_command_is_async_shows_at_the_point_and_locks_only_in_with_resource() {
        // Git may check the file out with CRLF line endings, as on Windows CI.
        let source = include_str!("menu_popup.rs").replace("\r\n", "\n");
        let code = &source[..source.find("#[cfg(test)]").unwrap()];
        let start = code.find("pub async fn popup_menu<").expect("popup_menu must be async");
        let command = &code[start..start + code[start..].find("\n}\n").unwrap()];
        assert!(command.contains("let at = point(x, y);"));
        assert!(command.contains("Some(at) => menu.popup_at(window, at),"));
        assert!(command.contains("with_resource(&webview, rid,"));
        assert!(!command.contains("resources_table"), "{command}");
        // The one lock, inside with_resource.
        assert_eq!(code.matches("resources_table").count(), 1);
        let helper = &code[code.find("fn with_resource<").unwrap()..];
        assert!(helper.contains("owner.resources_table()"));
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
