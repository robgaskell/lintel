//! Move to Trash (sidebar spec item 14). Every call goes through `Trasher`, and the real
//! adapter is left out of test builds, so no test can reach a real Trash.

use std::path::Path;

pub trait Trasher: Send + Sync {
    /// Moves `path` to the OS Trash. Never deletes permanently.
    fn trash(&self, path: &Path) -> Result<(), String>;
}

/// The app's Trasher, managed in `setup`.
pub struct AppTrash(pub Box<dyn Trasher>);

#[cfg(not(test))]
pub struct OsTrash;

#[cfg(not(test))]
impl Trasher for OsTrash {
    fn trash(&self, path: &Path) -> Result<(), String> {
        context().delete(path).map_err(reason)
    }
}

/// The OS's own words, without the path: the message names the entry already.
fn reason(e: ::trash::Error) -> String {
    let text = match e {
        ::trash::Error::Os { description, .. } | ::trash::Error::Unknown { description } => {
            description
        }
        #[cfg(all(unix, not(target_os = "macos"), not(target_os = "ios"), not(target_os = "android")))]
        ::trash::Error::FileSystem { source, .. } => source.to_string(),
        // Its fields hold paths, so only its name.
        other => format!("{other:?}")
            .split(|c: char| !c.is_alphanumeric())
            .next()
            .unwrap_or_default()
            .to_owned(),
    };
    // macOS: "While deleting '<path>', `trashItemAtURL` failed: <NSError>".
    let text = text.rsplit_once("failed: ").map_or(text.as_str(), |(_, rest)| rest);
    let text = ns_error_text(text).unwrap_or(text);
    let text = windows_reason(text).unwrap_or_else(|| text.to_owned());
    text.replace('`', "").trim().to_owned()
}

/// The reason in `windows error: [<path>]: <reason> (0x…)[ (and N more item(s))]`, as trash
/// 5.4.0 words it, without the path or any code.
fn windows_reason(text: &str) -> Option<String> {
    let rest = text.strip_prefix("windows error: ")?;
    // Windows names cannot hold a colon, so the first ": " after a path ends it. The crate
    // leaves the path empty when the shell cannot name the item.
    let drive = rest.as_bytes().get(1..3) == Some(b":\\");
    let rest = match rest.split_once(": ") {
        Some((path, reason)) if path.is_empty() || path.starts_with('\\') || drive => reason,
        _ => rest,
    };
    let mut reason = String::new();
    let mut left = rest;
    while let Some(at) = left.find(" (0x") {
        let after = &left[at + 4..];
        let digits = after.find(|c: char| !c.is_ascii_hexdigit()).unwrap_or(after.len());
        if digits > 0 && after[digits..].starts_with(')') {
            reason.push_str(&left[..at]);
            left = &after[digits + 1..];
        } else {
            reason.push_str(&left[..at + 4]);
            left = after;
        }
    }
    reason.push_str(left);
    Some(reason)
}

/// The quoted description in `Error Domain=… Code=… "<text>" UserInfo={…}`.
fn ns_error_text(text: &str) -> Option<&str> {
    let rest = text.strip_prefix("Error Domain=")?;
    let start = rest.find('"')? + 1;
    let end = rest.rfind("\" UserInfo=").or_else(|| rest.rfind('"'))?;
    rest.get(start..end)
}

// Finder, the crate's default, drives an AppleScript that needs Automation permission;
// once refused, every later delete fails (spec item 14).
#[cfg(target_os = "macos")]
fn context() -> ::trash::TrashContext {
    use ::trash::macos::{DeleteMethod, TrashContextExtMacos};
    let mut context = ::trash::TrashContext::default();
    context.set_delete_method(DeleteMethod::NsFileManager);
    context
}

#[cfg(not(target_os = "macos"))]
#[cfg(not(test))]
fn context() -> ::trash::TrashContext {
    ::trash::TrashContext::default()
}

/// Answers each call with `F`, which may move the entry somewhere in a temp folder.
#[cfg(test)]
pub(crate) struct FakeTrash<F>(pub(crate) F);

#[cfg(test)]
impl<F> Trasher for FakeTrash<F>
where
    F: Fn(&Path) -> Result<(), String> + Send + Sync,
{
    fn trash(&self, path: &Path) -> Result<(), String> {
        (self.0)(path)
    }
}

#[cfg(test)]
mod tests {
    use crate::test_support::code_of;

    /// What the first `{` at or after `from` encloses, nesting counted.
    fn enclosed(code: &str, from: usize) -> &str {
        let start = from + code[from..].find('{').unwrap() + 1;
        let mut depth = 1;
        for (i, c) in code[start..].char_indices() {
            match c {
                '{' => depth += 1,
                '}' if depth == 1 => return &code[start..start + i],
                '}' => depth -= 1,
                _ => {}
            }
        }
        panic!("no closing brace");
    }

