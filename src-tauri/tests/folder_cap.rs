//! Not a unit test: making 5,001 files lags macOS's fseventsd for seconds, which fails the
//! watch unit tests running alongside. Cargo runs this binary after them.

use std::fs;

use lintel_lib::folders::list_folder;
use tauri::async_runtime::block_on;

#[test]
fn a_folder_past_the_real_cap_returns_the_cap() {
    let dir = std::env::temp_dir().join(format!("lintel-folder-cap-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    for i in 0..5_001 {
        fs::write(dir.join(format!("{i}.md")), "").unwrap();
    }

    let listing = block_on(list_folder(dir.to_str().unwrap().to_owned()));

    fs::remove_dir_all(&dir).unwrap();
    let listing = listing.unwrap();
    assert_eq!(listing.entries.len(), 5_000);
    assert!(listing.truncated);
}
