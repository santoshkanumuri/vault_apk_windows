//! Sync windows v1: agreed Wi-Fi sync times.
//!
//! Phones on the Google Play build of Nuvori for Android can't listen for Wi-Fi sync all the time.
//! Every device of a sync group therefore wakes at the same agreed times, derived from the group's
//! vault id, so nothing new is sent on the wire. A window opens every [`PERIOD_MS`] and stays open
//! for [`LISTEN_MS`]. This PC keeps listening as before; at each window start it also dials its
//! paired devices, and tries again later in the window ([`PASS_OFFSETS_MS`]) for devices not reached.
//!
//! The schedule is not secret and grants nothing: it only says when to look. Shared with Android,
//! vectors in `fixtures/sync-windows-v1.json`. Times are wall-clock UTC epoch milliseconds.

/// How often a window opens.
pub const PERIOD_SECONDS: i64 = 900;
/// How long a window stays open.
pub const LISTEN_SECONDS: i64 = 90;
pub const PERIOD_MS: i64 = PERIOD_SECONDS * 1000;
pub const LISTEN_MS: i64 = LISTEN_SECONDS * 1000;
/// Hashed in front of the vault id, so the window offset differs from the port.
pub const PREFIX: &str = "nuvori-sync-windows-v1:";
/// When this PC dials in a window, after its start: the start itself, then retries for devices
/// not reached yet. The last one is for phones whose inexact alarm woke them late in the window.
/// Every one of them is inside the window (a test checks it).
pub const PASS_OFFSETS_MS: [i64; 4] = [0, 20_000, 45_000, 75_000];
/// The wall clock ran ahead of the monotonic clock, or a short sleep took this much longer than
/// asked: the PC slept or hibernated (or the clock was set forward).
pub const RESUME_JUMP_MS: i64 = 120_000;

/// Java's `String.hashCode` over UTF-16 code units, wrapping at 32 bits. Android derives its sync
/// ports (`SyncPorts`) and its sync windows from it.
pub(crate) fn java_string_hash(text: &str) -> i32 {
    text.encode_utf16().fold(0i32, |hash, c| hash.wrapping_mul(31).wrapping_add(i32::from(c)))
}

/// Seconds after each quarter hour (on the UTC epoch grid) at which this group's windows open,
/// `0..900`.
pub fn offset_seconds(vault_id: &str) -> i64 {
    let mut text = String::with_capacity(PREFIX.len() + vault_id.len());
    text.push_str(PREFIX);
    text.push_str(vault_id);
    i64::from(java_string_hash(&text)).rem_euclid(PERIOD_SECONDS)
}

/// How far `now_ms` is past the latest window start at or before it, `0..PERIOD_MS`.
fn phase_ms(vault_id: &str, now_ms: i64) -> i64 {
    let offset = i128::from(offset_seconds(vault_id)) * 1000;
    // i128: no overflow near the ends of i64; the result is below PERIOD_MS.
    (i128::from(now_ms) - offset).rem_euclid(i128::from(PERIOD_MS)) as i64
}

/// The latest window start at or before `now_ms`.
fn latest_start_ms(vault_id: &str, now_ms: i64) -> i64 {
    now_ms.saturating_sub(phase_ms(vault_id, now_ms))
}

/// The first window start strictly after `now_ms`.
pub fn next_start_ms(vault_id: &str, now_ms: i64) -> i64 {
    latest_start_ms(vault_id, now_ms).saturating_add(PERIOD_MS)
}

/// The start of the window open at `now_ms`, if one is: the latest start `s <= now_ms` with
/// `now_ms < s + LISTEN_MS`.
pub fn open_window_start_ms(vault_id: &str, now_ms: i64) -> Option<i64> {
    (phase_ms(vault_id, now_ms) < LISTEN_MS).then(|| latest_start_ms(vault_id, now_ms))
}

