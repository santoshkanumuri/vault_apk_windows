//! SEC-4: the rule a new master password must pass, on every path that sets one.
//!
//! Every Drive backup and `.pvault` export opens with the master password alone, so anyone with a
//! copy can guess at it offline for as long as they like. A new master password must therefore
//! be hard to guess, by either of two tests:
//!
//! - zxcvbn (Dropbox's estimator, the `zxcvbn` crate) rates it 3 or more on its 0 to 4 scale,
//!   counting only the guesses for the parts it found. For a password it splits into n parts,
//!   zxcvbn itself adds 10,000^(n-1) guesses, for an attacker who doesn't know how many parts
//!   there are. Cracking rules do: "Summer2024!!" (a common word, a recent year, a repeated symbol)
//!   gets just over 10^8 guesses that way, score 3, though each part is among the first an attacker
//!   tries. Without that allowance it needs about 2 million, score 2. The parts are counted as
//!   zxcvbn counts its whole sequence otherwise: n! times the product of each part's guesses, with
//!   zxcvbn's own score thresholds.
//! - It is a passphrase of four or more words ([is_passphrase]).
//!
//! Both need [MIN_LENGTH] characters. A password longer than [MAX_SCORED_CHARS] passes without
//! scoring: zxcvbn's work grows with the length, and it reads only the first 100 characters.
//!
//! This module only computes. It never logs or keeps the password or what zxcvbn found in it.
//! `master_password_check.rs` applies the rule and asks for the words that are personal here.

use serde::Serialize;
use zxcvbn::matching::patterns::{DictionaryPattern, MatchPattern};
use zxcvbn::{Entropy, Match};

/// The vault's own minimum (`MIN_PASSWORD_LENGTH` in vault.rs), checked here too so one verdict covers it.
pub const MIN_LENGTH: usize = 12;
/// zxcvbn's guidance: "Any score less than 3 should be considered too weak."
pub const MIN_SCORE: u8 = 3;
/// Longer passwords pass without scoring.
pub const MAX_SCORED_CHARS: usize = 100;
/// A passphrase has at least this many different words...
pub const MIN_PASSPHRASE_WORDS: usize = 4;
/// ...of at least this many letters each.
pub const MIN_WORD_LETTERS: usize = 3;
/// At most this many context words go to zxcvbn, each at most [MAX_CONTEXT_WORD_CHARS] long.
const MAX_CONTEXT_WORDS: usize = 12;
const MAX_CONTEXT_WORD_CHARS: usize = 64;

/// What the screens say about a master password that fails the rule (src/text/master-password-check.ts).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Reason {
    /// Fewer than [MIN_LENGTH] characters.
    TooShort,
    /// It contains a context word: the app's name, the Windows user name or the Google account.
    Personal,
    /// One of the most common passwords, as it is.
    CommonPassword,
    /// A common password with a capital, a reversal or look-alike swaps (P@ssw0rd).
    CommonWithChanges,
    /// One word with a year or date and other digits or symbols around it (Summer2024!!).
    WordAndYear,
    /// One word with digits or symbols around it (Princess123!).
    WordAndNumbers,
    /// A single dictionary word.
    SingleWord,
    /// Mostly first names or surnames.
    Names,
    /// Keys next to each other (qwertyuiop, zxcvbn).
    Keyboard,
    /// Repeated characters or chunks (aaaa, abcabc).
    Repeats,
    /// Runs like abcd or 6543.
    Sequence,
    /// Mostly a date or a year.
    Dates,
    /// Too easy to guess for some other reason.
    TooSimple,
}

/// The rule's answer for one password. Serialized for `check_master_password`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Verdict {
    /// Passes the rule: it may become the master password.
    pub acceptable: bool,
    /// For the strength bar, on zxcvbn's 0 to 4 scale: at least [MIN_SCORE] when acceptable,
    /// below it when not.
    pub score: u8,
    /// Why it fails; `None` when acceptable.
    pub reason: Option<Reason>,
}

/// The rule. `context` holds words an attacker may know about this person or this app
/// ([context_words]); zxcvbn ranks them as the easiest guesses.
pub fn check(password: &str, context: &[&str]) -> Verdict {
    let length = password.chars().count();
    if length > MAX_SCORED_CHARS {
        return Verdict { acceptable: true, score: 4, reason: None };
    }
    let entropy = zxcvbn::zxcvbn(password, context);
    let score = parts_score(&entropy);
    let acceptable = length >= MIN_LENGTH && (score >= MIN_SCORE || is_passphrase(password, context));
    if acceptable {
        return Verdict { acceptable, score: score.max(MIN_SCORE), reason: None };
    }
    let reason = if length < MIN_LENGTH { Reason::TooShort } else { reason(entropy.sequence(), context) };
    Verdict { acceptable, score: score.min(MIN_SCORE - 1), reason: Some(reason) }
}

