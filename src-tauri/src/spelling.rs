//! Spell checking for every window: the SCOWL dictionaries, read-only and loaded once
//! per process, and the personal word list kept beside them (spell checker spec items 4, 10).

use std::collections::BTreeSet;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock, PoisonError};

use serde::Serialize;
use spellbook::Dictionary;
use tauri::{AppHandle, Emitter, Manager, Runtime, State};

pub const SPELLING_WORDS_CHANGED: &str = "lintel://spelling-words-changed";
const WORDS_FILE: &str = "dictionary.txt";
const MAX_SUGGESTIONS: usize = 5;

const GB_AFF: &str = include_str!("../dictionaries/en_GB-ise.aff");
const GB_DIC: &str = include_str!("../dictionaries/en_GB-ise.dic");
const US_AFF: &str = include_str!("../dictionaries/en_US.aff");
const US_DIC: &str = include_str!("../dictionaries/en_US.dic");

#[derive(Clone, Copy, Debug, PartialEq)]
enum Lang {
    Gb,
    Us,
}

impl Lang {
    fn parse(lang: &str) -> Result<Self, String> {
        match lang {
            "en-GB" => Ok(Lang::Gb),
            "en-US" => Ok(Lang::Us),
            _ => {
                Err("There is no spelling dictionary for that language. Use en-GB or en-US.".into())
            }
        }
    }

    /// Parsed on first use, then shared by every window for the rest of the run.
    fn dictionary(self) -> Result<&'static Dictionary, String> {
        static GB: OnceLock<Result<Dictionary, String>> = OnceLock::new();
        static US: OnceLock<Result<Dictionary, String>> = OnceLock::new();
        let (cell, aff, dic) = match self {
            Lang::Gb => (&GB, GB_AFF, GB_DIC),
            Lang::Us => (&US, US_AFF, US_DIC),
        };
        cell.get_or_init(|| load(self, aff, dic))
            .as_ref()
            .map_err(Clone::clone)
    }
}

#[cfg(test)]
static LOADS: [std::sync::atomic::AtomicUsize; 2] = [
    std::sync::atomic::AtomicUsize::new(0),
    std::sync::atomic::AtomicUsize::new(0),
];

fn load(lang: Lang, aff: &str, dic: &str) -> Result<Dictionary, String> {
    #[cfg(test)]
    LOADS[lang as usize].fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    #[cfg(not(test))]
    let _ = lang;
    Dictionary::new(aff, dic).map_err(|err| err.to_string())
}

/// The `spelling-words-changed` event: what one add or remove changed.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct WordsChanged {
    added: Vec<String>,
    removed: Vec<String>,
}

/// The personal word list: `dictionary.txt` in `folder`, one word per line.
pub struct WordList {
    file: PathBuf,
    words: Mutex<BTreeSet<String>>,
}

impl WordList {
    /// Reads the list; a missing file is an empty list. An unreadable one is an error,
    /// so a later save cannot overwrite words it never read.
    pub fn open(folder: &Path) -> Result<Self, String> {
        let file = folder.join(WORDS_FILE);
        let words = match std::fs::read_to_string(&file) {
            Ok(text) => text
                .lines()
                .map(str::trim)
                .filter(|word| !word.is_empty())
                .map(str::to_owned)
                .collect(),
            Err(err) if err.kind() == io::ErrorKind::NotFound => BTreeSet::new(),
            Err(err) => return Err(format!("Could not read {}: {err}", file.display())),
        };
        Ok(Self {
            file,
            words: Mutex::new(words),
        })
    }

    /// The saved words, sorted as a person reads them.
    fn words(&self) -> Vec<String> {
        let mut words: Vec<String> = self.lock().iter().cloned().collect();
        words.sort_by_cached_key(|word| (word.to_lowercase(), word.clone()));
        words
    }

    fn add(
        &self,
        word: &str,
        notify: impl FnOnce(&WordsChanged) -> Result<(), String>,
    ) -> Result<(), String> {
        let word = clean(word)?;
        self.change(notify, |words| {
            words.insert(word.clone()).then(|| WordsChanged {
                added: vec![word],
                removed: Vec::new(),
            })
        })
    }