/// The first window start strictly after `now_ms` that phones checking every `every_windows`
/// windows wake for (`sync_schedule.rs`): those whose window index is a multiple of it, as Android
/// works it out (`SyncWindows.nextJoinedStartMs`, before a phone that reached nobody for a while
/// backs off to hourly windows). A value other than 1, 2 or 4 counts as 1. For display only.
pub fn next_phone_window_ms(vault_id: &str, now_ms: i64, every_windows: u64) -> i64 {
    let every = i128::from(if crate::sync_schedule::valid_every(every_windows) { every_windows } else { 1 });
    let offset = i128::from(offset_seconds(vault_id)) * 1000;
    let period = i128::from(PERIOD_MS);
    let index = (i128::from(now_ms) - offset).div_euclid(period) + 1;
    let joined = index + (every - index.rem_euclid(every)) % every;
    i64::try_from(joined * period + offset).unwrap_or(i64::MAX)
}

/// The last sync window this PC dialed in (Sync page): when it opened, and the devices that
/// finished a session with this PC since then, by device id, in the order first seen.
#[derive(Clone, Debug, Default, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LastWindow {
    pub start_ms: i64,
    pub reached: Vec<String>,
}

impl LastWindow {
    /// A pass for the window opening at `start_ms` ended, with `reached` the devices reached in
    /// it so far. The retries of one window add up; a different window starts over.
    pub fn after_pass(previous: Option<&LastWindow>, start_ms: i64, reached: impl IntoIterator<Item = String>) -> LastWindow {
        let mut window = match previous {
            Some(previous) if previous.start_ms == start_ms => previous.clone(),
            _ => LastWindow { start_ms, reached: Vec::new() },
        };
        for device in reached {
            if !window.reached.contains(&device) { window.reached.push(device); }
        }
        window
    }
}

/// The wall clock now, in UTC epoch milliseconds (negative before 1970).
pub fn wall_now_ms() -> i64 {
    match std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH) {
        Ok(after) => i64::try_from(after.as_millis()).unwrap_or(i64::MAX),
        Err(before) => i64::try_from(before.duration().as_millis()).map_or(i64::MIN, |ms| -ms),
    }
}

/// Which window this PC is dialing in, and how many of its passes ([`PASS_OFFSETS_MS`]) have run.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct WindowProgress {
    /// Start of the window the passes below belong to; `None` before the first.
    pub window_start_ms: Option<i64>,
    /// Passes of that window that have run, `0..=PASS_OFFSETS_MS.len()`.
    pub passes_done: usize,
}

impl WindowProgress {
    /// Passes of the window starting at `window_start_ms` that have run.
    fn done_in(&self, window_start_ms: i64) -> usize {
        if self.window_start_ms == Some(window_start_ms) { self.passes_done } else { 0 }
    }

    /// A Wi-Fi pass started at `started_ms` inside the window starting at `window_start_ms`, for
    /// whatever reason (the window, the interval, Nuvori opening, a resume). It counts as that
    /// window's next pass, and as every pass whose time had already come: a pass that started late
    /// does not leave older retries to run right after it.
    pub fn record(&mut self, window_start_ms: i64, started_ms: i64) {
        let done = self.done_in(window_start_ms) + 1;
        let arrived = PASS_OFFSETS_MS.iter()
            .filter(|offset| window_start_ms.saturating_add(**offset) <= started_ms).count();
        *self = WindowProgress {
            window_start_ms: Some(window_start_ms),
            passes_done: done.max(arrived).min(PASS_OFFSETS_MS.len()),
        };
    }
}

/// What the automatic loop does about sync windows at one tick.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct WindowDecision {
    /// Run a Wi-Fi pass now for the window starting here, even when the chosen interval has not
    /// elapsed. `None`: nothing to do for a window now.
    pub pass_for: Option<i64>,
    /// When the next window pass is due (the next retry in this window, or the next window's
    /// start); for display and logs. Never earlier than `now_ms`.
    #[cfg_attr(not(test), allow(dead_code))]
    pub next_at_ms: i64,
}

