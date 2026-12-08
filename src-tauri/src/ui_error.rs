//! Errors a user sees (spec item 7). The front end shows the catalog entry `errors.<code>`
//! filled with `args`, and `message` only for a code its catalog lacks.

use std::collections::BTreeMap;
use std::fmt;

use serde::Serialize;

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct UiError {
    pub code: &'static str,
    pub args: BTreeMap<&'static str, String>,
    /// English, as the catalog's English entry for `code` reads once filled.
    pub message: String,
}

impl UiError {
    /// `english` is the catalog's English entry for `code`, with `{name}` for each arg.
    /// uiError.test.ts checks each call against en.ts, so keep both as literals here.
    pub fn new<const N: usize>(
        code: &'static str,
        english: &str,
        args: [(&'static str, String); N],
    ) -> Self {
        let args = BTreeMap::from(args);
        let message = fill(english, &args);
        Self {
            code,
            args,
            message,
        }
    }

    /// Text from the OS or a library with no sentence of Lintel's around it.
    pub fn plain(text: impl Into<String>) -> Self {
        UiError::new("uiError.plain", "{text}", [("text", text.into())])
    }
}

// One pass, as the front end's `t` fills, so a value holding `{name}` is never filled again.
fn fill(english: &str, args: &BTreeMap<&'static str, String>) -> String {
    let mut out = String::with_capacity(english.len());
    let mut rest = english;
    while let Some(open) = rest.find('{') {
        out.push_str(&rest[..open]);
        let after = &rest[open + 1..];
        let named = after
            .find('}')
            .and_then(|close| Some((args.get(&after[..close])?, close)));
        match named {
            Some((value, close)) => {
                out.push_str(value);
                rest = &after[close + 1..];
            }
            None => {
                out.push('{');
                rest = after;
            }
        }
    }
    out.push_str(rest);
    out
}

impl fmt::Display for UiError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn serialises_its_code_args_and_english_message() {
        let err = UiError::new(
            "files.notRead",
            "Could not read {path}: {reason}",
            [("path", "/a.md".to_owned()), ("reason", "gone".to_owned())],
        );

        assert_eq!(
            serde_json::to_value(&err).unwrap(),
            json!({
                "code": "files.notRead",
                "args": { "path": "/a.md", "reason": "gone" },
                "message": "Could not read /a.md: gone",
            })
        );
        assert_eq!(err.to_string(), "Could not read /a.md: gone");
    }

    #[test]
    fn a_value_is_never_filled_again() {
        let err = UiError::new(
            "files.notRead",
            "Could not read {path}: {reason}",
            [
                ("path", "/{reason}.md".to_owned()),
                ("reason", "gone".to_owned()),
            ],
        );

        assert_eq!(err.message, "Could not read /{reason}.md: gone");
    }

    #[test]
    fn leaves_braces_that_name_no_arg() {
        let err = UiError::new("x.y", "a {b} {c", [("d", "e".to_owned())]);

        assert_eq!(err.message, "a {b} {c");
    }

    #[test]
    fn plain_text_is_its_own_message() {
        let err = UiError::plain("Access is denied.");

        assert_eq!(err.code, "uiError.plain");
        assert_eq!(
            err.args,
            BTreeMap::from([("text", "Access is denied.".to_owned())])
        );
        assert_eq!(err.message, "Access is denied.");
    }
}