    // F8: the message names the entry already; the reason is the OS's own words.
    #[test]
    fn the_reason_is_the_os_text_without_the_path_or_backticks() {
        let mac = ::trash::Error::Unknown {
            description: concat!(
                "While deleting '\"/Users/me/notes/x\"', `trashItemAtURL` failed: ",
                "Error Domain=NSCocoaErrorDomain Code=513 \"“x” couldn’t be moved to the trash ",
                "because you don’t have permission to access it.\" ",
                "UserInfo={NSURL=file:///Users/me/notes/x}"
            )
            .to_owned(),
        };
        let windows = ::trash::Error::Os {
            code: -2147024875,
            description: "windows error: The device is not ready. (0x80070015)".to_owned(),
        };
        let linux = ::trash::Error::Unknown {
            description: "A mount points file could be opened, but the call to `getmntent` returned NULL.".to_owned(),
        };
        let other = ::trash::Error::CanonicalizePath {
            original: "/Users/me/notes/x".into(),
        };

        assert_eq!(
            super::reason(mac),
            "“x” couldn’t be moved to the trash because you don’t have permission to access it."
        );
        assert_eq!(super::reason(windows), "The device is not ready.");
        assert_eq!(
            super::reason(linux),
            "A mount points file could be opened, but the call to getmntent returned NULL."
        );
        assert_eq!(super::reason(other), "CanonicalizePath");
    }

    // Final review F6: trash 5.4.0's Windows shapes (its src/windows.rs:25-26 and :90).
    #[test]
    fn a_windows_reason_loses_the_prefix_the_path_and_the_code() {
        let os = |description: &str| ::trash::Error::Os {
            code: -2144927694,
            description: description.to_owned(),
        };
        let share = r"windows error: \\server\share\x: the Recycle Bin is not available on this drive (0x80270032)";
        let drive = r"windows error: C:\Users\me\notes\a.md: the source is in use by another process (0x80270030)";
        let long = r"windows error: \\?\C:\notes\a.md: Access is denied. (0x80070005)";
        let whole = "windows error: the shell's file operation failed (0x80004005)";
        let many = r"windows error: C:\notes\drafts\a.md: the source is in use by another process (0x80270030) (and 1 more item(s))";
        let no_path = "windows error: : the Recycle Bin is not available on this drive (0x80270032)";

        assert_eq!(super::reason(os(share)), "the Recycle Bin is not available on this drive");
        assert_eq!(super::reason(os(drive)), "the source is in use by another process");
        assert_eq!(super::reason(os(long)), "Access is denied.");
        assert_eq!(super::reason(os(whole)), "the shell's file operation failed");
        assert_eq!(super::reason(os(many)), "the source is in use by another process (and 1 more item(s))");
        assert_eq!(super::reason(os(no_path)), "the Recycle Bin is not available on this drive");
    }

    /// The attributes written just above the item that starts at `at`.
    fn attributes_above(code: &str, at: usize) -> &str {
        let before = &code[..at];
        let start = before.rfind(['}', ';']).map_or(0, |end| end + 1);
        &before[start..]
    }

    // A real Trash must never be reached, so the source pins what no test may call.
    #[test]
    fn the_real_trash_is_left_out_of_tests_and_uses_ns_file_manager_on_macos() {
        let trash = code_of(include_str!("trash.rs"));
        let folders = code_of(include_str!("folders.rs"));

        let os_trash = trash.find("pub struct OsTrash").expect("OsTrash");
        assert!(attributes_above(&trash, os_trash).contains("#[cfg(not(test))]"));
        let impl_os = trash.find("impl Trasher for OsTrash").expect("its impl");
        assert!(attributes_above(&trash, impl_os).contains("#[cfg(not(test))]"));

        // Finder, the crate's default, drives an AppleScript that needs Automation permission.
        let call = trash
            .find("set_delete_method(DeleteMethod::NsFileManager)")
            .expect("the NsFileManager call");
        let function = trash[..call].rfind("fn ").expect("a function around it");
        let marked = attributes_above(&trash, function);
        assert!(marked.contains("#[cfg(target_os = \"macos\")]"), "{marked}");

        // The adapter deletes through that context, not the crate's Finder default.
        let body = enclosed(&trash, impl_os);
        assert!(body.contains("context().delete("), "{body}");

        for code in [&trash, &folders] {
            for call in ["remove_file(", "remove_dir(", "remove_dir_all("] {
                assert!(!code.contains(call), "{call}");
            }
        }
    }

    // Builds the real adapter's context without calling it.
    #[cfg(target_os = "macos")]
    #[test]
    fn the_real_trash_on_macos_asks_ns_file_manager_not_finder() {
        use ::trash::macos::{DeleteMethod, TrashContextExtMacos};

        let method = super::context().delete_method();

        assert!(matches!(method, DeleteMethod::NsFileManager), "{method:?}");
    }
}