/// The sync-window part of the automatic Wi-Fi schedule, without sockets or clocks.
///
/// `progress`: the window passes that already ran. `all_reached`: every active paired device
/// finished a session with this PC (either way) since the open window started; the loop needs to
/// know it only when a pass would be due, and it is ignored when no window is open.
pub fn decide(vault_id: &str, now_ms: i64, progress: &WindowProgress, all_reached: bool) -> WindowDecision {
    let next_window = next_start_ms(vault_id, now_ms);
    let Some(start) = open_window_start_ms(vault_id, now_ms) else {
        return WindowDecision { pass_for: None, next_at_ms: next_window };
    };
    let done = progress.done_in(start);
    // A window whose devices were all reached, or whose passes all ran, waits for the next one.
    if all_reached || done >= PASS_OFFSETS_MS.len() {
        return WindowDecision { pass_for: None, next_at_ms: next_window };
    }
    let due_at = start.saturating_add(PASS_OFFSETS_MS[done]);
    if now_ms >= due_at {
        WindowDecision { pass_for: Some(start), next_at_ms: now_ms }
    } else {
        WindowDecision { pass_for: None, next_at_ms: due_at }
    }
}

/// Whether a device last reached at `reached_ms` counts as reached in the window that opened at
/// `window_start_ms`, at `now_ms` (all wall-clock). A time later than now means the clock was set
/// back since: it counts as not reached, so the PC still dials in this window.
pub fn reached_in_window(reached_ms: i64, window_start_ms: i64, now_ms: i64) -> bool {
    window_start_ms <= reached_ms && reached_ms <= now_ms
}

/// True when the PC most likely slept or hibernated between two ticks of the automatic loop.
///
/// `asked_sleep_ms` / `slept_mono_ms`: how long the loop asked to sleep and how long the monotonic
/// clock says it did (a monotonic clock that counts suspended time, as on Windows, shows the gap
/// here). `tick_wall_ms` / `tick_mono_ms`: the wall and monotonic time between the two ticks,
/// passes included (a monotonic clock that stops while suspended shows the gap as the wall clock
/// running ahead). A clock set forward by more than [`RESUME_JUMP_MS`] counts too, which only
/// costs one extra pass; a clock set back never does.
pub fn resumed_from_sleep(asked_sleep_ms: i64, slept_mono_ms: i64, tick_wall_ms: i64, tick_mono_ms: i64) -> bool {
    slept_mono_ms.saturating_sub(asked_sleep_ms) > RESUME_JUMP_MS
        || tick_wall_ms.saturating_sub(tick_mono_ms) > RESUME_JUMP_MS
}

#[cfg(test)]
mod tests {
    use super::*;

    const VECTORS: &str = include_str!("../fixtures/sync-windows-v1.json");

    #[test]
    fn every_shared_vector_matches() {
        let vectors: serde_json::Value = serde_json::from_str(VECTORS).unwrap();
        assert_eq!(vectors["period_seconds"].as_i64(), Some(PERIOD_SECONDS));
        assert_eq!(vectors["listen_seconds"].as_i64(), Some(LISTEN_SECONDS));
        assert_eq!(vectors["prefix"].as_str(), Some(PREFIX));
        let cases = vectors["cases"].as_array().unwrap();
        assert!(!cases.is_empty());
        for case in cases {
            let vault = case["vault_id"].as_str().unwrap();
            let now = case["now_ms"].as_i64().unwrap();
            assert_eq!(offset_seconds(vault), case["offset_seconds"].as_i64().unwrap(), "{vault:?} offset");
            assert_eq!(next_start_ms(vault, now), case["next_start_ms"].as_i64().unwrap(), "{vault:?} at {now}");
            assert_eq!(open_window_start_ms(vault, now), case["open_window_start_ms"].as_i64(), "{vault:?} at {now}");
        }
    }

    #[test]
    fn the_hash_is_java_string_hash_code() {
        assert_eq!(java_string_hash(""), 0);
        assert_eq!(java_string_hash("ABC"), 64578);
        // "hello".hashCode() and a code point outside the BMP (two UTF-16 units) in Java.
        assert_eq!(java_string_hash("hello"), 99162322);
        assert_eq!(java_string_hash("\u{1F600}"), 0xD83D * 31 + 0xDE00);
        // Wraps at 32 bits.
        assert_eq!(java_string_hash("polygenelubricants"), i32::MIN);
    }

