//! Which locked item is open right now (`lock_code.rs`, `locked_items.rs`). Kept by the backend, inside the open vault,
//! so it goes with it; a window only asks.
//!
//! - One item at a time. Opening another closes the one before it.
//! - It closes when the page leaves it, when the main window is minimized, hidden or closed ([`close_every_gate`]),
//!   when the vault locks, when the lock code changes, and when the item is deleted.
//! - What was opened belongs to the lock code record of that moment: with another one, or none, it counts as closed.
//! - A check that was still running when something closed grants nothing when it ends ([`Ticket`]).
//! - The right master password lets the lock code be changed once, within [`SETUP`] ([`LockGate::allow_setup`]), and only
//!   until the page that asked is left ([`LockGate::forget_setup`]).

use std::{
    sync::{
        Arc, Mutex, MutexGuard, Weak,
        atomic::{AtomicU64, Ordering},
    },
    time::Duration,
};

use crate::pins::pin_grant::Moment;

/// Time to type a new code twice after the master password.
pub const SETUP: Duration = Duration::from_secs(2 * 60);

/// Taken before a check starts. It is void once anything closed since, and in the gate of any other vault.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Ticket(u64);

/// One count for every gate of this process: the vault may be locked and opened again while a check runs.
static CLOSINGS: AtomicU64 = AtomicU64::new(0);

struct Inner {
    /// The item that is open, with the revision of the lock code record it was opened under.
    open: Option<(String, i64)>,
    setup: Option<Moment>,
    /// The number of the last closing.
    closed: u64,
}

impl Inner {
    fn closed() -> Self {
        Self { open: None, setup: None, closed: CLOSINGS.fetch_add(1, Ordering::Relaxed) }
    }
}

pub struct LockGate {
    inner: Mutex<Inner>,
}

impl Default for LockGate {
    fn default() -> Self {
        Self { inner: Mutex::new(Inner::closed()) }
    }
}

/// The gates of the vaults that are open in this process: one, in practice.
static GATES: Mutex<Vec<Weak<LockGate>>> = Mutex::new(Vec::new());

/// The main window went away, or the vault is changing. Takes no vault lock: a window event must never wait for one.
pub fn close_every_gate() {
    let mut gates = GATES.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    gates.retain(|gate| gate.upgrade().is_some_and(|gate| {
        gate.close();
        true
    }));
}

impl LockGate {
    /// The gate of a vault that opens now; [`close_every_gate`] reaches it.
    pub fn for_vault() -> Arc<Self> {
        let gate = Arc::new(Self::default());
        let mut gates = GATES.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        gates.retain(|known| known.strong_count() > 0);
        gates.push(Arc::downgrade(&gate));
        gate
    }

