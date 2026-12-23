//! PINs: the rules the backend enforces (`pins.rs`), apart from the vault and the windows.
//!
//! - [`normalize`]: what may be saved as a PIN (`docs/pins/pins.json`, the same on Android).
//! - [`PinGate`]: who may see or copy one. Every showing and every copy asks again; an unlocked vault
//!   doesn't count, and neither does a check for a card's security code. The one exception is copying
//!   the PIN that is on screen: showing it leaves a grant for that one PIN, for [`GRANT`] at most, gone
//!   as soon as it is hidden, the window is hidden or the vault locks. A check that was still open then
//!   grants nothing when it ends ([`Ticket`]).
//! - Five wrong master passwords in a row close the gate, and `pins.rs` locks the vault.
//!
//! Standard library only, so these tests also run without the app's other crates:
//! `rustc --edition 2024 --test src-tauri/src/pin_grant.rs`.

use std::{
    sync::{Mutex, MutexGuard},
    time::{Duration, Instant, SystemTime},
};

/// The longest a shown PIN may be copied without a new check. It is on screen for 15 seconds.
pub const GRANT: Duration = Duration::from_secs(20);
/// Wrong master passwords in a row until the vault locks.
pub const WRONG_PASSWORDS: u32 = 5;
/// A copied PIN leaves the clipboard after this many seconds at the latest.
pub const CLIPBOARD_MAX_SECONDS: u32 = 30;
/// The longest name a PIN is saved with here, in characters.
pub const NAME_MAX: usize = 120;
pub const PIN_MIN: usize = 3;
pub const PIN_MAX: usize = 16;

/// Why a typed PIN can't be saved.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Refused {
    Empty,
    Character,
    Short,
    Long,
}

impl Refused {
    /// The reason as `docs/pins/pins.json` names it.
    #[cfg(test)]
    pub fn name(self) -> &'static str {
        match self {
            Refused::Empty => "empty",
            Refused::Character => "character",
            Refused::Short => "short",
            Refused::Long => "long",
        }
    }

    pub fn message(self) -> &'static str {
        match self {
            Refused::Empty => "Enter the PIN.",
            Refused::Character => "Use digits, letters, * and # only.",
            Refused::Short => "Use at least 3 characters.",
            Refused::Long => "Use 16 characters at most.",
        }
    }
}

/// The PIN to save from what was typed: spaces and hyphens go, then 3 to 16 of `0-9 A-Z a-z * #`.
/// Only for a PIN typed here. One that another device or a backup brought stays as it is.
pub fn normalize(typed: &str) -> Result<String, Refused> {
    let kept = |character: &char| !matches!(character, ' ' | '-');
    // Counted and checked before anything is copied, so a refused PIN leaves no copy behind.
    let length = typed.chars().filter(kept).count();
    if length == 0 {
        return Err(Refused::Empty);
    }
    if !typed.chars().filter(kept).all(|character| character.is_ascii_alphanumeric() || matches!(character, '*' | '#')) {
        return Err(Refused::Character);
    }
    if length < PIN_MIN {
        return Err(Refused::Short);
    }
    if length > PIN_MAX {
        return Err(Refused::Long);
    }
    // Room for all of it at once: no smaller buffer is left behind while it grows.
    let mut pin = String::with_capacity(length);
    pin.extend(typed.chars().filter(kept));
    Ok(pin)
}

/// When a copied PIN is cleared: the owner's own delay, and [`CLIPBOARD_MAX_SECONDS`] at the latest,
/// also when the setting is Never (0).
pub fn clipboard_seconds(asked: u32) -> u32 {
    if asked == 0 { CLIPBOARD_MAX_SECONDS } else { asked.min(CLIPBOARD_MAX_SECONDS) }
}

/// A point in time on both clocks: monotonic, and the wall clock.
pub type Moment = (Instant, SystemTime);

pub fn now() -> Moment {
    (Instant::now(), SystemTime::now())
}