/// Four or more random words, as the passphrase generator makes them. The password is split at
/// every character that isn't a letter (spaces, hyphens, dots, digits, symbols). Pieces of at least
/// [MIN_WORD_LETTERS] letters are words; shorter pieces are ignored. It is a passphrase when it has
/// at least [MIN_PASSPHRASE_WORDS] words and no word twice, ignoring case. A word that is one letter
/// repeated (aaa) or a context word (nuvori) doesn't count, and a repeated word disqualifies it.
pub fn is_passphrase(password: &str, context: &[&str]) -> bool {
    let mut seen: Vec<String> = Vec::new();
    let mut counted = 0;
    for piece in password.split(|character: char| !character.is_alphabetic()) {
        if piece.chars().count() < MIN_WORD_LETTERS {
            continue;
        }
        let word = piece.to_lowercase();
        if seen.contains(&word) {
            return false;
        }
        let mut letters = word.chars();
        let first = letters.next();
        let one_letter = letters.all(|letter| Some(letter) == first);
        let personal = context.iter().any(|known| known.to_lowercase() == word);
        if !one_letter && !personal {
            counted += 1;
        }
        seen.push(word);
    }
    counted >= MIN_PASSPHRASE_WORDS
}

/// Context words for zxcvbn: "nuvori", the Windows user name and the Google account this vault
/// uses for Drive, each also split into its parts (john.smith@example.com gives john.smith,
/// johnsmith, john and smith). Lowercase, at least 3 characters, no repeats, at most 12.
pub fn context_words(user_name: Option<&str>, account: Option<&str>) -> Vec<String> {
    fn push(words: &mut Vec<String>, word: &str) {
        let word = word.trim().to_lowercase();
        let length = word.chars().count();
        if (MIN_WORD_LETTERS..=MAX_CONTEXT_WORD_CHARS).contains(&length) && !words.contains(&word) && words.len() < MAX_CONTEXT_WORDS {
            words.push(word);
        }
    }
    let mut words = Vec::new();
    push(&mut words, "nuvori");
    for source in [user_name, account].into_iter().flatten() {
        push(&mut words, source);
        let local = source.split('@').next().unwrap_or_default();
        push(&mut words, local);
        push(&mut words, &local.chars().filter(|character| character.is_alphanumeric()).collect::<String>());
        for part in local.split(|character: char| !character.is_alphanumeric()) {
            push(&mut words, part);
        }
    }
    words
}

/// zxcvbn's score for the parts it found, without its allowance for each extra part (see the
/// module notes). Never above zxcvbn's own score.
fn parts_score(entropy: &Entropy) -> u8 {
    let sequence = entropy.sequence();
    let product = sequence.iter().try_fold(1u64, |product, part| part.guesses.map(|guesses| product.saturating_mul(guesses.max(1))));
    let guesses = match product {
        Some(product) => (1..=sequence.len() as u64).fold(1u64, |factorial, n| factorial.saturating_mul(n)).saturating_mul(product),
        None => entropy.guesses(),
    };
    score_for(guesses).min(u8::from(entropy.score()))
}

/// zxcvbn's thresholds (`calculate_score` in its time_estimates.rs).
fn score_for(guesses: u64) -> u8 {
    const DELTA: u64 = 5;
    match guesses {
        guesses if guesses < 1_000 + DELTA => 0,
        guesses if guesses < 1_000_000 + DELTA => 1,
        guesses if guesses < 100_000_000 + DELTA => 2,
        guesses if guesses < 10_000_000_000 + DELTA => 3,
        _ => 4,
    }
}

/// zxcvbn's word lists. Its own type for them isn't exported, so its debug name is read instead;
/// the tests below fail if a newer zxcvbn renames them.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum List {
    Passwords,
    Words,
    Names,
    Context,
}

fn list(pattern: &DictionaryPattern) -> List {
    match format!("{:?}", pattern.dictionary_name).as_str() {
        "Passwords" => List::Passwords,
        "FemaleNames" | "MaleNames" | "Surnames" => List::Names,
        "UserInputs" => List::Context,
        _ => List::Words,
    }
}

fn dictionary(part: &Match) -> Option<&DictionaryPattern> {
    match &part.pattern {
        MatchPattern::Dictionary(pattern) => Some(pattern),
        _ => None,
    }
}

fn has_letter(text: &str) -> bool {
    text.chars().any(char::is_alphabetic)
}

/// A year in digits: a run of exactly four digits from 1800 to 2099.
fn has_year(text: &str) -> bool {
    text.split(|character: char| !character.is_ascii_digit())
        .any(|run| run.len() == 4 && matches!(run.parse::<u16>(), Ok(1800..=2099)))
}