    #[test]
    fn a_window_is_open_from_its_start_for_ninety_seconds() {
        let vault = "0b5f3e2a-6c1d-4f7e-9a8b-1c2d3e4f5a6b";
        let start = 1_797_456_347_000; // a start, from the vectors
        assert_eq!(open_window_start_ms(vault, start - 1), None);
        assert_eq!(open_window_start_ms(vault, start), Some(start));
        assert_eq!(open_window_start_ms(vault, start + LISTEN_MS - 1), Some(start));
        assert_eq!(open_window_start_ms(vault, start + LISTEN_MS), None, "the end is not inside");
        // Exactly at a start, the next start is the following one (strictly greater).
        assert_eq!(next_start_ms(vault, start), start + PERIOD_MS);
        assert_eq!(next_start_ms(vault, start - 1), start);
        // Every start is on the group's grid.
        assert_eq!((start / 1000 - offset_seconds(vault)).rem_euclid(PERIOD_SECONDS), 0);
    }

    #[test]
    fn negative_and_extreme_times_stay_on_the_grid() {
        let vault = "ABC";
        let offset = offset_seconds(vault) * 1000;
        // The window that opened before the epoch.
        let start = offset - PERIOD_MS;
        assert!(start < 0);
        assert_eq!(open_window_start_ms(vault, start), Some(start));
        assert_eq!(open_window_start_ms(vault, start + 10_000), Some(start));
        assert_eq!(next_start_ms(vault, start), offset);
        assert_eq!(next_start_ms(vault, -5000), offset);
        assert_eq!(next_start_ms(vault, start - 1), start);
        // No overflow panic at the ends of the range.
        let _ = next_start_ms(vault, i64::MAX);
        let _ = next_start_ms(vault, i64::MIN);
        let _ = open_window_start_ms(vault, i64::MIN);
        let _ = open_window_start_ms(vault, i64::MAX);
        assert!(next_start_ms(vault, i64::MIN) > i64::MIN);
    }

    #[test]
    fn offsets_are_within_one_period() {
        for vault in ["", "a", "ABC", "vault-ÿé✓", "\u{1F600}", "0b5f3e2a-6c1d-4f7e-9a8b-1c2d3e4f5a6b"] {
            assert!((0..PERIOD_SECONDS).contains(&offset_seconds(vault)), "{vault:?}");
        }
    }

    #[test]
    fn the_wall_clock_is_after_2020() {
        assert!(wall_now_ms() > 1_577_836_800_000);
    }

    const VAULT: &str = "0b5f3e2a-6c1d-4f7e-9a8b-1c2d3e4f5a6b";
    const START: i64 = 1_797_456_347_000;

    #[test]
    fn outside_a_window_nothing_runs_until_the_next_start() {
        let progress = WindowProgress::default();
        let decision = decide(VAULT, START - 60_000, &progress, false);
        assert_eq!(decision, WindowDecision { pass_for: None, next_at_ms: START });
        let after = decide(VAULT, START + LISTEN_MS, &progress, false);
        assert_eq!(after, WindowDecision { pass_for: None, next_at_ms: START + PERIOD_MS });
    }

    #[test]
    fn a_window_runs_at_its_start_then_retries_at_twenty_forty_five_and_seventy_five_seconds() {
        let mut progress = WindowProgress::default();
        // At the start: a pass, whatever the chosen interval says.
        let first = decide(VAULT, START, &progress, false);
        assert_eq!(first.pass_for, Some(START));
        progress.record(START, START);
        assert_eq!(progress, WindowProgress { window_start_ms: Some(START), passes_done: 1 });
        // A device was missed: nothing until +20 s, then a retry.
        assert_eq!(decide(VAULT, START + 5_000, &progress, false), WindowDecision { pass_for: None, next_at_ms: START + 20_000 });
        assert_eq!(decide(VAULT, START + 20_000, &progress, false).pass_for, Some(START));
        progress.record(START, START + 20_000);
        assert_eq!(decide(VAULT, START + 30_000, &progress, false).next_at_ms, START + 45_000);
        assert_eq!(decide(VAULT, START + 46_000, &progress, false).pass_for, Some(START));
        progress.record(START, START + 46_000);
        // A phone on an inexact alarm often wakes late in the window: one more try near the end.
        assert_eq!(decide(VAULT, START + 60_000, &progress, false), WindowDecision { pass_for: None, next_at_ms: START + 75_000 });
        assert_eq!(decide(VAULT, START + 75_000, &progress, false).pass_for, Some(START));
        progress.record(START, START + 75_000);
        // Every pass of the window ran: the next one is in the next window.
        assert_eq!(decide(VAULT, START + 80_000, &progress, false), WindowDecision { pass_for: None, next_at_ms: START + PERIOD_MS });
        // The next window starts fresh.
        assert_eq!(decide(VAULT, START + PERIOD_MS, &progress, false).pass_for, Some(START + PERIOD_MS));
    }

