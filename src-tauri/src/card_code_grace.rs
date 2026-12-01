//! CARD-1: how long one check of the user (Windows Hello or the master password) lets this PC show
//! or copy card security codes without asking again. As Android's card picker, a code needs no new
//! check within a minute of unlocking; after that, each check lets several codes through for one
//! more minute, so showing a code and then copying it doesn't ask twice.
//!
//! The time lives only in the backend (`card_code.rs`), never in a window: a page can't claim a
//! check that didn't happen. Locking forgets it.
//!
//! Standard library only, so these tests also run without the app's other crates:
//! `rustc --edition 2024 --test src-tauri/src/card_code_grace.rs`.

use std::{
    sync::Mutex,
    time::{Duration, Instant, SystemTime},
};

/// Android's card picker allows the security code for a minute after unlocking.
pub const GRACE: Duration = Duration::from_secs(60);

/// A point in time on both clocks: monotonic, and the wall clock.
pub type Moment = (Instant, SystemTime);

pub fn now() -> Moment {
    (Instant::now(), SystemTime::now())
}

/// True when the check at `checked` is at most [`GRACE`] old at `now`. Time passes by the larger of
/// the two clocks, as auto-lock counts idle time: a wall clock set back can't stretch the grace,
/// and neither can a monotonic clock that stops while the PC sleeps.
pub fn fresh(checked: Option<Moment>, now: Moment) -> bool {
    let Some(checked) = checked else { return false };
    let monotonic = now.0.saturating_duration_since(checked.0);
    let wall = now.1.duration_since(checked.1).unwrap_or_default();
    monotonic.max(wall) <= GRACE
}

/// The time of the last check, while the vault is unlocked.
#[derive(Default)]
pub struct Grace {
    checked: Mutex<Option<Moment>>,
}

impl Grace {
    pub const fn new() -> Self {
        Self { checked: Mutex::new(None) }
    }

    /// The user just proved they are here: an unlock, Windows Hello or the master password.
    pub fn note_check(&self, at: Moment) {
        *self.checked.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(at);
    }

    /// The vault locked: the next code needs a new check.
    pub fn forget(&self) {
        *self.checked.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = None;
    }

    pub fn is_fresh(&self, now: Moment) -> bool {
        fresh(*self.checked.lock().unwrap_or_else(|poisoned| poisoned.into_inner()), now)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn later((instant, wall): Moment, monotonic: Duration, clock: Duration) -> Moment {
        (instant + monotonic, wall + clock)
    }

    #[test]
    fn no_check_is_never_fresh() {
        assert!(!fresh(None, now()));
        assert!(!Grace::new().is_fresh(now()));
    }

    #[test]
    fn a_check_lasts_one_minute() {
        let at = now();
        assert!(fresh(Some(at), at));
        assert!(fresh(Some(at), later(at, Duration::from_secs(59), Duration::from_secs(59))));
        assert!(fresh(Some(at), later(at, GRACE, GRACE)), "exactly a minute still counts");
        assert!(!fresh(Some(at), later(at, GRACE + Duration::from_millis(1), GRACE + Duration::from_millis(1))));
        assert!(!fresh(Some(at), later(at, Duration::from_secs(3600), Duration::from_secs(3600))));
    }

    #[test]
    fn a_wall_clock_set_back_does_not_stretch_it() {
        let at = now();
        let back = (at.0 + Duration::from_secs(120), at.1 - Duration::from_secs(600));
        assert!(!fresh(Some(at), back), "the monotonic clock still says two minutes");
    }

    #[test]
    fn sleep_counts_even_if_the_monotonic_clock_stopped() {
        let at = now();
        assert!(!fresh(Some(at), later(at, Duration::from_secs(5), Duration::from_secs(3600))));
    }

    #[test]
    fn a_new_check_starts_a_new_minute_and_locking_forgets_it() {
        let grace = Grace::new();
        let first = now();
        grace.note_check(first);
        let two_minutes = later(first, Duration::from_secs(120), Duration::from_secs(120));
        assert!(!grace.is_fresh(two_minutes));
        grace.note_check(two_minutes);
        assert!(grace.is_fresh(later(two_minutes, Duration::from_secs(30), Duration::from_secs(30))));
        grace.forget();
        assert!(!grace.is_fresh(two_minutes));
    }
}