    fn remove(
        &self,
        word: &str,
        notify: impl FnOnce(&WordsChanged) -> Result<(), String>,
    ) -> Result<(), String> {
        let word = word.trim().to_owned();
        self.change(notify, |words| {
            words.remove(&word).then(|| WordsChanged {
                added: Vec::new(),
                removed: vec![word],
            })
        })
    }

    // Saves and notifies inside the lock, so the file and the events follow the order
    // of the changes. The list in memory changes only once the file is saved.
    fn change(
        &self,
        notify: impl FnOnce(&WordsChanged) -> Result<(), String>,
        edit: impl FnOnce(&mut BTreeSet<String>) -> Option<WordsChanged>,
    ) -> Result<(), String> {
        let mut words = self.lock();
        let mut edited = words.clone();
        let Some(change) = edit(&mut edited) else {
            return Ok(());
        };
        self.save(&edited)?;
        *words = edited;
        notify(&change)
    }

    fn save(&self, words: &BTreeSet<String>) -> Result<(), String> {
        let fail = |err: io::Error| format!("Could not save {}: {err}", self.file.display());
        let text: String = words.iter().map(|word| format!("{word}\n")).collect();
        if let Some(folder) = self.file.parent() {
            std::fs::create_dir_all(folder).map_err(fail)?;
        }
        crate::files::write_atomic(&self.file, text.as_bytes(), None).map_err(fail)
    }

    /// Whether the list holds `word`. As in Hunspell, a lowercase entry also matches its
    /// Title and ALL-CAPS forms, and a Title entry its ALL-CAPS form.
    fn holds(words: &BTreeSet<String>, word: &str) -> bool {
        if words.contains(word) {
            return true;
        }
        let lower = word.to_lowercase();
        if is_all_caps(word) {
            words.contains(&lower) || words.contains(&title_case(&lower))
        } else {
            is_title_case(word) && words.contains(&lower)
        }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, BTreeSet<String>> {
        self.words.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// One line of dictionary.txt must hold exactly one word.
fn clean(word: &str) -> Result<String, String> {
    let word = word.trim();
    if word.is_empty() {
        return Err("A saved word cannot be blank.".into());
    }
    if word.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("A saved word must be one word, with no spaces.".into());
    }
    Ok(word.to_owned())
}

fn is_all_caps(word: &str) -> bool {
    word.chars().any(char::is_uppercase) && !word.chars().any(char::is_lowercase)
}

fn is_title_case(word: &str) -> bool {
    let mut chars = word.chars();
    chars.next().is_some_and(char::is_uppercase) && !chars.any(char::is_uppercase)
}

fn title_case(lower: &str) -> String {
    let mut chars = lower.chars();
    chars
        .next()
        .map(|first| first.to_uppercase().chain(chars).collect())
        .unwrap_or_default()
}

fn check_words(lang: &str, list: &WordList, words: &[String]) -> Result<Vec<bool>, String> {
    let dictionary = Lang::parse(lang)?.dictionary()?;
    let mut right: Vec<bool> = words.iter().map(|word| dictionary.check(word)).collect();
    // The lock is taken only for words the dictionary does not know.
    if right.contains(&false) {
        let saved = list.lock();
        for (ok, word) in right.iter_mut().zip(words) {
            *ok = *ok || WordList::holds(&saved, word);
        }
    }
    Ok(right)
}

fn suggest(lang: &str, word: &str) -> Result<Vec<String>, String> {
    let mut found = Vec::new();
    Lang::parse(lang)?.dictionary()?.suggest(word, &mut found);
    found.truncate(MAX_SUGGESTIONS);
    Ok(found)
}

/// The app's word list, opened from the config folder on first use.
#[derive(Default)]
pub struct PersonalWords(OnceLock<WordList>);

impl PersonalWords {
    fn get<R: Runtime>(&self, app: &AppHandle<R>) -> Result<&WordList, String> {
        if let Some(list) = self.0.get() {
            return Ok(list);
        }
        let folder = app.path().app_config_dir().map_err(|err| err.to_string())?;
        let _ = self.0.set(WordList::open(&folder)?);
        Ok(self.0.get().expect("set above"))
    }
}

/// Whether each word is spelt right in `lang` ("en-GB" or "en-US"), in the same order.
#[tauri::command]
pub async fn spell_check<R: Runtime>(
    app: AppHandle<R>,
    personal: State<'_, PersonalWords>,
    lang: String,
    words: Vec<String>,
) -> Result<Vec<bool>, String> {
    check_words(&lang, personal.get(&app)?, &words)
}

/// Up to five spellings for `word`, best first. Saved words are never offered
/// (spelling Ruling 2).
#[tauri::command]
pub async fn spell_suggest(lang: String, word: String) -> Result<Vec<String>, String> {
    suggest(&lang, &word)
}

#[tauri::command]
pub async fn spell_add_word<R: Runtime>(
    app: AppHandle<R>,
    personal: State<'_, PersonalWords>,
    word: String,
) -> Result<(), String> {
    personal.get(&app)?.add(&word, |change| {
        app.emit(SPELLING_WORDS_CHANGED, change)
            .map_err(|err| err.to_string())
    })
}

#[tauri::command]
pub async fn spell_remove_word<R: Runtime>(
    app: AppHandle<R>,
    personal: State<'_, PersonalWords>,
    word: String,
) -> Result<(), String> {
    personal.get(&app)?.remove(&word, |change| {
        app.emit(SPELLING_WORDS_CHANGED, change)
            .map_err(|err| err.to_string())
    })
}

#[tauri::command]
pub async fn spell_words<R: Runtime>(
    app: AppHandle<R>,
    personal: State<'_, PersonalWords>,
) -> Result<Vec<String>, String> {
    Ok(personal.get(&app)?.words())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::Ordering;
    use std::sync::Arc;

    /// A word list in a fresh temp folder, removed when dropped.
    struct TempList {
        folder: PathBuf,
        list: WordList,
    }

    impl TempList {
        fn new() -> Self {
            let folder = crate::test_support::temp_dir("spelling");
            let list = WordList::open(&folder).unwrap();
            Self { folder, list }
        }

        fn reopened(&self) -> WordList {
            WordList::open(&self.folder).unwrap()
        }
    }

    impl Drop for TempList {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.folder);
        }
    }