    #[test]
    fn every_pass_starts_inside_the_window() {
        assert_eq!(PASS_OFFSETS_MS[0], 0);
        assert!(PASS_OFFSETS_MS.windows(2).all(|pair| pair[0] < pair[1]));
        // The last pass leaves a little of the window for its session to connect.
        assert!(PASS_OFFSETS_MS.iter().all(|offset| *offset + 10_000 <= LISTEN_MS));
    }

    #[test]
    fn no_retry_once_every_device_was_reached() {
        let mut progress = WindowProgress::default();
        progress.record(START, START);
        assert_eq!(decide(VAULT, START + 20_000, &progress, true), WindowDecision { pass_for: None, next_at_ms: START + PERIOD_MS });
        // With no paired device to reach (all reached, trivially), no window pass runs at all.
        assert_eq!(decide(VAULT, START, &WindowProgress::default(), true).pass_for, None);
    }

    #[test]
    fn a_late_pass_does_not_leave_older_retries_to_run_back_to_back() {
        // The loop was busy until +50 s (a long pass): one pass, and it counts for every slot so far.
        let mut progress = WindowProgress::default();
        assert_eq!(decide(VAULT, START + 50_000, &progress, false).pass_for, Some(START));
        progress.record(START, START + 50_000);
        assert_eq!(progress.passes_done, 3);
        assert_eq!(decide(VAULT, START + 52_000, &progress, false).pass_for, None);
        assert_eq!(decide(VAULT, START + 52_000, &progress, false).next_at_ms, START + 75_000);
        // Busy until +80 s: that one pass covers the last retry too.
        let mut progress = WindowProgress::default();
        progress.record(START, START + 80_000);
        assert_eq!(progress.passes_done, PASS_OFFSETS_MS.len());
        assert_eq!(decide(VAULT, START + 82_000, &progress, false).pass_for, None);
        // A pass that started at +25 s covers the start and the first retry, not the second.
        let mut progress = WindowProgress::default();
        progress.record(START, START + 25_000);
        assert_eq!(progress.passes_done, 2);
        assert_eq!(decide(VAULT, START + 30_000, &progress, false).next_at_ms, START + 45_000);
    }

    #[test]
    fn a_pass_for_another_reason_inside_the_window_counts_as_its_start_pass() {
        // The 30 s interval ran a pass 4 s into the window.
        let mut progress = WindowProgress::default();
        progress.record(START, START + 4_000);
        assert_eq!(decide(VAULT, START + 6_000, &progress, false).pass_for, None);
        assert_eq!(decide(VAULT, START + 20_000, &progress, false).pass_for, Some(START));
    }

    #[test]
    fn progress_of_an_older_window_does_not_carry_over_and_a_clock_set_back_is_harmless() {
        let mut progress = WindowProgress::default();
        for at in PASS_OFFSETS_MS { progress.record(START, START + at); }
        assert_eq!(progress.passes_done, PASS_OFFSETS_MS.len());
        // The clock was set back into the previous window: that window's passes run again.
        let previous = START - PERIOD_MS;
        assert_eq!(decide(VAULT, previous + 1_000, &progress, false).pass_for, Some(previous));
        progress.record(previous, previous + 1_000);
        assert_eq!(progress, WindowProgress { window_start_ms: Some(previous), passes_done: 1 });
    }

    #[test]
    fn a_device_counts_as_reached_only_between_the_window_start_and_now() {
        assert!(reached_in_window(START, START, START + 10_000));
        assert!(reached_in_window(START + 10_000, START, START + 10_000));
        assert!(!reached_in_window(START - 1, START, START + 10_000), "reached before the window opened");
        // The clock was set back an hour after the device was reached: the stored time is in the
        // future, and the PC dials in this window anyway.
        assert!(!reached_in_window(START + 3_600_000, START, START + 10_000));
    }