fn is_year_or_date(part: &Match) -> bool {
    match &part.pattern {
        MatchPattern::Date(_) => true,
        MatchPattern::Regex(pattern) => pattern.regex_name == "recent_year",
        _ => has_year(&part.token),
    }
}

/// The plainest true reason for a password that fails, from the parts zxcvbn found.
fn reason(sequence: &[Match], context: &[&str]) -> Reason {
    let personal = sequence.iter().filter_map(dictionary).any(|pattern| {
        list(pattern) == List::Context || context.iter().any(|known| known.to_lowercase() == pattern.matched_word)
    });
    if personal {
        return Reason::Personal;
    }
    // Words are the dictionary parts with letters; everything else is padding ("2024", "!!", "123").
    let words: Vec<&Match> = sequence.iter().filter(|part| dictionary(part).is_some() && has_letter(&part.token)).collect();
    let padding_only = sequence
        .iter()
        .filter(|part| !(dictionary(part).is_some() && has_letter(&part.token)))
        .all(|part| !has_letter(&part.token));
    if words.len() == 1 && sequence.len() > 1 && padding_only {
        let year = sequence.iter().filter(|part| !has_letter(&part.token)).any(is_year_or_date);
        return if year { Reason::WordAndYear } else { Reason::WordAndNumbers };
    }
    let Some(longest) = sequence.iter().max_by_key(|part| part.token.chars().count()) else {
        return Reason::TooSimple;
    };
    let alone = sequence.len() == 1;
    match &longest.pattern {
        MatchPattern::Dictionary(pattern) => match list(pattern) {
            List::Passwords if alone && !pattern.l33t && !pattern.reversed => Reason::CommonPassword,
            List::Passwords => Reason::CommonWithChanges,
            List::Names => Reason::Names,
            List::Context => Reason::Personal,
            List::Words if alone => Reason::SingleWord,
            List::Words => Reason::TooSimple,
        },
        MatchPattern::Spatial(_) => Reason::Keyboard,
        MatchPattern::Repeat(_) => Reason::Repeats,
        MatchPattern::Sequence(_) => Reason::Sequence,
        MatchPattern::Date(_) => Reason::Dates,
        MatchPattern::Regex(pattern) if pattern.regex_name == "recent_year" => Reason::Dates,
        _ => Reason::TooSimple,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const CONTEXT: &[&str] = &["nuvori"];

    fn verdict(password: &str) -> Verdict {
        check(password, CONTEXT)
    }

    fn refused_because(password: &str, reason: Reason) {
        let verdict = verdict(password);
        assert!(!verdict.acceptable, "{password} should be refused");
        assert!(verdict.score < MIN_SCORE, "{password}: the bar stays below Strong");
        assert_eq!(verdict.reason, Some(reason), "{password}");
    }

    #[test]
    fn a_common_word_with_a_year_and_symbols_is_refused() {
        // zxcvbn alone rates this 3 (just over 10^8 guesses with its per-part allowance).
        assert_eq!(u8::from(zxcvbn::zxcvbn("Summer2024!!", CONTEXT).score()), 3);
        refused_because("Summer2024!!", Reason::WordAndYear);
        refused_because("January2025$", Reason::WordAndYear);
        refused_because("Liverpool1892!", Reason::WordAndYear);
        refused_because("Chelsea2025!!", Reason::WordAndYear);
    }

    #[test]
    fn a_common_password_with_small_changes_is_refused() {
        // Under 12 characters: the length is named first, and zxcvbn rates it low too.
        refused_because("Password1!", Reason::TooShort);
        refused_because("Password123!", Reason::WordAndNumbers);
        refused_because("Welcome123456", Reason::WordAndNumbers);
        refused_because("P@ssw0rd2024!", Reason::WordAndYear);
        refused_because("qwertyuiop123", Reason::CommonPassword);
        refused_because("Mustang67GT!", Reason::CommonWithChanges);
    }

    #[test]
    fn patterns_are_named() {
        refused_because("abcdefghijklm", Reason::Sequence);
        refused_because("aaaaaaaaaaaa", Reason::Repeats);
        refused_because("hunter2hunter2", Reason::Repeats);
        refused_because("qwertyuiop[]", Reason::Keyboard);
        refused_because("asdfghjkl;lkjhgfdsa", Reason::Keyboard);
        refused_because("Nuvori2024!!", Reason::Personal);
        refused_because("Short1!", Reason::TooShort);
        refused_because("", Reason::TooShort);
    }

    #[test]
    fn the_app_name_and_the_account_count_as_known_words() {
        let words = context_words(Some("Jamie Doe"), Some("jamie.doe@example.com"));
        assert_eq!(words, ["nuvori", "jamie doe", "jamiedoe", "jamie", "doe", "jamie.doe@example.com", "jamie.doe"]);
        let words: Vec<&str> = words.iter().map(String::as_str).collect();
        // Strong without the context, refused with it: the name is the first thing to try.
        for password in ["jamie.doe.2024!", "Jamiedoe2024!!"] {
            assert!(check(password, &[]).acceptable, "{password}");
            let verdict = check(password, &words);
            assert!(!verdict.acceptable, "{password}");
            assert_eq!(verdict.reason, Some(Reason::Personal), "{password}");
        }
        assert_eq!(context_words(None, None), ["nuvori"]);
        assert_eq!(context_words(Some(""), Some("@")), ["nuvori"]);
    }

    #[test]
    fn passphrases_of_four_random_words_pass() {
        for password in ["correct horse battery staple", "Abacus-Zoom7-Unit-Dad", "rainy.tuesday.vibes.lantern", "oyster_velvet_cactus_harbor"] {
            let verdict = verdict(password);
            assert!(verdict.acceptable, "{password}");
            assert_eq!(verdict.reason, None);
            assert!(verdict.score >= MIN_SCORE);
            assert!(is_passphrase(password, CONTEXT), "{password}");
        }
    }

    #[test]
    fn the_passphrase_test_is_exact() {
        assert!(is_passphrase("Correct-Horse-Battery7-Staple", &[]));
        assert!(is_passphrase("one two three four", &[]));
        assert!(is_passphrase("a big red dog ran far", &[]), "pieces under three letters are ignored");
        assert!(!is_passphrase("big red dog ran", &["ran"]), "a context word doesn't count");
        assert!(!is_passphrase("correct horse battery", &[]), "three words");
        assert!(!is_passphrase("love love love you", &[]), "a word twice");
        assert!(!is_passphrase("Love-LOVE-hate-you", &[]), "a word twice in another case");
        assert!(!is_passphrase("aaa bbb ccc ddd", &[]), "one letter repeated isn't a word");
        assert!(!is_passphrase("CorrectHorseBatteryStaple", &[]), "no separators: one word");
        assert!(!is_passphrase("nuvori nuvori dog cat", CONTEXT));
        assert!(!is_passphrase("", &[]));
    }

    #[test]
    fn long_random_passwords_pass() {
        for password in ["x7#Kq9!vLm2@pZ4wR8", "Tq4$wY8!zR2#mN6&", "k3J9pX2vQ8wL5zR1"] {
            let verdict = verdict(password);
            assert!(verdict.acceptable, "{password}");
            assert_eq!(verdict.score, 4, "{password}");
        }
        // Long but random-looking and under 12 characters still fails the length.
        assert_eq!(verdict("x7#Kq9!vLm2").reason, Some(Reason::TooShort));
    }

    #[test]
    fn only_the_first_hundred_characters_are_scored() {
        let hundred = "a".repeat(MAX_SCORED_CHARS);
        assert!(!verdict(&hundred).acceptable, "100 characters are scored");
        let longer = "a".repeat(MAX_SCORED_CHARS + 1);
        assert_eq!(verdict(&longer), Verdict { acceptable: true, score: 4, reason: None }, "longer passes unscored");
        // Characters, not bytes: 100 four-byte characters are still scored.
        let wide = "😀".repeat(MAX_SCORED_CHARS);
        assert!(check(&wide, CONTEXT).score <= 4);
    }

    #[test]
    fn zxcvbn_list_names_are_still_known() {
        // `list` reads zxcvbn's unexported dictionary names; a rename shows up here.
        let names = |password: &str, context: &[&str]| -> Vec<List> {
            zxcvbn::zxcvbn(password, context).sequence().iter().filter_map(dictionary).map(list).collect()
        };
        assert_eq!(names("password", &[]), [List::Passwords]);
        assert_eq!(names("nuvori", &["nuvori"]), [List::Context]);
        assert!(names("Jennifer", &[]).contains(&List::Names));
        assert!(names("battery", &[]).contains(&List::Words));
    }

    #[test]
    fn years_are_four_digits_from_1800_to_2099() {
        assert!(has_year("2024!!"));
        assert!(has_year("#1892"));
        assert!(!has_year("123456"));
        assert!(!has_year("1799"));
        assert!(!has_year("2100"));
        assert!(!has_year("20245"));
    }

    #[test]
    fn scores_use_zxcvbn_thresholds() {
        assert_eq!(score_for(1_004), 0);
        assert_eq!(score_for(1_005), 1);
        assert_eq!(score_for(100_000_004), 2);
        assert_eq!(score_for(100_000_005), 3);
        assert_eq!(score_for(10_000_000_005), 4);
        assert_eq!(score_for(u64::MAX), 4);
    }
}