    fn strings(words: &[&str]) -> Vec<String> {
        words.iter().map(|w| w.to_string()).collect()
    }

    fn passes(lang: &str, list: &WordList, word: &str) -> bool {
        check_words(lang, list, &strings(&[word])).unwrap()[0]
    }

    fn quiet(_: &WordsChanged) -> Result<(), String> {
        Ok(())
    }

    #[test]
    fn en_gb_takes_british_spellings_and_marks_american_ones() {
        let temp = TempList::new();
        let words = strings(&["colour", "organise", "color", "organize"]);
        assert_eq!(
            check_words("en-GB", &temp.list, &words).unwrap(),
            [true, true, false, false]
        );
    }

    #[test]
    fn en_us_takes_american_spellings_and_marks_british_ones() {
        let temp = TempList::new();
        let words = strings(&["colour", "organise", "color", "organize"]);
        assert_eq!(
            check_words("en-US", &temp.list, &words).unwrap(),
            [false, false, true, true]
        );
    }

    // spellbook gives ten for "teh"; the card shows five (spelling Ruling 5).
    #[test]
    fn suggestions_for_teh_include_the_and_stop_at_five() {
        for lang in ["en-GB", "en-US"] {
            let found = suggest(lang, "teh").unwrap();
            assert!(found.contains(&"the".to_string()), "{lang}: {found:?}");
            assert_eq!(found.len(), MAX_SUGGESTIONS, "{lang}: {found:?}");
        }
    }

    #[test]
    fn an_unknown_language_is_an_error_not_a_panic() {
        let temp = TempList::new();
        for lang in ["fr", "en", "", "en-gb", "en_GB"] {
            assert!(
                check_words(lang, &temp.list, &strings(&["colour"])).is_err(),
                "{lang}"
            );
            assert!(suggest(lang, "teh").is_err(), "{lang}");
        }
    }

