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

    // Ruling 82: each command that still rejects with a String, and why no user sees it.
    const STRING_COMMANDS: [(&str, &str); 8] = [
        ("set_window_appearance", "theme.ts only logs it"),
        (
            "spell_check",
            "the spell checker logs it once and stops marking",
        ),
        (
            "spell_suggest",
            "the menu shows no suggestions; the error is logged",
        ),
        (
            "spell_add_word",
            "the word stays marked; the error is logged",
        ),
        (
            "spell_remove_word",
            "Settings > Spelling words the failure itself",
        ),
        (
            "spell_words",
            "Settings > Spelling words the failure itself",
        ),
        (
            "watch_path",
            "it never fails: a failure arrives as WATCH_FAILED, a UiError",
        ),
        ("unwatch_path", "it never fails"),
    ];

    /// Each command in src-tauri/src, outside test modules, with whether it rejects with a String.
    fn commands() -> Vec<(String, bool)> {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut sources = Vec::new();
        for entry in std::fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            if path.extension().is_some_and(|ext| ext == "rs") {
                let source = read_source(&path);
                sources.push(
                    source
                        .split("#[cfg(test)]\nmod tests")
                        .next()
                        .unwrap()
                        .to_owned(),
                );
            }
        }
        // An alias may live in another file than the command that uses it.
        let aliases = aliases_in(&sources.concat());
        sources
            .iter()
            .flat_map(|code| commands_in(code, &aliases))
            .collect()
    }

    // Windows checks out CRLF.
    fn read_source(path: &std::path::Path) -> String {
        std::fs::read_to_string(path).unwrap().replace("\r\n", "\n")
    }

    type Aliases = std::collections::HashMap<String, String>;

    /// Each command in `code`: `#[tauri::command]`, with or without arguments.
    fn commands_in(code: &str, aliases: &Aliases) -> Vec<(String, bool)> {
        let mut found = Vec::new();
        for after in code.split("#[tauri::command").skip(1) {
            if !after.starts_with([']', '(']) {
                continue;
            }
            let after = &after[after.find(']').unwrap() + 1..];
            let signature = &after[..after.find('{').unwrap()];
            let name = signature.split("fn ").nth(1).unwrap();
            let name = &name[..name.find(['<', '(']).unwrap()];
            let returns = signature.rsplit_once("->").map_or("", |(_, ret)| ret);
            let returns: Vec<&str> = returns
                .split_whitespace()
                .take_while(|word| *word != "where")
                .collect();
            let string = rejects_with_string(&normalise(&returns.concat()), aliases);
            found.push((name.trim().to_owned(), string));
        }
        found
    }

    fn scan(source: &str) -> Vec<(String, bool)> {
        commands_in(source, &aliases_in(source))
    }

    /// Each `type Name<..> = ..;`, by name, with its type normalised.
    fn aliases_in(code: &str) -> Aliases {
        code.lines()
            .map(|line| line.trim_start())
            .filter_map(|line| {
                line.strip_prefix("pub ")
                    .unwrap_or(line)
                    .strip_prefix("type ")
            })
            .filter_map(|rest| {
                let (head, body) = rest.split_once('=')?;
                let name = head.split(['<', ' ']).next()?.trim().to_owned();
                Some((name, normalise(body.trim().trim_end_matches(';'))))
            })
            .collect()
    }

    // No spaces, no std paths and no trailing comma, so each spelling reads alike.
    fn normalise(ty: &str) -> String {
        let ty: String = ty.split_whitespace().collect();
        ty.replace("std::result::Result", "Result")
            .replace("core::result::Result", "Result")
            .replace("std::string::String", "String")
            .replace("alloc::string::String", "String")
            .replace(",>", ">")
    }

    fn rejects_with_string(ty: &str, aliases: &Aliases) -> bool {
        let head = &ty[..ty.find('<').unwrap_or(ty.len())];
        if let Some(target) = aliases.get(head) {
            return rejects_with_string(target, aliases);
        }
        let Some(inner) = ty.strip_prefix("Result<").and_then(|t| t.strip_suffix('>')) else {
            return false;
        };
        let error = &inner[last_top_level_comma(inner).map_or(inner.len(), |at| at + 1)..];
        error == "String" || aliases.get(error).is_some_and(|target| target == "String")
    }

    fn last_top_level_comma(args: &str) -> Option<usize> {
        let mut depth = 0;
        let mut last = None;
        for (at, c) in args.char_indices() {
            match c {
                '<' | '(' | '[' => depth += 1,
                '>' | ')' | ']' => depth -= 1,
                ',' if depth == 0 => last = Some(at),
                _ => {}
            }
        }
        last
    }

    /// The command names lib.rs hands to `generate_handler!`.
    fn registered(lib: &str) -> Vec<String> {
        let list = lib.split("generate_handler![").nth(1).unwrap();
        list[..list.find(']').unwrap()]
            .split(',')
            .map(|path| path.rsplit("::").next().unwrap().trim().to_owned())
            .filter(|name| !name.is_empty())
            .collect()
    }

    #[test]
    fn only_the_listed_commands_reject_with_a_string() {
        let found = commands();
        let lib = read_source(&std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src/lib.rs"));
        let mut names: Vec<&str> = found.iter().map(|(name, _)| name.as_str()).collect();
        let mut handled = registered(&lib);
        names.sort_unstable();
        handled.sort_unstable();
        assert!(handled.len() > 20, "lib.rs registers only {handled:?}");
        assert_eq!(
            names, handled,
            "every registered command must be found and classified"
        );

        let mut strings: Vec<&str> = found
            .iter()
            .filter(|(_, s)| *s)
            .map(|(n, _)| n.as_str())
            .collect();
        let mut allowed: Vec<&str> = STRING_COMMANDS.iter().map(|(name, _)| *name).collect();
        strings.sort_unstable();
        allowed.sort_unstable();
        assert_eq!(
            strings, allowed,
            "a String error reaches no catalog: return UiError, or list it with a reason"
        );
    }

    // Critic M3.2 finding 1: each probe once passed the gate unseen.
    const STRING_PROBES: [(&str, &str); 6] = [
        (
            "a where clause",
            "#[tauri::command]\npub async fn probe<R: Runtime>(app: AppHandle<R>) -> Result<(), String>\nwhere\n    R: Send,\n{\n",
        ),
        (
            "std::result::Result",
            "#[tauri::command]\npub fn probe() -> std::result::Result<(), String> {\n",
        ),
        (
            "an attribute with arguments",
            "#[tauri::command(rename_all = \"snake_case\")]\npub fn probe() -> Result<(), String> {\n",
        ),
        (
            "a type alias",
            "type Probe<T> = Result<T, String>;\n\n#[tauri::command]\npub fn probe() -> Probe<()> {\n",
        ),
        (
            "a trailing comma",
            "#[tauri::command]\npub fn probe() -> Result<(),\n    String,\n> {\n",
        ),
        (
            "std::string::String",
            "#[tauri::command]\npub fn probe() -> Result<(), std::string::String> {\n",
        ),
    ];

    #[test]
    fn the_scan_finds_each_way_of_writing_a_string_error() {
        let missed: Vec<&str> = STRING_PROBES
            .iter()
            .filter(|(_, source)| scan(source) != [("probe".to_owned(), true)])
            .map(|(how, _)| *how)
            .collect();
        assert_eq!(missed, Vec::<&str>::new());
    }

    #[test]
    fn the_scan_passes_a_string_that_is_not_the_error() {
        for source in [
            "#[tauri::command]\npub fn probe() -> Result<String, UiError> {\n",
            "#[tauri::command]\npub fn probe() -> Result<Vec<String>, UiError> {\n",
            "#[tauri::command]\npub fn probe(path: String) -> UpdateState {\n",
            "#[tauri::command]\npub fn probe(path: String) {\n",
            "type Answer<T> = Result<T, UiError>;\n#[tauri::command]\npub fn probe() -> Answer<String> {\n",
        ] {
            assert_eq!(scan(source), [("probe".to_owned(), false)], "{source}");
        }
    }

    #[test]
    fn registered_names_come_from_generate_handler() {
        let lib = "x.invoke_handler(tauri::generate_handler![\n    files::a,\n    b::c\n])";
        assert_eq!(registered(lib), ["a", "c"]);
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