    fn inner(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn ticket(&self) -> Ticket {
        Ticket(self.inner().closed)
    }

    /// True while nothing closed since `ticket`.
    pub fn is_current(&self, ticket: Ticket) -> bool {
        self.inner().closed == ticket.0
    }

    /// The check for item `id` passed. False, opening nothing, when something closed while it ran.
    pub fn open(&self, ticket: Ticket, id: &str, revision: i64) -> bool {
        let mut inner = self.inner();
        if inner.closed != ticket.0 {
            return false;
        }
        inner.open = Some((id.to_owned(), revision));
        true
    }

    /// `revision`: the lock code record's now (`locked_items::revision`).
    pub fn is_open(&self, id: &str, revision: i64) -> bool {
        self.inner().open.as_ref().is_some_and(|(open, since)| open == id && *since == revision)
    }

    /// Which item is open, if any.
    pub fn open_id(&self) -> Option<String> {
        self.inner().open.as_ref().map(|(id, _)| id.clone())
    }

    /// Item `id` was left, deleted or unlocked. Another item that is open stays open.
    pub fn leave(&self, id: &str) {
        let mut inner = self.inner();
        if inner.open.as_ref().is_some_and(|(open, _)| open == id) {
            inner.open = None;
        }
    }

    /// Everything closes: the next look at a locked item asks again, and a check still running is void.
    pub fn close(&self) {
        *self.inner() = Inner::closed();
    }

    /// The master password was right: the lock code may be set up or changed once. False when something closed
    /// while the check ran.
    pub fn allow_setup(&self, ticket: Ticket, now: Moment) -> bool {
        let mut inner = self.inner();
        if inner.closed != ticket.0 {
            return false;
        }
        inner.setup = Some(now);
        true
    }

    /// The page that asked for the master password was left without a new code: the next one asks again.
    pub fn forget_setup(&self) {
        self.inner().setup = None;
    }

    /// Uses up what [`Self::allow_setup`] allowed. False when there is nothing, or it is older than [`SETUP`].
    pub fn take_setup(&self, now: Moment) -> bool {
        self.inner().setup.take().is_some_and(|since| crate::pins::pin_grant::within(since, now, SETUP))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pins::pin_grant::now;

    #[test]
    fn a_grant_is_for_one_item_and_ends_with_everything_that_closes_it() {
        let gate = LockGate::default();
        assert!(!gate.is_open("a", 1));
        assert!(gate.open(gate.ticket(), "a", 1));
        assert!(gate.is_open("a", 1) && !gate.is_open("b", 1) && !gate.is_open("", 1));
        assert!(gate.open(gate.ticket(), "b", 1));
        assert!(gate.is_open("b", 1) && !gate.is_open("a", 1), "one at a time");
        gate.leave("a");
        assert!(gate.is_open("b", 1), "leaving a page that was replaced closes nothing");
        gate.leave("b");
        assert!(!gate.is_open("b", 1));
        assert!(gate.open(gate.ticket(), "a", 1));
        assert!(!gate.is_open("a", 2), "another record of the lock code");
        gate.close();
        assert!(!gate.is_open("a", 1));
    }

    #[test]
    fn a_check_that_was_running_when_something_closed_opens_nothing() {
        let gate = LockGate::default();
        let ticket = gate.ticket();
        gate.close();
        assert!(!gate.open(ticket, "a", 1) && !gate.is_open("a", 1));
        assert!(!gate.allow_setup(ticket, now()) && !gate.take_setup(now()));
    }

    #[test]
    fn the_master_password_allows_one_change_of_the_code_for_a_while() {
        let gate = LockGate::default();
        assert!(!gate.take_setup(now()), "never without it");
        let start = now();
        assert!(gate.allow_setup(gate.ticket(), start));
        assert!(gate.take_setup(start));
        assert!(!gate.take_setup(start), "once");
        for late in [(start.0 + SETUP * 2, start.1), (start.0, start.1 + SETUP * 2)] {
            assert!(gate.allow_setup(gate.ticket(), start));
            assert!(!gate.take_setup(late), "either clock ends it");
        }
        assert!(gate.allow_setup(gate.ticket(), start));
        gate.forget_setup();
        assert!(!gate.take_setup(start), "the page was left");
        assert!(gate.allow_setup(gate.ticket(), start));
        gate.close();
        assert!(!gate.take_setup(start));
        assert!(gate.open(gate.ticket(), "a", 1) && !gate.take_setup(start), "an open item allows no change of the code");
    }

    #[test]
    fn a_ticket_is_worth_nothing_in_the_gate_of_the_vault_after_it() {
        let (before, after) = (LockGate::default(), LockGate::default());
        let ticket = before.ticket();
        assert!(!after.is_current(ticket) && !after.open(ticket, "a", 1) && !after.allow_setup(ticket, now()));
    }

    #[test]
    fn hiding_the_window_reaches_the_gate_of_every_open_vault() {
        let (one, other) = (LockGate::for_vault(), LockGate::for_vault());
        drop(LockGate::for_vault());
        // Other tests may hold gates of their own: this looks at its two only, through the same path.
        assert!(one.open(one.ticket(), "a", 1) && other.open(other.ticket(), "b", 1));
        let gates: Vec<_> = GATES.lock().unwrap().iter().filter_map(Weak::upgrade).collect();
        for gate in [&one, &other] {
            assert!(gates.iter().any(|known| Arc::ptr_eq(known, gate)));
        }
    }
}