    // Guards the .gitattributes line: a CRLF checkout would embed `\r` in every entry.
    #[test]
    fn the_embedded_dictionaries_have_no_carriage_returns() {
        for (name, text) in [
            ("en_GB-ise.aff", GB_AFF),
            ("en_GB-ise.dic", GB_DIC),
            ("en_US.aff", US_AFF),
            ("en_US.dic", US_DIC),
        ] {
            assert!(!text.contains('\r'), "{name} has a carriage return");
        }
    }

    #[test]
    fn each_dictionary_loads_once_per_process() {
        let threads: Vec<_> = (0..4)
            .map(|_| {
                std::thread::spawn(|| {
                    for _ in 0..3 {
                        Lang::Gb.dictionary().unwrap();
                        Lang::Us.dictionary().unwrap();
                    }
                })
            })
            .collect();
        for thread in threads {
            thread.join().unwrap();
        }
        assert_eq!(LOADS[Lang::Gb as usize].load(Ordering::SeqCst), 1);
        assert_eq!(LOADS[Lang::Us as usize].load(Ordering::SeqCst), 1);
    }

    #[test]
    fn a_saved_word_passes_in_both_languages_survives_a_reload_and_goes_on_remove() {
        let temp = TempList::new();
        let word = "zorbleflax";
        assert!(!passes("en-GB", &temp.list, word));
        assert!(!passes("en-US", &temp.list, word));

        temp.list.add(word, quiet).unwrap();
        assert!(passes("en-GB", &temp.list, word));
        assert!(passes("en-US", &temp.list, word));
        let reloaded = temp.reopened();
        assert!(passes("en-GB", &reloaded, word));
        assert_eq!(reloaded.words(), [word]);

        temp.list.remove(word, quiet).unwrap();
        assert!(!passes("en-GB", &temp.list, word));
        assert!(!passes("en-US", &temp.list, word));
        assert!(!passes("en-GB", &temp.reopened(), word));
    }

    // Spelling Ruling 2: the dictionaries are never changed, so removing a saved word that
    // is also a dictionary word leaves it spelt right, and a word can be added again.
    #[test]
    fn removing_a_saved_dictionary_word_keeps_it_right_and_it_can_be_added_again() {
        let temp = TempList::new();
        temp.list.add("colour", quiet).unwrap();
        temp.list.remove("colour", quiet).unwrap();
        assert!(passes("en-GB", &temp.list, "colour"));
        assert!(!passes("en-US", &temp.list, "colour"));

        temp.list.add("Qwzzle", quiet).unwrap();
        temp.list.remove("Qwzzle", quiet).unwrap();
        temp.list.add("Qwzzle", quiet).unwrap();
        assert!(passes("en-GB", &temp.list, "Qwzzle"));
    }

    // Spelling Ruling 2: separate lists per test folder, so parallel tests never share words.
    #[test]
    fn two_lists_in_different_folders_do_not_share_words() {
        let (a, b) = (TempList::new(), TempList::new());
        a.list.add("color", quiet).unwrap();
        assert!(passes("en-GB", &a.list, "color"));
        assert!(!passes("en-GB", &b.list, "color"));
    }

    #[test]
    fn a_lowercase_word_also_passes_in_title_and_capitals_as_hunspell_does() {
        let temp = TempList::new();
        temp.list.add("zorbleflax", quiet).unwrap();
        temp.list.add("Qwzzle", quiet).unwrap();
        for (word, expected) in [
            ("zorbleflax", true),
            ("Zorbleflax", true),
            ("ZORBLEFLAX", true),
            ("zORBLEFLAX", false),
            ("ZorbleFlax", false),
            ("Qwzzle", true),
            ("QWZZLE", true),
            ("qwzzle", false),
        ] {
            assert_eq!(passes("en-GB", &temp.list, word), expected, "{word}");
        }
    }