/// Time passes by the larger of the two clocks (`card_code_grace.rs`): a wall clock set back can't
/// stretch a grant, and neither can a monotonic clock that stops while the PC sleeps.
pub fn within(from: Moment, now: Moment, limit: Duration) -> bool {
    let monotonic = now.0.saturating_duration_since(from.0);
    let wall = now.1.duration_since(from.1).unwrap_or_default();
    monotonic.max(wall) <= limit
}

/// Taken before a check starts. It is void once anything was hidden or locked since.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Ticket(u64);

/// What a wrong master password did.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Wrong {
    /// This many tries are left before the vault locks.
    Left(u32),
    /// That was the last one: lock the vault.
    Lock,
}

#[derive(Default)]
struct State {
    /// The PIN on screen, and since when.
    granted: Option<(String, Moment)>,
    wrong: u32,
    /// Counts every hide and lock.
    hidden: u64,
}

/// The state of the PIN check, while the vault is unlocked.
pub struct PinGate {
    state: Mutex<State>,
}

impl PinGate {
    pub const fn new() -> Self {
        Self { state: Mutex::new(State { granted: None, wrong: 0, hidden: 0 }) }
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn ticket(&self) -> Ticket {
        Ticket(self.state().hidden)
    }

    /// True while nothing was hidden or locked since `ticket`.
    pub fn is_current(&self, ticket: Ticket) -> bool {
        self.state().hidden == ticket.0
    }

    /// The user was checked and PIN `id` goes on screen now. False, granting nothing, when it was
    /// closed or the vault locked while the check was open. Another PIN's grant ends here.
    pub fn show(&self, ticket: Ticket, id: &str, now: Moment) -> bool {
        let mut state = self.state();
        if state.hidden != ticket.0 {
            return false;
        }
        state.granted = Some((id.to_owned(), now));
        true
    }

    /// True while PIN `id` is on screen: copying that same PIN doesn't ask again.
    pub fn is_shown(&self, id: &str, now: Moment) -> bool {
        self.state().granted.as_ref().is_some_and(|(shown, since)| shown == id && within(*since, now, GRANT))
    }

    /// Hidden, closed, or the window went away: the next show or copy asks again.
    pub fn hide(&self) {
        let mut state = self.state();
        state.granted = None;
        state.hidden = state.hidden.wrapping_add(1);
    }

    /// The vault opened or closed: nothing is granted, and wrong passwords count from the start.
    pub fn vault_changed(&self) {
        self.hide();
        self.state().wrong = 0;
    }

    /// The right master password, or Windows Hello: the wrong ones before it don't count.
    pub fn passed(&self) {
        self.state().wrong = 0;
    }

    pub fn wrong_password(&self) -> Wrong {
        let mut state = self.state();
        state.wrong = state.wrong.saturating_add(1);
        match WRONG_PASSWORDS.checked_sub(state.wrong) {
            None | Some(0) => Wrong::Lock,
            Some(left) => Wrong::Left(left),
        }
    }

    /// Five wrong passwords, and the vault hasn't locked yet: no more tries meanwhile.
    pub fn is_closed(&self) -> bool {
        self.state().wrong >= WRONG_PASSWORDS
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn later((instant, wall): Moment, monotonic: Duration, clock: Duration) -> Moment {
        (instant + monotonic, wall + clock)
    }

    fn seconds(count: u64) -> Duration {
        Duration::from_secs(count)
    }

    /// The `normalize` cases of docs/pins/pins.json; `pins.rs` reads the file itself.
    #[test]
    fn a_typed_pin_is_cleaned_and_checked() {
        for (typed, pin) in [("4821", "4821"), (" 48 21 ", "4821"), ("12-34-56", "123456"), ("0007", "0007"), ("A41*52#", "A41*52#"), ("aB9", "aB9"), ("1234567890123456", "1234567890123456")] {
            assert_eq!(normalize(typed).as_deref(), Ok(pin), "{typed}");
        }
        for (typed, reason) in [("", "empty"), ("  - ", "empty"), ("12", "short"), ("12345678901234567", "long"), ("12.4", "character"), ("१२३४", "character"), ("12é4", "character")] {
            assert_eq!(normalize(typed).unwrap_err().name(), reason, "{typed}");
        }
        assert_eq!(normalize("12\t34"), Err(Refused::Character), "only spaces and hyphens go");
        assert_eq!(normalize("12\u{a0}34"), Err(Refused::Character));
        assert!(normalize("4821").unwrap().capacity() >= 4);
    }

    #[test]
    fn a_copied_pin_is_cleared_within_thirty_seconds() {
        assert_eq!(clipboard_seconds(0), 30, "also when the setting is Never");
        assert_eq!(clipboard_seconds(15), 15);
        assert_eq!(clipboard_seconds(30), 30);
        assert_eq!(clipboard_seconds(90), 30);
        assert_eq!(clipboard_seconds(u32::MAX), 30);
    }

    #[test]
    fn nothing_is_granted_until_a_pin_is_shown() {
        let gate = PinGate::new();
        assert!(!gate.is_shown("a", now()));
        gate.vault_changed();
        assert!(!gate.is_shown("a", now()), "an unlock grants nothing");
        gate.passed();
        assert!(!gate.is_shown("a", now()), "a check alone grants nothing");
    }

    #[test]
    fn a_grant_is_for_one_pin_and_twenty_seconds() {
        let gate = PinGate::new();
        let at = now();
        assert!(gate.show(gate.ticket(), "a", at));
        assert!(gate.is_shown("a", at));
        assert!(gate.is_shown("a", later(at, seconds(20), seconds(20))));
        assert!(!gate.is_shown("a", later(at, seconds(21), seconds(21))));
        assert!(!gate.is_shown("b", at), "another PIN asks for itself");
        assert!(gate.show(gate.ticket(), "b", at));
        assert!(gate.is_shown("b", at) && !gate.is_shown("a", at), "one at a time");
    }

    #[test]
    fn neither_clock_can_stretch_a_grant() {
        let gate = PinGate::new();
        let at = now();
        assert!(gate.show(gate.ticket(), "a", at));
        assert!(!gate.is_shown("a", (at.0 + seconds(60), at.1 - seconds(600))), "the wall clock set back");
        assert!(!gate.is_shown("a", later(at, seconds(1), seconds(3600))), "a PC that slept");
    }

    #[test]
    fn hiding_ends_the_grant_and_any_check_still_open() {
        let gate = PinGate::new();
        let at = now();
        assert!(gate.show(gate.ticket(), "a", at));
        gate.hide();
        assert!(!gate.is_shown("a", at));
        // Windows Hello was open when the vault locked (or the PIN was closed): its answer comes too late.
        let ticket = gate.ticket();
        assert!(gate.is_current(ticket));
        gate.vault_changed();
        gate.vault_changed();
        assert!(!gate.is_current(ticket));
        assert!(!gate.show(ticket, "a", at));
        assert!(!gate.is_shown("a", at));
        assert!(gate.show(gate.ticket(), "a", at), "a new check works");
    }

    #[test]
    fn five_wrong_passwords_in_a_row_lock() {
        let gate = PinGate::new();
        for left in [4, 3, 2, 1] {
            assert_eq!(gate.wrong_password(), Wrong::Left(left));
            assert!(!gate.is_closed());
        }
        gate.hide();
        assert_eq!(gate.wrong_password(), Wrong::Lock, "closing the PIN in between starts nothing over");
        assert!(gate.is_closed());
        assert_eq!(gate.wrong_password(), Wrong::Lock, "and it stays shut");
        gate.vault_changed();
        assert!(!gate.is_closed());
        assert_eq!(gate.wrong_password(), Wrong::Left(4));
        gate.passed();
        assert_eq!(gate.wrong_password(), Wrong::Left(4), "the right one in between starts over");
    }
}
