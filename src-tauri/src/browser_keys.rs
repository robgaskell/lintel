//! Turns off WebView2's own browser keys on Windows, so Ctrl+P, Ctrl+F, F5 and the zoom
//! keys reach only Lintel (Ruling 20). Tauri 2.12.7 has no setting for it.

use tauri::plugin::{Builder, TauriPlugin};
use tauri::{Runtime, Webview};

/// Turns the keys off in every webview: main, document and Settings windows alike.
#[cfg(windows)]
pub fn plugin<R: Runtime>() -> TauriPlugin<R> {
    plugin_with(|webview| {
        let label = webview.label().to_owned();
        let sent = webview.with_webview(move |platform| {
            if let Err(err) = turn_off(&platform.controller()) {
                eprintln!("Could not turn off the browser keys in {label}: {err}");
            }
        });
        if let Err(err) = sent {
            eprintln!(
                "Could not reach webview {} for its browser keys: {err}",
                webview.label()
            );
        }
    })
}

fn plugin_with<R: Runtime>(mut apply: impl FnMut(&Webview<R>) + Send + 'static) -> TauriPlugin<R> {
    Builder::new("browser-keys")
        .on_webview_ready(move |webview| apply(&webview))
        .build()
}

fn turn_off<K: AcceleratorKeys>(keys: &K) -> Result<(), K::Error> {
    keys.set_accelerator_keys(false)
}

/// The one WebView2 setting this module changes, so tests can record what is set.
trait AcceleratorKeys {
    type Error;
    fn set_accelerator_keys(&self, enabled: bool) -> Result<(), Self::Error>;
}

// Fails on a WebView2 Runtime older than 92.0.902.0, which has no ICoreWebView2Settings3.
#[cfg(windows)]
impl AcceleratorKeys for webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Controller {
    type Error = ::windows::core::Error;

    fn set_accelerator_keys(&self, enabled: bool) -> ::windows::core::Result<()> {
        use ::windows::core::Interface;
        use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Settings3;
        // SAFETY: COM calls on the live controller tauri hands over, on the main thread.
        unsafe {
            let settings = self.CoreWebView2()?.Settings()?;
            settings
                .cast::<ICoreWebView2Settings3>()?
                .SetAreBrowserAcceleratorKeysEnabled(enabled)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::{mock_context, window};
    use std::sync::{Arc, Mutex};

    #[test]
    fn reaches_the_main_document_and_settings_webviews() {
        let seen = Arc::new(Mutex::new(Vec::<String>::new()));
        let log = Arc::clone(&seen);
        let app = tauri::test::mock_builder()
            .plugin(plugin_with(move |webview| {
                log.lock().unwrap().push(webview.label().to_owned());
            }))
            .build(mock_context())
            .unwrap();
        for label in ["main", "w-2", "settings"] {
            window(&app, label);
        }
        assert_eq!(*seen.lock().unwrap(), ["main", "w-2", "settings"]);
    }

    #[derive(Default)]
    struct RecordedKeys(Mutex<Vec<bool>>);

    impl AcceleratorKeys for RecordedKeys {
        type Error = std::convert::Infallible;

        fn set_accelerator_keys(&self, enabled: bool) -> Result<(), Self::Error> {
            self.0.lock().unwrap().push(enabled);
            Ok(())
        }
    }

    #[test]
    fn turns_the_keys_off_once() {
        let keys = RecordedKeys::default();
        turn_off(&keys).unwrap();
        assert_eq!(*keys.0.lock().unwrap(), [false]);
    }
}