    #[test]
    fn phones_next_window_is_the_next_start_on_their_interval() {
        // START is a window start; its index decides which intervals it belongs to.
        let index = (START - offset_seconds(VAULT) * 1000).div_euclid(PERIOD_MS);
        for every in [1_u64, 2, 4] {
            for now in [START - 1, START, START + 1, START + LISTEN_MS, START + PERIOD_MS * 3 + 5] {
                let next = next_phone_window_ms(VAULT, now, every);
                assert!(next > now, "after now: every {every} at {now}");
                let next_index = (next - offset_seconds(VAULT) * 1000).div_euclid(PERIOD_MS);
                assert_eq!(next, next_start_ms(VAULT, next - 1), "a window start");
                assert_eq!(next_index.rem_euclid(every as i64), 0, "on the interval");
                // No start in between is on the interval.
                assert!(next - now <= PERIOD_MS * every as i64, "within one interval");
                let mut start = next_start_ms(VAULT, now);
                while start < next {
                    let i = (start - offset_seconds(VAULT) * 1000).div_euclid(PERIOD_MS);
                    assert_ne!(i.rem_euclid(every as i64), 0, "skipped a window on the interval");
                    start += PERIOD_MS;
                }
            }
        }
        // Every window: the same as the next start.
        assert_eq!(next_phone_window_ms(VAULT, START - 1, 1), START);
        assert_eq!(next_phone_window_ms(VAULT, START, 1), START + PERIOD_MS);
        // Not a choice: every window.
        assert_eq!(next_phone_window_ms(VAULT, START, 3), START + PERIOD_MS);
        assert_eq!(next_phone_window_ms(VAULT, START, 0), START + PERIOD_MS);
        // An hour: the next window whose index is a multiple of 4.
        let hourly = next_phone_window_ms(VAULT, START, 4);
        assert_eq!(hourly, START + PERIOD_MS * (4 - index.rem_euclid(4)));
        // No overflow panic at the ends of the range.
        let _ = next_phone_window_ms(VAULT, i64::MAX, 4);
        let _ = next_phone_window_ms(VAULT, i64::MIN, 4);
    }

    #[test]
    fn the_last_window_adds_up_its_retries() {
        let first = LastWindow::after_pass(None, START, Vec::new());
        assert_eq!(first, LastWindow { start_ms: START, reached: vec![] });
        let retry = LastWindow::after_pass(Some(&first), START, vec!["pixel".to_owned()]);
        let again = LastWindow::after_pass(Some(&retry), START, vec!["office".to_owned(), "pixel".to_owned()]);
        assert_eq!(again.reached, ["pixel", "office"]);
        // The next window starts over.
        let next = LastWindow::after_pass(Some(&again), START + PERIOD_MS, Vec::new());
        assert_eq!(next, LastWindow { start_ms: START + PERIOD_MS, reached: vec![] });
    }

    #[test]
    fn sleep_is_noticed_from_either_clock() {
        // A normal 2 s tick with a 40 s pass in it.
        assert!(!resumed_from_sleep(2_000, 2_003, 42_010, 42_000));
        // Linux-like: the monotonic clock stopped while suspended, the wall clock did not.
        assert!(resumed_from_sleep(2_000, 2_000, 3_600_000, 2_000));
        // Windows-like: the monotonic clock counts suspended time, so the sleep call took an hour.
        assert!(resumed_from_sleep(2_000, 3_600_000, 3_600_000, 3_600_000));
        // A long pass alone is not a sleep.
        assert!(!resumed_from_sleep(2_000, 2_000, 600_000, 600_000));
        // The clock set back is not a sleep; set forward by more than two minutes counts.
        assert!(!resumed_from_sleep(2_000, 2_000, -3_600_000, 2_000));
        assert!(resumed_from_sleep(2_000, 2_000, 2_000 + RESUME_JUMP_MS + 1, 2_000));
        assert!(!resumed_from_sleep(2_000, 2_000, 2_000 + RESUME_JUMP_MS, 2_000));
    }
}
