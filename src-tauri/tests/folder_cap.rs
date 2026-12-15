//! Not a unit test: making 5,001 files lags macOS's fseventsd for seconds, which fails the
//! watch unit tests running alongside. Cargo runs this binary after them.
//! This binary links the app without cfg(test): never call updater or window code from it.

use std::fs;
use std::path::PathBuf;

struct Cleanup(PathBuf);

impl Drop for Cleanup {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn a_folder_past_the_real_cap_returns_the_cap() {
    let dir = std::env::temp_dir().join(format!("lintel-folder-cap-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    let _cleanup = Cleanup(dir.clone());
    for i in 0..5_001 {
        fs::write(dir.join(format!("{i}.md")), "").unwrap();
    }

    let counts = lintel_lib::list_folder_counts(dir.to_str().unwrap().to_owned());

    assert_eq!(counts, Ok((5_000, true)));
}