    #[test]
    fn two_threads_adding_at_once_lose_neither_word() {
        let temp = TempList::new();
        let list = Arc::new(temp.reopened());
        let threads: Vec<_> = (0..2)
            .map(|n| {
                let list = Arc::clone(&list);
                std::thread::spawn(move || {
                    for i in 0..25 {
                        list.add(&format!("thread{n}word{i}"), quiet).unwrap();
                    }
                })
            })
            .collect();
        for thread in threads {
            thread.join().unwrap();
        }
        assert_eq!(list.words().len(), 50);
        assert_eq!(temp.reopened().words().len(), 50);
    }

    #[test]
    fn a_file_with_crlf_line_endings_and_blank_lines_loads() {
        let temp = TempList::new();
        std::fs::write(
            temp.folder.join(WORDS_FILE),
            "zorbleflax\r\n\r\nQwzzle\r\n   \r\ncafé\r\n",
        )
        .unwrap();
        let list = temp.reopened();
        assert_eq!(list.words(), ["café", "Qwzzle", "zorbleflax"]);
        assert!(passes("en-GB", &list, "zorbleflax"));
        assert!(passes("en-US", &list, "Qwzzle"));
    }

    #[test]
    fn the_file_is_utf8_with_one_word_per_line() {
        let temp = TempList::new();
        temp.list.add("zorbleflax", quiet).unwrap();
        temp.list.add("café", quiet).unwrap();
        let text = std::fs::read_to_string(temp.folder.join(WORDS_FILE)).unwrap();
        assert_eq!(text, "café\nzorbleflax\n");
    }

    #[test]
    fn adding_and_removing_each_send_the_change_once() {
        let temp = TempList::new();
        let heard = Mutex::new(Vec::new());
        let note = |change: &WordsChanged| {
            heard
                .lock()
                .unwrap()
                .push(serde_json::to_value(change).unwrap());
            Ok(())
        };
        temp.list.add(" zorbleflax\n", note).unwrap();
        temp.list.add("zorbleflax", note).unwrap();
        temp.list.remove("zorbleflax", note).unwrap();
        temp.list.remove("zorbleflax", note).unwrap();
        assert_eq!(
            *heard.lock().unwrap(),
            [
                serde_json::json!({ "added": ["zorbleflax"], "removed": [] }),
                serde_json::json!({ "added": [], "removed": ["zorbleflax"] }),
            ]
        );
    }

    #[test]
    fn a_blank_word_or_one_with_spaces_is_refused_and_nothing_is_written() {
        let temp = TempList::new();
        for word in ["", "   ", "two words", "a\nb", "tab\there"] {
            assert!(temp.list.add(word, quiet).is_err(), "{word:?}");
        }
        assert!(temp.list.words().is_empty());
        assert!(!temp.folder.join(WORDS_FILE).exists());
    }

    #[test]
    fn the_app_keeps_its_word_list_in_the_config_folder() {
        let dir = crate::test_support::temp_dir("spelling-app");
        let app = tauri::test::mock_builder()
            .build(crate::test_support::mock_context_in(&dir))
            .unwrap();
        let personal = PersonalWords::default();
        let list = personal.get(app.handle()).unwrap();
        list.add("zorbleflax", quiet).unwrap();
        let config = app.path().app_config_dir().unwrap();
        assert_eq!(
            std::fs::read_to_string(config.join(WORDS_FILE)).unwrap(),
            "zorbleflax\n"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    // Settings lists and removes saved words, nothing more (spelling Ruling 1).
    #[test]
    fn every_spell_command_has_its_permission_entries() {
        let build = include_str!("../build.rs");
        let main = include_str!("../capabilities/default.json");
        let settings = include_str!("../capabilities/settings.json");
        for command in [
            "spell_check",
            "spell_suggest",
            "spell_add_word",
            "spell_remove_word",
            "spell_words",
        ] {
            let permission = format!("\"allow-{}\"", command.replace('_', "-"));
            assert!(
                build.contains(&format!("\"{command}\"")),
                "build.rs lacks {command}"
            );
            assert!(
                main.contains(&permission),
                "default.json lacks {permission}"
            );
            let in_settings = matches!(command, "spell_words" | "spell_remove_word");
            assert_eq!(
                settings.contains(&permission),
                in_settings,
                "settings.json and {permission}"
            );
        }
    }
}
