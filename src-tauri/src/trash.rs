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
        context().delete(path).map_err(|e| match e {
            ::trash::Error::Os { description, .. } | ::trash::Error::Unknown { description } => {
                description
            }
            other => other.to_string(),
        })
    }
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
