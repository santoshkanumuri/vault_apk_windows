//! Android LAN exchange. Network waits never hold the vault mutex.
//!
//! Wire limits come from Android's `LanSyncExchange.kt`: one connection alternates at most
//! 32 receive/send rounds, each batch carries at most 100 operations, and every operation is
//! one encrypted frame of at most 2 MiB. Windows stays inside those limits, adds a byte budget
//! per batch, and reconnects within one sync pass while the phone still has more changes.
use crate::{
    ManagedState,
    identity::verify_signature,
    incoming::{IncomingError, IncomingVerifier},
    incoming_apply::{ApplyError, IncomingApply},
    incoming_store::IncomingStore,
    locked_sync::{self, LockedSync},
    membership::{self, MembershipEvent, VerifiedMembership},
    pairing::{self, PairingError},
    photo_blobs::{self, PhotoBlobs},
    progress::SyncProgress,
    snapshot::SnapshotMember,
    sync::{ChangeRecord, GENESIS_HASH},
    vault::UnlockedVault,
    wire::{EncryptedSyncChannel, MAX_FRAME, SyncFrames, WireError},
};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use hmac::{Hmac, Mac};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;
use sha2::Sha256;
use std::{
    collections::{BTreeMap, BTreeSet},
    io::{self, Read, Write},
    net::{IpAddr, SocketAddr, TcpStream},
    path::Path,
    sync::Mutex,
    time::{Duration, Instant},
};
use zeroize::Zeroizing;

type Result<T> = std::result::Result<T, String>;

/// Android loops `repeat(32)` per connection; more rounds would desynchronize the peers.
const MAX_ROUNDS: usize = 32;
/// Android rejects a batch announcement above 100 (`require(count in 0..100)`).
const MAX_BATCH_OPERATIONS: usize = 100;
/// Keeps one outgoing batch short on slow Wi-Fi. A batch always carries at least one change.
const BATCH_BYTE_BUDGET: usize = 4 * 1024 * 1024;
/// Reconnects within one sync pass while the phone reports more changes.
const MAX_SESSIONS: usize = 16;
/// Android's socket timeout is 30 s, so wait a little longer and let its timeout fire first.
const READ_IDLE: Duration = Duration::from_secs(45);
const WRITE_IDLE: Duration = Duration::from_secs(30);
/// Slowest throughput assumed when sizing a write timeout.
const MIN_BYTES_PER_SECOND: u64 = 32 * 1024;
const CONNECT_TIMEOUT: Duration = Duration::from_secs(5);

pub(crate) const UNREACHABLE: &str =
    "No paired device answered. Keep device sync on, use the same local network, and allow Nuvori through Windows Firewall for your local network.";
pub(crate) const REJECTED: &str = "The device did not prove membership in this vault group.";
pub(crate) const BUSY: &str = "The device is busy syncing with another device. Retrying shortly.";
pub(crate) const TIMED_OUT: &str = "Timed out. The device stopped responding. Saved changes are kept.";
pub(crate) const INTERRUPTED: &str =
    "Connection interrupted. Saved changes are kept and sync resumes next time.";
const REMOVED: &str = "This PC is no longer in the sync group. Pair again.";
pub(crate) const REMOVED_NOTICE: &str = "This PC was removed from the sync group. Your items stay on this PC.";
/// Internal: the device list caught up to a later key epoch; the pass reconnects at once.
const MEMBERSHIP_UPDATED: &str = "The device list changed. Syncing again.";
/// Internal: the listener answered a `leave1` request; no sync happened.
const LEAVE_ANSWERED: &str = "A device asked to leave the sync group.";
const MORE_REMAIN: &str = "More changes remain. Sync will continue on the next pass.";
/// M12, Android `LanSyncService.DEVICE_REFUSED` and `PEER_REFUSED`: the status line and the
/// device's own line after a session this PC refused (a signature, a forked chain, a bad frame).
pub(crate) const DEVICE_REFUSED: &str = "A paired device sent changes Nuvori on this PC can't accept. Update Nuvori on both devices.";
pub(crate) const PEER_REFUSED: &str = "Sent changes this PC can't accept. Update Nuvori on both. If it keeps happening, pair it again.";
/// M12 (`refusal.rs`): the status line and the device's own line after the device refused what this
/// PC sent and said so. Android `LanSyncService.DEVICE_REFUSED_OURS` and `PEER_REFUSED_OURS`.
pub(crate) const REFUSED_BY_DEVICE: &str = "A paired device can't accept changes from this PC. Update Nuvori on both devices.";
pub(crate) const PEER_REFUSED_OURS: &str = "Can't accept changes from this PC. Update Nuvori on both. If it keeps happening, pair it again.";

/// M12, Android `SessionFailure`: how a failed session is shown and retried.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum FailureClass {
    /// The connection dropped, timed out or the device was busy: retried, shown as a Wi-Fi problem.
    Temporary,
    /// Something on this PC needs the person (pair again, storage, a missing helper).
    NeedsYou,
    /// The device sent something this PC refuses. Retrying changes nothing until someone updates
    /// or pairs again, so it is shown on that device and not retried at the fast rate.
    Refused,
}

pub(crate) fn failure_class(error: &str) -> FailureClass {
    const TEMPORARY: [&str; 8] = [UNREACHABLE, BUSY, TIMED_OUT, INTERRUPTED, MORE_REMAIN, MEMBERSHIP_UPDATED, REJECTED, LEAVE_ANSWERED];
    const NEEDS_YOU: [&str; 8] = [REMOVED, REMOVED_NOTICE, TOO_LARGE, "Unlock the vault first", "Vault state unavailable",
        "Device identity unavailable", "Pair this PC with your phone first", locked_sync::QUEUE_FULL];
    if TEMPORARY.contains(&error) { FailureClass::Temporary }
    else if NEEDS_YOU.contains(&error) || error.starts_with("Sync data could not be verified or stored")
        || error.contains("pairing helper") || error.contains("free space") { FailureClass::NeedsYou }
    else { FailureClass::Refused }
}

/// One paired device's last failed session, for its row on the Sync page (M12).
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceFailure {
    pub device_id: String,
    pub kind: FailureClass,
    pub message: String,
}
const TOO_LARGE: &str = "A saved change is too large to sync. Existing items are kept.";
/// Android serves and requests at most 32 photos per exchange (`servePhotos` `require(requests.size <= 32)`).
const MAX_PHOTO_REQUESTS: usize = 32;
/// A photo a peer said it lacks (`-1`) is not asked from that peer again for this long, so the
/// next missing photos get their turn within the 32 per session (M13).
const PHOTO_LACKING_WAIT: Duration = Duration::from_secs(60 * 60);
/// A photo whose bytes from a peer failed the integrity check is not asked from that peer again
/// for this long: its copy is bad. Another device can still send it (M5).
const PHOTO_CORRUPT_WAIT: Duration = Duration::from_secs(24 * 60 * 60);
const PHOTO_SKIPS_SCHEMA: &str = "CREATE TABLE IF NOT EXISTS sync_photo_skips (vault_id TEXT NOT NULL, peer_device_id TEXT NOT NULL, hash TEXT NOT NULL, until_millis INTEGER NOT NULL, PRIMARY KEY (vault_id, peer_device_id, hash))";
/// Internal: a received change does not continue this PC's copy of its author's chain (a fork).
/// [named_refusal] turns it into a message that names the devices.
const FORKED_CHANGE: &str = "Peer sent a conflicting change";
/// Internal: a received change comes after the last change allowed from a device this PC marked as lost.
const LOST_CHANGE: &str = "That device was marked as lost";
/// Internal: a received change failed its signature or record check (M12: refused, and told to the sender).
const UNVERIFIED_CHANGE: &str = "Peer sent a change that failed verification";
/// Internal: a received change from a device that isn't a member (or is past its removal cutoff).
const UNKNOWN_AUTHOR: &str = "Unknown operation author";
/// Internal: a live report that contradicts this PC's own chain.
const CONFLICTING_HEAD: &str = "Peer reported a conflicting change head";
const PROGRESS_BACKWARD: &str = "Peer progress moved backward";

/// M12: the errors that refuse what the peer sent (told to it as `refusal::CHANGE`), unlike a
/// problem on this PC.
fn refuses_change(error: &str) -> bool {
    [FORKED_CHANGE, LOST_CHANGE, UNVERIFIED_CHANGE, UNKNOWN_AUTHOR, CONFLICTING_HEAD, PROGRESS_BACKWARD].contains(&error)
}

/// M12: on `Err`, tells the peer this PC refuses what it sent (`code`), then passes the result on.
/// Only for results about frames already received, never a network or storage step.
fn refuse_on<T, R: Read, W: Write>(result: Result<T>, channel: &mut EncryptedSyncChannel<R, W>, code: &str) -> Result<T> {
    if result.is_err() {
        channel.refuse(code);
    }
    result
}

#[derive(Serialize, Default, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SyncReport {
    pub sent: usize,
    pub received: usize,
    pub waiting_to_apply: usize,
    pub conflicts: usize,
    /// Photo blobs downloaded from / uploaded to the phone in this pass.
    pub photos_received: usize,
    pub photos_sent: usize,
    /// This device's change count when the pass started (follow-up pass detection; not sent to the UI).
    #[serde(skip)]
    pub local_revision_at_start: u64,
    #[serde(skip)]
    pub peer_device_id: String,
    pub peers_checked: usize,
    pub peers_waiting: usize,
    /// This pass also exchanged changes through the cloud drive.
    pub cloud: bool,
    /// This PC knows a REMOVE that made new keys but its package has not arrived: it only reads.
    pub waiting_for_keys: bool,
    /// Authors whose changes this PC holds above a gap in the drive's copy that it cannot fill (C1).
    #[serde(skip)]
    pub drive_gaps: Vec<String>,
    /// Authors whose next change Google Drive holds only in files this PC can't use (M6). A device
    /// that holds the range uploads it again (`drive_refill::reupload`).
    #[serde(skip)]
    pub drive_stuck: Vec<String>,
    /// Photos the peer lacked or sent corrupt in this session. They are not asked from it again
    /// for a while, so a session that only skipped photos still made progress (M13).
    #[serde(skip)]
    pub photos_skipped: usize,
    /// L1: every session made progress but the session cap ended the pass (or, serving, the
    /// connecting device's round limit ended the session) before both sides were caught up. Not a
    /// failure: the pass that follows continues at once.
    #[serde(skip)]
    pub more_remain: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncStatus {
    last_sync: String,
    waiting_to_apply: usize,
    /// Part of `waiting_to_apply`: changes this PC could not read (set aside, retried each pass).
    set_aside: usize,
    /// Waiting for new sync keys after a removal (`epoch_keys::stranded`): changes made here stay
    /// on this PC until they arrive.
    waiting_for_keys: bool,
    conflicts: usize,
    pub phone_address: String,
    pub automatic: bool,
    pub running: bool,
    pub message: String,
    /// idle | connecting | sending | receiving | applying | done | error
    pub phase: &'static str,
    pub progress_done: u64,
    pub progress_total: u64,
    /// Short human text without secrets; empty when the last pass succeeded.
    pub last_error: String,
    /// RFC 3339 start of the last attempt, or empty.
    pub last_attempt: String,
    pub consecutive_failures: u32,
    /// Seconds until the next automatic retry; 0 when none is scheduled.
    pub next_retry_seconds: u64,
    /// How often automatic sync checks devices on this Wi-Fi (one of [`WIFI_CHECKS`]).
    pub wifi_check_seconds: u64,
    /// How often it checks Google Drive (one of [`DRIVE_CHECKS`]); 0 = only on Sync now.
    pub drive_check_seconds: u64,
    /// One pass over Wi-Fi and Google Drive each time Nuvori opens, also with automatic sync off.
    pub sync_on_open: bool,
    /// "Keep syncing while Nuvori is locked" (`locked_sync.rs`), off unless turned on.
    pub keep_syncing_locked: bool,
    /// Changes received while locked whose merge failed at unlock, kept to try again at the next
    /// unlock (`locked_sync::keep`). Filled in by the `sync_status` command.
    pub locked_changes_kept: bool,
    /// M12: paired devices whose last session failed, each with how and why.
    pub device_failures: Vec<DeviceFailure>,
    /// Part of `waiting_to_apply`: changes of a kind this version doesn't know, per device that made
    /// them. They apply after Nuvori is updated on this PC (M4).
    pub needs_update: Vec<NeedsUpdate>,
}

/// Changes from one device that wait for a newer Nuvori on this PC.
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NeedsUpdate {
    pub device_id: String,
    pub name: String,
    pub count: usize,
}

/// Wi-Fi check intervals offered on the Sync page; the same choices as the phone.
pub(crate) const WIFI_CHECKS: [u64; 4] = [30, 60, 300, 900];
/// Google Drive check intervals. 0 = only when this PC unlocks, on Sync now, and after its own
/// changes (they still upload about 2 seconds after each change).
pub(crate) const DRIVE_CHECKS: [u64; 4] = [15, 60, 300, 0];
const DEFAULT_WIFI_CHECK: u64 = 60;
const DEFAULT_DRIVE_CHECK: u64 = 15;

/// How often the automatic loop checks each way. A setting of this PC, not of the vault group.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Schedule {
    pub wifi_seconds: u64,
    pub drive_seconds: u64,
}

fn schedule_table(db: &Connection) -> rusqlite::Result<()> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS local_sync_schedule (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        wifi_seconds INTEGER NOT NULL,
        drive_seconds INTEGER NOT NULL)")
}

/// The saved schedule. A missing or unknown value falls back to its default.
pub(crate) fn schedule(db: &Connection) -> Schedule {
    let stored = schedule_table(db).ok().and_then(|()| db.query_row(
        "SELECT wifi_seconds, drive_seconds FROM local_sync_schedule WHERE id = 1", [],
        |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?))).optional().ok().flatten());
    let pick = |value: Option<i64>, allowed: &[u64], default: u64| value
        .and_then(|value| u64::try_from(value).ok()).filter(|value| allowed.contains(value)).unwrap_or(default);
    Schedule {
        wifi_seconds: pick(stored.map(|value| value.0), &WIFI_CHECKS, DEFAULT_WIFI_CHECK),
        drive_seconds: pick(stored.map(|value| value.1), &DRIVE_CHECKS, DEFAULT_DRIVE_CHECK),
    }
}

fn preferences_table(db: &Connection) -> rusqlite::Result<()> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS local_sync_preferences (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        sync_on_open INTEGER NOT NULL)")
}

/// "Sync when Nuvori opens", a setting of this PC. On unless it was turned off.
pub(crate) fn sync_on_open(db: &Connection) -> bool {
    preferences_table(db).ok().and_then(|()| db.query_row(
        "SELECT sync_on_open FROM local_sync_preferences WHERE id = 1", [], |row| row.get::<_, bool>(0))
        .optional().ok().flatten()).unwrap_or(true)
}

pub(crate) fn set_sync_on_open(db: &Connection, enabled: bool) -> Result<()> {
    preferences_table(db).map_err(storage_error)?;
    db.execute("INSERT INTO local_sync_preferences (id, sync_on_open) VALUES (1, ?1)
        ON CONFLICT(id) DO UPDATE SET sync_on_open = excluded.sync_on_open", params![enabled]).map_err(storage_error)?;
    Ok(())
}

pub(crate) fn set_schedule(db: &Connection, schedule: Schedule) -> Result<()> {
    if !WIFI_CHECKS.contains(&schedule.wifi_seconds) || !DRIVE_CHECKS.contains(&schedule.drive_seconds) {
        return Err("Choose one of the listed check intervals.".into());
    }
    schedule_table(db).map_err(storage_error)?;
    db.execute("INSERT INTO local_sync_schedule (id, wifi_seconds, drive_seconds) VALUES (1, ?1, ?2)
        ON CONFLICT(id) DO UPDATE SET wifi_seconds = excluded.wifi_seconds, drive_seconds = excluded.drive_seconds",
        params![schedule.wifi_seconds as i64, schedule.drive_seconds as i64]).map_err(storage_error)?;
    Ok(())
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Phase {
    #[default]
    Idle,
    Connecting,
    Sending,
    Receiving,
    Applying,
    Done,
    Error,
}

impl Phase {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Idle => "idle",
            Self::Connecting => "connecting",
            Self::Sending => "sending",
            Self::Receiving => "receiving",
            Self::Applying => "applying",
            Self::Done => "done",
            Self::Error => "error",
        }
    }
}

#[derive(Default)]
struct TrackerState {
    generation: u64,
    phase: Phase,
    done: u64,
    total: u64,
    outgoing_remaining: u64,
    incoming_remaining: u64,
    last_error: String,
    last_attempt: String,
    consecutive_failures: u32,
    next_retry_at: Option<Instant>,
    photo_transferred: u64,
    photo_total: u64,
    /// The device of the session running now, once it authenticated (M12).
    session_peer: Option<String>,
    /// M12: devices whose last session failed. Cleared by that device's next good session.
    device_failures: BTreeMap<String, (FailureClass, String)>,
    /// Sync windows: when each device last finished a session with this PC, either way, in
    /// wall-clock UTC milliseconds (`sync_windows::wall_now_ms`).
    reached_at: BTreeMap<String, i64>,
    /// The last sync window this PC dialed in, for the Sync page (`sync_window_status`).
    last_window: Option<crate::sync_windows::LastWindow>,
}

impl TrackerState {
    /// One device's refusal stays the status while other devices sync (M12): a success elsewhere
    /// must not hide it. Temporary failures stay on the device's own row only.
    fn surface_device_failure(&mut self) {
        let worst = self.device_failures.values().filter(|(class, _)| *class != FailureClass::Temporary)
            .max_by_key(|(class, _)| *class == FailureClass::Refused);
        if let Some((class, message)) = worst {
            self.phase = Phase::Error;
            self.last_error = match class {
                FailureClass::Refused if message == REFUSED_BY_DEVICE => REFUSED_BY_DEVICE.to_owned(),
                FailureClass::Refused => DEVICE_REFUSED.to_owned(),
                _ => message.clone(),
            };
        }
    }

    fn recompute(&mut self) {
        self.total = self
            .total
            .max(self.done + self.outgoing_remaining + self.incoming_remaining);
    }
}

/// Live sync progress for `sync_status`. It has its own lock and is never held with the
/// vault mutex across network waits.
#[derive(Default)]
pub struct SyncTracker {
    state: Mutex<TrackerState>,
}

impl SyncTracker {
    fn update(&self, change: impl FnOnce(&mut TrackerState)) {
        if let Ok(mut state) = self.state.lock() {
            change(&mut state);
        }
    }

    pub fn begin(&self) {
        let now = time::OffsetDateTime::now_utc()
            .format(&time::format_description::well_known::Rfc3339)
            .unwrap_or_default();
        self.update(|state| {
            state.generation = state.generation.wrapping_add(1);
            state.phase = Phase::Connecting;
            state.done = 0;
            state.total = 0;
            state.outgoing_remaining = 0;
            state.incoming_remaining = 0;
            state.last_attempt = now;
            state.next_retry_at = None;
            state.photo_transferred = 0;
            state.photo_total = 0;
        });
    }

    pub fn set_phase(&self, phase: Phase) {
        self.update(|state| state.phase = phase);
    }

    fn outgoing_remaining(&self, remaining: u64) {
        self.update(|state| {
            state.outgoing_remaining = remaining;
            state.recompute();
        });
    }

    fn incoming_announced(&self, count: u64) {
        self.update(|state| {
            state.incoming_remaining += count;
            state.recompute();
        });
    }

    fn sent_one(&self) {
        self.update(|state| {
            state.done += 1;
            state.outgoing_remaining = state.outgoing_remaining.saturating_sub(1);
            state.recompute();
        });
    }

    fn received_one(&self) {
        self.update(|state| {
            state.done += 1;
            state.incoming_remaining = state.incoming_remaining.saturating_sub(1);
            state.recompute();
        });
    }

    pub fn succeed(&self) {
        self.update(|state| {
            state.phase = Phase::Done;
            state.incoming_remaining = 0;
            state.outgoing_remaining = 0;
            state.last_error.clear();
            state.consecutive_failures = 0;
            state.next_retry_at = None;
            state.surface_device_failure();
        });
    }

    /// The device of the current session proved who it is.
    fn session_peer(&self, peer: &str) {
        self.update(|state| state.session_peer = Some(peer.to_owned()));
    }

    /// The device the last session reached, once; `None` when it ended before authentication.
    pub(crate) fn take_session_peer(&self) -> Option<String> {
        self.state.lock().ok().and_then(|mut state| state.session_peer.take())
    }

    /// M12: records a failed session with `peer`. A refusal or a problem on this PC becomes the
    /// status at once, without counting toward the fast retry.
    pub(crate) fn device_failed(&self, peer: &str, error: &str) {
        let class = failure_class(error);
        if class != FailureClass::Temporary {
            crate::activity::log(crate::activity::Level::Warning, crate::activity::Category::Sync,
                format!("A sync session with a paired device ended: {error}"));
        }
        self.update(|state| {
            state.device_failures.insert(peer.to_owned(), (class, error.to_owned()));
            state.surface_device_failure();
        });
    }

    pub(crate) fn device_succeeded(&self, peer: &str) {
        self.device_succeeded_at(peer, crate::sync_windows::wall_now_ms());
    }

    fn device_succeeded_at(&self, peer: &str, now_ms: i64) {
        self.update(|state| {
            state.device_failures.remove(peer);
            state.reached_at.insert(peer.to_owned(), now_ms);
        });
    }

    /// Sync windows: true when every device in `peers` finished a session with this PC (either
    /// way) at or after `since_ms` and no later than `now_ms`, wall-clock UTC milliseconds. A time
    /// after `now_ms` (the clock was set back) doesn't count. True for no devices.
    pub(crate) fn reached_all_since(&self, peers: &std::collections::BTreeSet<String>, since_ms: i64, now_ms: i64) -> bool {
        self.state.lock().is_ok_and(|state| peers.iter().all(|peer| state.reached_at.get(peer)
            .is_some_and(|at| crate::sync_windows::reached_in_window(*at, since_ms, now_ms))))
    }

    /// Forgets devices that are no longer active members.
    pub(crate) fn keep_devices(&self, active: &std::collections::BTreeSet<String>) {
        self.update(|state| {
            state.device_failures.retain(|peer, _| active.contains(peer));
            state.reached_at.retain(|peer, _| active.contains(peer));
            if let Some(window) = state.last_window.as_mut() { window.reached.retain(|peer| active.contains(peer)); }
        });
    }

    /// A pass for the sync window that opened at `start_ms` ended: the devices that finished a
    /// session with this PC since then become the last window's, for the Sync page.
    pub(crate) fn window_pass_ended(&self, start_ms: i64) {
        self.window_pass_ended_at(start_ms, crate::sync_windows::wall_now_ms());
    }

    fn window_pass_ended_at(&self, start_ms: i64, now_ms: i64) {
        self.update(|state| {
            let reached: Vec<String> = state.reached_at.iter()
                .filter(|(_, at)| crate::sync_windows::reached_in_window(**at, start_ms, now_ms))
                .map(|(peer, _)| peer.clone()).collect();
            state.last_window = Some(crate::sync_windows::LastWindow::after_pass(state.last_window.as_ref(), start_ms, reached));
        });
    }

    /// The last sync window this PC dialed in, while Nuvori has run.
    pub(crate) fn last_window(&self) -> Option<crate::sync_windows::LastWindow> {
        self.state.lock().ok().and_then(|state| state.last_window.clone())
    }

    pub fn fail(&self, message: &str) {
        self.update(|state| {
            state.phase = Phase::Error;
            state.incoming_remaining = 0;
            state.outgoing_remaining = 0;
            state.last_error = message.to_owned();
            state.consecutive_failures = state.consecutive_failures.saturating_add(1);
        });
    }

    /// Replaces the sentence of a failure that was already counted.
    pub fn set_error(&self, message: &str) {
        self.update(|state| state.last_error = message.to_owned());
    }

    fn defer_busy(&self) {
        self.update(|state| {
            state.phase = Phase::Idle;
            state.last_error = BUSY.to_owned();
            state.consecutive_failures = 0;
        });
    }

    pub fn peer_busy(&self) -> bool {
        self.state.lock().is_ok_and(|state| state.last_error == BUSY)
    }

    fn photo_expected(&self, bytes: u64) {
        self.update(|state| state.photo_total = state.photo_total.saturating_add(bytes));
    }

    fn photo_moved(&self, bytes: u64) {
        self.update(|state| {
            state.photo_transferred = state.photo_transferred.saturating_add(bytes);
            state.photo_total = state.photo_total.max(state.photo_transferred);
        });
    }

    /// `(transferred, total)` photo bytes of the current or last pass.
    pub fn photo_bytes(&self) -> (u64, u64) {
        self.state
            .lock()
            .map_or((0, 0), |state| (state.photo_transferred, state.photo_total))
    }

    pub fn schedule_retry(&self, at: Option<Instant>) {
        self.update(|state| state.next_retry_at = at);
    }

    pub fn consecutive_failures(&self) -> u32 {
        self.state
            .lock()
            .map_or(0, |state| state.consecutive_failures)
    }

    #[cfg(test)]
    pub fn progress(&self) -> (Phase, u64, u64) {
        self.state
            .lock()
            .map_or((Phase::Idle, 0, 0), |state| (state.phase, state.done, state.total))
    }

    pub fn fill(&self, status: &mut SyncStatus) {
        if let Ok(state) = self.state.lock() {
            status.phase = state.phase.as_str();
            status.progress_done = state.done;
            status.progress_total = state.total;
            status.last_error = state.last_error.clone();
            status.last_attempt = state.last_attempt.clone();
            status.consecutive_failures = state.consecutive_failures;
            status.device_failures = state.device_failures.iter().map(|(peer, (class, error))| DeviceFailure {
                device_id: peer.clone(),
                kind: *class,
                message: match class {
                    FailureClass::Refused if error == REFUSED_BY_DEVICE => PEER_REFUSED_OURS.to_owned(),
                    FailureClass::Refused => PEER_REFUSED.to_owned(),
                    _ => error.clone(),
                },
            }).collect();
            status.next_retry_seconds = state.next_retry_at.map_or(0, |at| {
                let left = at.saturating_duration_since(Instant::now());
                left.as_secs() + u64::from(left.subsec_nanos() > 0)
            });
        }
    }
}

/// Exponential backoff with ±20% jitter for automatic retries: 15 s, 30 s, 60 s, ... capped at 5 min.
pub(crate) fn retry_delay(failures: u32, jitter: u16) -> Duration {
    if failures == 0 {
        return Duration::ZERO;
    }
    let base = 15u64.saturating_mul(1u64 << failures.saturating_sub(1).min(5)).min(300);
    // jitter maps 0..=u16::MAX onto 0.8..=1.2 of the base delay.
    let scaled = base * 1000 * (800 + u64::from(jitter) * 400 / u64::from(u16::MAX)) / 1000;
    Duration::from_millis(scaled.min(300_000))
}

pub(crate) fn random_jitter() -> u16 {
    let mut bytes = [0u8; 2];
    let _ = getrandom::fill(&mut bytes);
    u16::from_le_bytes(bytes)
}

pub(crate) fn status(vault: &mut UnlockedVault) -> Result<SyncStatus> {
    let db = vault.connection();
    let id: String = db
        .query_row(
            "SELECT vault_id FROM local_sync_settings WHERE id = 1",
            [],
            |r| r.get(0),
        )
        .map_err(storage_error)?;
    let last_sync = db
        .query_row(
            "SELECT last_sync_utc FROM sync_exchange_state WHERE vault_id = ?1",
            [&id],
            |r| r.get(0),
        )
        .optional()
        .map_err(storage_error)?
        .unwrap_or_default();
    let (phone_address, automatic) = configuration(vault)?;
    let local = vault.local_device_id();
    let db = vault.connection();
    let events = read_membership(db, &id).unwrap_or_default();
    let waiting_for_keys = membership::verify(&events).ok().zip(local)
        .is_some_and(|(verified, local)| crate::epoch_keys::stranded(db, &events, &verified, &local).unwrap_or(false));
    Ok(SyncStatus {
        waiting_for_keys,
        last_sync,
        phone_address,
        automatic,
        running: false,
        message: String::new(),
        waiting_to_apply: waiting(db, &id)?.len(),
        set_aside: set_aside_count(db, &id),
        conflicts: db
            .query_row(
                "SELECT count(*) FROM sync_conflicts WHERE resolved_at_utc = ''",
                [],
                |r| r.get::<_, u32>(0),
            )
            .map_err(storage_error)? as usize,
        phase: Phase::Idle.as_str(),
        progress_done: 0,
        progress_total: 0,
        last_error: String::new(),
        last_attempt: String::new(),
        consecutive_failures: 0,
        next_retry_seconds: 0,
        wifi_check_seconds: schedule(db).wifi_seconds,
        drive_check_seconds: schedule(db).drive_seconds,
        sync_on_open: sync_on_open(db),
        keep_syncing_locked: locked_sync::enabled(db),
        locked_changes_kept: false,
        device_failures: Vec::new(),
        needs_update: needs_update(db, &id).into_iter()
            .map(|(device_id, count)| NeedsUpdate { name: device_name(db, &device_id), device_id, count })
            .collect(),
    })
}

pub(crate) fn configuration(vault: &mut UnlockedVault) -> Result<(String, bool)> {
    vault.connection().query_row("SELECT phone_address, automatic FROM sync_exchange_state WHERE vault_id = (SELECT vault_id FROM local_sync_settings WHERE id = 1)", [], |row| Ok((row.get(0)?, row.get(1)?))).optional().map_err(storage_error).map(|value| value.unwrap_or_else(|| (String::new(), true)))
}

pub(crate) fn configure(vault: &mut UnlockedVault, address: &str, automatic: bool) -> Result<()> {
    if !vault.is_enrolled().map_err(storage_error)? {
        return Err("Pair this PC with your phone first".into());
    }
    let db = vault.connection();
    let id: String = db
        .query_row(
            "SELECT vault_id FROM local_sync_settings WHERE id = 1",
            [],
            |r| r.get(0),
        )
        .map_err(storage_error)?;
    if !address.trim().is_empty() { endpoint(address, &id)?; }
    db.execute("INSERT INTO sync_exchange_state (vault_id, phone_address, automatic) VALUES (?1, ?2, ?3) ON CONFLICT(vault_id) DO UPDATE SET phone_address = excluded.phone_address, automatic = excluded.automatic", params![id, address.trim(), automatic]).map_err(storage_error)?;
    Ok(())
}

/// Sync windows: the active paired devices other than this PC, the ones a window pass tries to reach.
/// `None` when the device list can't be read or verified.
pub(crate) fn active_peers(vault: &mut UnlockedVault, local_device: &str) -> Option<std::collections::BTreeSet<String>> {
    active_peers_in(&vault.stored_membership().ok()?, local_device)
}

/// The signed history the transport copy of a locked vault holds.
pub(crate) fn locked_membership(copy: &LockedSync) -> Option<Vec<MembershipEvent>> {
    read_membership(copy.db(), copy.vault_id()).ok()
}

/// [active_peers] of a signed history `events`.
pub(crate) fn active_peers_in(events: &[MembershipEvent], local_device: &str) -> Option<BTreeSet<String>> {
    let membership = membership::verify(events).ok()?;
    Some(membership.members.values()
        .filter(|member| member.active && member.device_id != local_device)
        .map(|member| member.device_id.clone()).collect())
}

/// Checks every discovered or last-authenticated endpoint, so one offline peer cannot block others.
/// `quiet_miss`: the pass on opening Nuvori, or a sync-window pass. Reaching no paired device is
/// then normal (no device on this Wi-Fi, or a phone that was not awake), so it is not counted as a
/// failure, the status goes back to idle and the error is [UNREACHABLE], whatever devices outside
/// the group answered. A paired device that proved itself and then failed still counts.
pub(crate) fn run(state: &ManagedState, helper: &Path, address: &str,
    tracker: &SyncTracker, discovered: &[SocketAddr], quiet_miss: bool) -> Result<SyncReport> {
    let (id, local, peers, saved, revision) = {
        let mut guard = state.lock().map_err(|_| "Vault state unavailable")?;
        let app = &mut *guard;
        let local = app.store.identity_store().get_or_create().map_err(storage_error)?.device_id;
        // Locked with "Keep syncing while Nuvori is locked" on: the transport copy knows the devices.
        let (db, events, revision) = match (app.unlocked.as_mut(), app.locked.as_mut()) {
            (Some(vault), _) => {
                // Changes that arrived earlier and can apply now show before this pass connects (H5).
                let _ = apply_received(vault);
                let revision = u64::from(vault.local_change_count().map_err(storage_error)?);
                let events = vault.stored_membership().map_err(storage_error)?;
                (vault.connection(), events, revision)
            }
            (None, Some(copy)) => {
                let events = read_membership(copy.db(), copy.vault_id())?;
                (copy.connection(), events, 0)
            }
            (None, None) => return Err("Unlock the vault first".into()),
        };
        let membership = membership::verify(&events).map_err(storage_error)?;
        let peers = active_peers_in(&events, &local).ok_or_else(|| storage_error("membership"))?;
        let mut query = db.prepare("SELECT peer_device_id, address FROM sync_peer_endpoints WHERE vault_id = ?1").map_err(storage_error)?;
        let saved = query.query_map([&membership.vault_id], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))
            .map_err(storage_error)?.collect::<std::result::Result<Vec<_>, _>>().map_err(storage_error)?;
        (membership.vault_id, local, peers, saved, revision)
    };
    tracker.begin();
    let mut targets = Vec::new();
    if !address.trim().is_empty() { targets.push(endpoint(address, &id)?); }
    targets.extend(saved.into_iter().filter(|(peer, _)| peers.contains(peer))
        .filter_map(|(_, address)| endpoint(&address, &id).ok()));
    let discovered = discovered_targets(discovered, &targets, &id);
    targets.extend(discovered);
    let mut seen = std::collections::BTreeSet::new();
    targets.retain(|target| seen.insert(*target));
    let mut checked = std::collections::BTreeSet::new();
    let mut total = SyncReport { local_revision_at_start: revision, ..Default::default() };
    let mut last_error = UNREACHABLE.to_owned();
    tracker.keep_devices(&peers);
    // M12: devices whose session failed in this pass, with the error.
    let mut failed: BTreeMap<String, String> = BTreeMap::new();
    for target in targets.into_iter().take(64) {
        let _ = tracker.take_session_peer();
        match run_to(state, helper, &target.to_string(), tracker) {
            Ok(report) => {
                tracker.device_succeeded(&report.peer_device_id);
                failed.remove(&report.peer_device_id);
                if report.peer_device_id != local { checked.insert(report.peer_device_id.clone()); }
                total.more_remain |= report.more_remain;
                total.sent += report.sent;
                total.received += report.received;
                total.photos_sent += report.photos_sent;
                total.photos_received += report.photos_received;
                total.waiting_to_apply = report.waiting_to_apply;
                total.conflicts = report.conflicts;
            }
            Err(error) => {
                if let Some(peer) = tracker.take_session_peer().filter(|peer| peers.contains(peer) && !checked.contains(peer)) {
                    tracker.device_failed(&peer, &error);
                    failed.insert(peer, error.clone());
                }
                if error != REJECTED && (last_error == UNREACHABLE || error == BUSY) {
                    last_error = error;
                }
            }
        }
        if checked.len() == peers.len() { break; }
    }
    // A refusal, or a problem on this PC, decides the result over an unreachable device: retrying
    // it fast changes nothing (`failure_class`).
    let refused = failed.values().find(|error| failure_class(error) != FailureClass::Temporary).cloned();
    if checked.is_empty() {
        if let Some(error) = refused {
            return Err(match failure_class(&error) {
                FailureClass::Refused if error == REFUSED_BY_DEVICE => error,
                FailureClass::Refused => DEVICE_REFUSED.into(),
                _ => error,
            });
        }
        if last_error == BUSY { tracker.defer_busy(); }
        else if quiet_miss && failed.is_empty() && failure_class(&last_error) == FailureClass::Temporary {
            tracker.set_phase(Phase::Idle);
            return Err(UNREACHABLE.into());
        }
        else { tracker.fail(&last_error); }
        return Err(last_error);
    }
    total.peers_checked = checked.len();
    total.peers_waiting = peers.len().saturating_sub(checked.len());
    // M12: one device's success no longer hides another's failure; `succeed` keeps a refusal shown.
    tracker.succeed();
    Ok(total)
}

pub(crate) fn reply_busy(stream: TcpStream) {
    let _ = stream.set_write_timeout(Some(Duration::from_secs(1)));
    let _ = SyncFrames::new(io::empty(), stream).send(BUSY_REPLY, 4096);
}

/// Android `MembershipWire.BUSY`: the word a phone sends, and expects, when the sync lock is held.
const BUSY_REPLY: &[u8] = b"busy1";

/// True for a busy reply from a phone (`busy1`) or from Windows up to 2.1.6 (`busy`).
fn is_busy_reply(frame: &[u8]) -> bool {
    frame == BUSY_REPLY || frame == b"busy"
}

/// The address to save for a device that connected to this PC from `ip`: its saved address when
/// that is the same IP (keeping the port this PC reached it on), or `ip` at this group's port.
fn served_peer_endpoint(db: &Connection, vault_id: &str, peer: &str, ip: IpAddr) -> SocketAddr {
    db.query_row("SELECT address FROM sync_peer_endpoints WHERE vault_id = ?1 AND peer_device_id = ?2",
        params![vault_id, peer], |row| row.get::<_, String>(0))
        .ok()
        .and_then(|saved| saved.parse::<SocketAddr>().ok())
        .filter(|saved| saved.ip() == ip)
        .unwrap_or_else(|| SocketAddr::new(ip, sync_port(vault_id)))
}

/// Only called after signed enrollment or an authenticated exchange has committed.
pub(crate) fn remember_peer_endpoint(vault: &mut UnlockedVault, vault_id: &str, peer: &str,
    address: SocketAddr) -> rusqlite::Result<()> {
    remember_endpoint_in(vault.connection(), vault_id, peer, address)
}

fn remember_endpoint_in(db: &Connection, vault_id: &str, peer: &str, address: SocketAddr) -> rusqlite::Result<()> {
    if crate::discovery::private_address(address.ip()) {
        db.execute("INSERT INTO sync_peer_endpoints (vault_id, peer_device_id, address) VALUES (?1, ?2, ?3) ON CONFLICT(vault_id, peer_device_id) DO UPDATE SET address = excluded.address",
            params![vault_id, peer, address.to_string()])?;
    }
    Ok(())
}

#[cfg(test)]
pub(crate) fn serve(state: &ManagedState, helper: &Path, stream: TcpStream,
    tracker: &SyncTracker) -> Result<SyncReport> {
    serve_proved(state, helper, stream, tracker, None).0
}

/// [serve], and whether the connecting device proved membership (or only asked to leave), for
/// [crate::preauth::PreAuthLimiter]. M7: `gate` (the sync lock) is taken only after the device
/// proved membership, so a device outside the group never holds it; a lock that stays taken
/// gets a busy reply after the proof, as Android 2.3.5 answers.
pub(crate) fn serve_proved(state: &ManagedState, helper: &Path, stream: TcpStream,
    tracker: &SyncTracker, gate: Option<&Mutex<()>>) -> (Result<SyncReport>, bool) {
    let before = tracker.state.lock().map_or(0, |state| state.generation);
    let result = exchange_gated(state, helper, tracker, true, |_| Ok(stream), gate);
    match result {
        Ok((report, true)) => { tracker.device_succeeded(&report.peer_device_id); tracker.succeed(); (Ok(report), true) }
        // L1: the connecting device's round limit ended the session after progress. It connects
        // again at once, so this counts as progress, not as a failure.
        Ok((report, false)) => {
            tracker.device_succeeded(&report.peer_device_id);
            tracker.succeed();
            (Ok(SyncReport { more_remain: true, ..report }), true)
        }
        Err(error) => {
            // A nearby device outside this group must not replace the paired-device status.
            let authenticated = tracker.state.lock().is_ok_and(|state| state.generation != before);
            // M12: a refusal is shown on that device and is not a Wi-Fi failure.
            let peer = tracker.take_session_peer();
            if let Some(peer) = peer.as_deref().filter(|_| authenticated) { tracker.device_failed(peer, &error); }
            if authenticated && failure_class(&error) == FailureClass::Temporary { tracker.fail(&error); }
            // A server answers busy only after the proof (M7).
            let proved = authenticated || error == LEAVE_ANSWERED || error == BUSY;
            (Err(error), proved)
        }
    }
}

/// One user-visible sync pass. Reconnects while the phone still has more changes.
fn run_to(
    state: &ManagedState,
    helper: &Path,
    address: &str,
    tracker: &SyncTracker,
) -> Result<SyncReport> {
    let revision = state
        .lock()
        .ok()
        .and_then(|app| app.unlocked.as_ref().map(UnlockedVault::local_change_count))
        .and_then(std::result::Result::ok)
        .map_or(0, u64::from);
    let mut caught_up = false;
    let result = run_sessions(|| loop {
        tracker.set_phase(Phase::Connecting);
        let session = exchange(state, helper, tracker, |vault_id| connect_sync(address, vault_id));
        // After catching up to a later key epoch, reconnect once with that epoch's secret.
        if matches!(&session, Err(error) if error == MEMBERSHIP_UPDATED) && !caught_up {
            caught_up = true;
            continue;
        }
        break session;
    });
    result.map(|report| SyncReport { local_revision_at_start: revision, ..report })
}

/// Repeats bounded sessions until one completes, a session makes no progress, or the cap is hit.
/// Each session commits what it received, so a later pass resumes from the saved frontier.
/// L1: reaching the cap while every session made progress is progress (`more_remain`), not a
/// failure; only a session that moved nothing and still was not caught up fails the pass.
fn run_sessions(mut session: impl FnMut() -> Result<(SyncReport, bool)>) -> Result<SyncReport> {
    let mut total = SyncReport::default();
    for _ in 0..MAX_SESSIONS {
        let (report, complete) = session()?;
        total.sent += report.sent;
        total.received += report.received;
        total.waiting_to_apply = report.waiting_to_apply;
        total.conflicts = report.conflicts;
        total.photos_received += report.photos_received;
        total.photos_sent += report.photos_sent;
        total.photos_skipped += report.photos_skipped;
        total.peer_device_id = report.peer_device_id;
        if complete {
            return Ok(total);
        }
        if report.sent == 0 && report.received == 0 && report.photos_received == 0 && report.photos_skipped == 0 {
            return Err(MORE_REMAIN.into());
        }
    }
    total.more_remain = true;
    Ok(total)
}

/// Sets per-write timeouts proportional to the buffer size. Reads use an idle timeout set on
/// the socket, so a long transfer never hits a fixed session deadline while data flows.
pub(crate) struct PacedWriter {
    stream: TcpStream,
}

impl Write for PacedWriter {
    fn write(&mut self, buffer: &[u8]) -> io::Result<usize> {
        self.stream
            .set_write_timeout(Some(write_timeout(buffer.len())))?;
        self.stream.write(buffer)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.stream.flush()
    }
}

pub(crate) fn write_timeout(bytes: usize) -> Duration {
    WRITE_IDLE + Duration::from_millis((bytes as u64).saturating_mul(1000) / MIN_BYTES_PER_SECOND)
}

fn exchange(state: &ManagedState, helper: &Path, tracker: &SyncTracker,
    connect: impl FnOnce(&str) -> Result<TcpStream>) -> Result<(SyncReport, bool)> {
    exchange_role(state, helper, tracker, false, connect)
}

fn exchange_role(
    state: &ManagedState,
    helper: &Path,
    tracker: &SyncTracker,
    server: bool,
    connect: impl FnOnce(&str) -> Result<TcpStream>,
) -> Result<(SyncReport, bool)> {
    exchange_gated(state, helper, tracker, server, connect, None)
}

/// How long a device that proved membership waits for the sync lock before a busy reply (M7).
const GATE_WAIT: Duration = Duration::from_secs(2);

/// A device this PC dials has this long in total, from the connection, to send its challenge and
/// accept this PC's proof (its "ok"), however slowly it sends: a device on the Wi-Fi that isn't in
/// the group can't hold a pass (and the sync lock) for long. Above Android's 8 s wait for its own
/// sync lock before it answers.
const DIAL_PROOF_DEADLINE: Duration = Duration::from_secs(12);
/// Then the handshake, in which the device proves it holds the group's secret, has this long.
const DIAL_HANDSHAKE_DEADLINE: Duration = Duration::from_secs(30);
/// At most this many discovered addresses that aren't already a target are dialled in one pass.
const MAX_DISCOVERED_PER_PASS: usize = 8;

/// The discovered addresses one pass dials: those not already in `known`, the ones on this
/// group's ports first (most likely a paired device at a new address), at most
/// [MAX_DISCOVERED_PER_PASS].
fn discovered_targets(discovered: &[SocketAddr], known: &[SocketAddr], vault_id: &str) -> Vec<SocketAddr> {
    let ports = [sync_port(vault_id), fallback_sync_port(vault_id), legacy_sync_port(vault_id)];
    let mut fresh: Vec<SocketAddr> = Vec::new();
    for address in discovered {
        if !known.contains(address) && !fresh.contains(address) { fresh.push(*address); }
    }
    // Stable: the advertised order is kept within each group.
    fresh.sort_by_key(|address| !ports.contains(&address.port()));
    fresh.truncate(MAX_DISCOVERED_PER_PASS);
    fresh
}

/// The sync lock, waiting up to [GATE_WAIT] for a pass that is finishing.
fn wait_for_gate(gate: &Mutex<()>) -> Option<std::sync::MutexGuard<'_, ()>> {
    let deadline = Instant::now() + GATE_WAIT;
    loop {
        if let Ok(guard) = gate.try_lock() { return Some(guard); }
        if Instant::now() >= deadline { return None; }
        std::thread::sleep(Duration::from_millis(50));
    }
}

fn exchange_gated(
    state: &ManagedState,
    helper: &Path,
    tracker: &SyncTracker,
    server: bool,
    connect: impl FnOnce(&str) -> Result<TcpStream>,
    gate: Option<&Mutex<()>>,
) -> Result<(SyncReport, bool)> {
    if !helper.is_file() {
        return Err("The pairing helper is missing. Rebuild or reinstall Nuvori.".into());
    }
    let store = Store::of(state);
    let (vault_id, events, secret, content_key, signer, blobs, freeze, key_sets, random) = if store.locked() {
        locked_session_keys(state)?
    } else {
        let mut app = state.lock().map_err(|_| "Vault state unavailable")?;
        let signer = app.store.identity_store();
        let vault = app.unlocked.as_mut().ok_or("Unlock the vault first")?;
        // Photos added before pairing or migrated into the group get their signed change now.
        let _ = vault.publish_unsynced_photos();
        // An appearance choice waiting for the write gate is written now if the gate is open.
        crate::appearance::flush_installed(vault, &signer);
        crate::site_icon_sync::flush_installed(vault, &signer);
        crate::sign_in_sync::flush_installed(vault, &signer);
        crate::item_usage_sync::flush_installed(vault, &signer);
        crate::password_history_sync::flush_installed(vault, &signer);
        // This PC's Google account for Drive sync, when it changed (`drive_account.rs`).
        crate::drive_account::publish_quietly(vault);
        let blobs = vault.photo_blobs();
        let db = vault.connection();
        let (id, transport, content): (String, Vec<u8>, Vec<u8>) = db
            .query_row(
                "SELECT vault_id, transport_secret, content_key FROM sync_group_state",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .map_err(|_| "Pair this PC with your phone first")?;
        // "Mark as lost" on this PC (`merge_join.rs`): the old group's membership stays as it was.
        let freeze = crate::merge_join::lost_freeze(db, &id).map_err(storage_error)?;
        // Sealed key packages this PC holds, relayed to peers (`epoch_keys.rs`).
        let key_sets = crate::epoch_keys::package_sets(db, &id).map_err(storage_error)?;
        // Random secrets of rotated epochs, from the vault (never from memory: C1).
        let random = crate::epoch_keys::random_secrets_in(db, &id).map_err(storage_error)?;
        (
            id.clone(),
            read_membership(db, &id)?,
            Zeroizing::new(transport),
            Zeroizing::new(content),
            signer,
            blobs,
            freeze,
            key_sets,
            random,
        )
    };
    // A locked PC has no content key: it opens no change (`locked_sync.rs`).
    if secret.len() != 32 || (content_key.len() != 32 && !store.locked()) {
        return Err("Invalid sync keys".into());
    }
    let local = signer
        .get_or_create()
        .map_err(|_| "Device identity unavailable")?;
    let membership = membership::verify(&events).map_err(|_| "Invalid signed membership")?;
    require_member(&membership, &local.device_id, &local.public_key).map_err(|_| REMOVED)?;
    let stream = connect(&vault_id)?;
    let peer_address = stream.peer_addr().ok();
    stream.set_read_timeout(Some(if server { Duration::from_secs(5) } else { READ_IDLE })).map_err(network_error)?;
    let _ = stream.set_nodelay(true);
    let timeout_handle = stream.try_clone().map_err(network_error)?;
    // Security review L-20: a device that has not proved membership gets 20 s in total, however
    // slowly it sends. Dropped once the proof is accepted, or on any early return. A device this PC
    // dials gets [DIAL_PROOF_DEADLINE] to answer with "ok".
    let limit = if server { crate::preauth::PRE_AUTH_DEADLINE } else { DIAL_PROOF_DEADLINE };
    let deadline = crate::preauth::close_after(stream.try_clone().map_err(network_error)?, limit);
    let connected_at = Instant::now();
    // The dialled device's time ran out (the socket was closed under the read): it counts as not
    // answering, not as busy or as a refusal.
    let dial_expired = || !server && connected_at.elapsed() >= DIAL_PROOF_DEADLINE;
    let reader = stream.try_clone().map_err(network_error)?;
    let mut frames = SyncFrames::new(reader, PacedWriter { stream });
    let mut epoch_secret = crate::membership_exit::transport_epoch_secret(&secret, &vault_id, membership.key_epoch, &random)
        .ok_or("Invalid sync keys")?;
    // Held for the rest of the session once the device proved membership (M7).
    let mut _held = None;
    let challenge;
    if server {
        challenge = { let mut bytes = vec![0; 32]; getrandom::fill(&mut bytes).map_err(storage_error)?; bytes };
        frames.send(&challenge, 4096).map_err(network_error)?;
        let supplied = frames.receive(4096).map_err(network_error)?;
        if supplied.starts_with(b"leave1.") {
            // A device that left asks to be removed. Only the managing device can sign that; this
            // PC confirms a removal it already knows, or says that it is not the manager.
            use crate::membership_exit::{LeaveAnswer, answer_leave};
            let now = crate::activity::now_millis() as i64;
            let reply: &[u8] = match answer_leave(&supplied, &challenge, &secret, &random, &events, &local.device_id, now) {
                LeaveAnswer::Left => b"left1",
                LeaveAnswer::NotManager => b"notmanager1",
                LeaveAnswer::Reject => return Err(REJECTED.into()),
            };
            frames.send(reply, 4096).map_err(network_error)?;
            return Err(LEAVE_ANSWERED.into());
        }
        let supplied = URL_SAFE_NO_PAD.decode(&supplied).map_err(|_| REJECTED)?;
        let matches = |key: &[u8]| -> bool {
            let Ok(mut mac) = <Hmac<Sha256> as Mac>::new_from_slice(key) else { return false; };
            mac.update(b"nuvori-lan-probe-v1"); mac.update(&challenge);
            mac.verify_slice(&supplied).is_ok()
        };
        let accepted = (membership.key_epoch..=membership.key_epoch + 4).find_map(|epoch| {
            let key = crate::membership_exit::transport_epoch_secret(&secret, &vault_id, epoch, &random)?;
            matches(&key).then_some(key)
        });
        if let Some(key) = accepted { epoch_secret = key; }
        else {
            // A device on an earlier epoch was removed or missed a removal: show it the signed
            // history up to the event that ended its epoch. Nothing else is sent before authentication.
            // Rule shared with Android (`TransportEpochs.retained`): the last 4 previous epochs, with
            // no time limit. A time limit would strand an active device that was away during a
            // removal (it catches up only through this answer), while the notice holds nothing
            // the Google Drive `m.` file does not already show without a limit.
            let prior = (membership.key_epoch.saturating_sub(4).max(1)..membership.key_epoch).rev().find(|epoch| {
                crate::membership_exit::transport_epoch_secret(&secret, &vault_id, *epoch, &random).is_some_and(|key| matches(&key))
            });
            // A survivor that knows a rotated epoch but not its package proves the secret derived for
            // it (as Android `LockedSyncStore.strandedEpochFor`): it gets the history up to that
            // REMOVE, which it already holds, and the sealed packages.
            let stranded = if prior.is_some() { None } else {
                random.keys().copied().find(|epoch| {
                    let below: BTreeMap<u64, Zeroizing<[u8; 32]>> = random.range(..*epoch).map(|(epoch, secret)| (*epoch, secret.clone())).collect();
                    crate::epoch_keys::transport_secret(&secret, &vault_id, *epoch, &below).is_some_and(|key| matches(&key))
                })
            };
            let notice = prior.map(|epoch| (epoch, epoch)).or(stranded.map(|epoch| (epoch - 1, 1)));
            if let Some((shown, after)) = notice.filter(|_| crate::membership_exit::removal_notice_allowed(Instant::now())) {
                let history = crate::membership_exit::history_for_epoch(&events, shown);
                frames.send(b"removed1", 4096).map_err(network_error)?;
                frames.send(&serde_json::to_vec(history).map_err(storage_error)?, 1_000_000).map_err(network_error)?;
                // Then the sealed packages of later epochs: a survivor that missed a rotation opens its own.
                let later: Vec<_> = key_sets.iter().filter(|set| set.epoch > after).cloned().collect();
                if !later.is_empty() {
                    let _ = frames.send(&crate::epoch_keys::encode_frame(None, &later), 1_000_000);
                }
            }
            return Err(REJECTED.into());
        }
        if let Some(gate) = gate {
            let Some(guard) = wait_for_gate(gate) else {
                frames.send(BUSY_REPLY, 4096).map_err(network_error)?;
                return Err(BUSY.into());
            };
            _held = Some(guard);
        }
        frames.send(b"ok", 4096).map_err(network_error)?;
    } else {
        let expired_or = |error: WireError, closed: &str| if dial_expired() { UNREACHABLE.to_owned() } else { closed_as(error, closed) };
        challenge = frames.receive(4096).map_err(|error| expired_or(error, BUSY))?;
        if is_busy_reply(&challenge) { return Err(BUSY.into()); }
        if challenge.len() != 32 { return Err("Invalid peer challenge".into()); }
        let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(&epoch_secret).map_err(storage_error)?;
        mac.update(b"nuvori-lan-probe-v1"); mac.update(&challenge);
        frames.send(URL_SAFE_NO_PAD.encode(mac.finalize().into_bytes()).as_bytes(), 4096)
            .map_err(|error| if dial_expired() { UNREACHABLE.to_owned() } else { network_error(error) })?;
        let reply = frames.receive(4096).map_err(|error| expired_or(error, REJECTED))?;
        if reply == b"removed1" { return Err(accept_removal(state, &mut frames, &events, &local.device_id, freeze.as_ref())); }
        // A phone from 2.3.5 checks the proof before it waits for its sync lock, and answers busy
        // when the lock stays taken. That is a busy peer, not a rejection.
        if is_busy_reply(&reply) { return Err(BUSY.into()); }
        if reply != b"ok" { return Err(REJECTED.into()); }
    }
    drop(deadline);
    // The device this PC dialled said "ok" without proving anything yet: it proves the group's
    // secret in the handshake, which gets [DIAL_HANDSHAKE_DEADLINE] in total.
    let handshake_deadline = if server { None } else {
        Some(crate::preauth::close_after(timeout_handle.try_clone().map_err(network_error)?, DIAL_HANDSHAKE_DEADLINE))
    };

    timeout_handle.set_read_timeout(Some(READ_IDLE)).map_err(network_error)?;
    let encoded_secret = Zeroizing::new(URL_SAFE_NO_PAD.encode(&epoch_secret));
    let session = pairing::handshake(
        &mut frames,
        helper,
        &local,
        &encoded_secret,
        &URL_SAFE_NO_PAD.encode(&challenge),
        &vault_id,
        server,
        None,
    )
    .map_err(handshake_error)?;
    drop(handshake_deadline);
    let mut channel =
        EncryptedSyncChannel::new(frames, &session.key, server).map_err(network_error)?;
    channel
        .send(&serde_json::to_vec(&events).map_err(storage_error)?)
        .map_err(network_error)?;
    let remote = channel.receive().map_err(|error| closed_as(error, REJECTED))?;
    if remote.len() > 1_000_000 {
        return Err("Membership history too large".into());
    }
    let remote: Vec<MembershipEvent> =
        serde_json::from_slice(&remote).map_err(|_| "Invalid membership history")?;
    let remote = crate::merge_join::cap(freeze.as_ref(), remote);
    let accepted = merge_membership(&events, &remote)?;
    require_member(&accepted, &local.device_id, &local.public_key).map_err(|_| REMOVED)?;
    require_member(&accepted, &session.peer.device_id, &session.peer.public_key)?;
    store.db(&vault_id, &membership.head, |db| {
        persist_membership(db, &vault_id, &events, &remote, &accepted)
    })?;
    let local_proof = identity_proof(
        &session.key,
        &vault_id,
        &local.device_id,
        &session.peer.device_id,
    )?;
    channel
        .send(&signer.sign(&local_proof).map_err(storage_error)?)
        .map_err(network_error)?;
    let signature = channel.receive().map_err(|error| closed_as(error, REJECTED))?;
    let signature: [u8; 64] = signature
        .try_into()
        .map_err(|_| "Invalid device signature")?;
    if !verify_signature(
        &session.peer.public_key,
        &identity_proof(
            &session.key,
            &vault_id,
            &session.peer.device_id,
            &local.device_id,
        )?,
        &signature,
    ) {
        return Err("Peer identity proof failed".into());
    }
    // M12: both devices proved who they are; a refusal from now on is told to a peer that reads it.
    channel.set_refusals(session.peer_features.iter().any(|feature| feature == crate::refusal::FEATURE));
    // M11: photo receipts when the peer announced them too.
    let receipts = session.peer_features.iter().any(|feature| feature == crate::refusal::PHOTO_RECEIPTS_FEATURE);
    // Key statements and sealed key packages, when the peer announced epoch-keys-v1 (this build
    // always does, so both sides send one frame and receive one), as Android `LanSyncExchange`.
    if session.peer_features.iter().any(|feature| feature == crate::epoch_keys::FEATURE) {
        let statement = signer.key_statement(&vault_id).ok();
        channel.send(&crate::epoch_keys::encode_frame(statement.as_ref(), &key_sets)).map_err(network_error)?;
        let frame = channel.receive().map_err(|error| closed_as(error, REJECTED))?;
        if let Some((statement, sets)) = crate::epoch_keys::parse_frame(&frame) {
            let private = signer.x25519_private().map_err(storage_error)?;
            let _ = store.db(&vault_id, &accepted.head, |db| {
                if let Some(statement) = statement.filter(|statement| statement.device_id == session.peer.device_id) {
                    crate::epoch_keys::accept_statement(db, &accepted, &statement).map_err(storage_error)?;
                }
                let events = read_membership(db, &vault_id)?;
                if store.locked() {
                    accept_packages_locked(db, &events, &accepted, &local.device_id, &private, &sets).map_err(storage_error)?;
                } else {
                    crate::epoch_keys::accept_packages(db, &events, &accepted, &local.device_id, &private, &sets).map_err(storage_error)?;
                }
                Ok(())
            });
        }
    }
    if server { tracker.begin(); }
    tracker.session_peer(&session.peer.device_id);
    let relay_removed = session.peer_features.iter().any(|feature| feature == crate::protocol::REMOVAL_CUTOFF_FEATURE);
    // Appearance changes are relayed to every peer, also one without `appearance-v1`: a chain is
    // verified link by link, so leaving one change out (or stopping before it) blocks the author's
    // chain on that peer just as a rejection would. The write gate (`appearance::gate_open`) is
    // what keeps appearance changes away from older builds. Same rule as Android.
    // The peer is now an authenticated active member: remember what it announced (the appearance
    // write gate reads it), and write a waiting appearance change if that opened the gate, so it
    // goes out in this session. A storage failure here must not stop the exchange.
    let _ = store.db(&vault_id, &accepted.head, |db| {
        crate::appearance::record_peer_features(db, &vault_id, &session.peer.device_id, &session.peer_features)
            .map_err(storage_error)
    });
    // Waiting changes of this PC are written only while it is unlocked.
    let _ = (!store.locked()).then(|| with_vault(state, &vault_id, &accepted.head, |vault| {
        crate::appearance::flush_installed(vault, &signer);
        crate::site_icon_sync::flush_installed(vault, &signer);
        crate::sign_in_sync::flush_installed(vault, &signer);
        crate::item_usage_sync::flush_installed(vault, &signer);
        crate::password_history_sync::flush_installed(vault, &signer);
        crate::drive_account::publish_quietly(vault);
        Ok(())
    }));
    let rounds = exchange_rounds_role(
        &mut channel,
        store,
        &accepted,
        &content_key,
        &local.device_id,
        &session.peer.device_id,
        tracker,
        server,
        relay_removed,
    );
    let (mut report, complete) = match rounds {
        Ok(result) => result,
        Err(error) => {
            // Everything acknowledged so far is already committed; show it without waiting
            // for the next pass. This is local work only, so holding the vault lock is fine.
            if !store.locked() {
                let _ = with_vault(state, &vault_id, &accepted.head, |vault| {
                    apply_waiting(vault, &vault_id, &content_key)
                });
            }
            return Err(error);
        }
    };
    // Photo blobs, in Android's order: the phone serves our requests first, then asks for its own.
    // Photos this peer recently lacked or sent corrupt are left out, so the next ones get their
    // turn within the 32 a session may ask for (M13).
    let started = crate::activity::now_millis() as i64;
    // A locked PC serves the photo files it holds but asks for none: it can't read which it lacks.
    let wanted = if store.locked() { Vec::new() } else { with_vault(state, &vault_id, &accepted.head, |vault| {
        let skips = photo_skips(vault.connection(), &vault_id, &session.peer.device_id, started)?;
        Ok(vault.waiting_photo_blobs().map_err(storage_error)?.into_iter()
            .filter(|(hash, _)| !skips.contains(hash)).collect::<Vec<_>>())
    })? };
    let missing: Vec<(String, u64)> =
        wanted.into_iter().filter(|(hash, size)| !blobs.has(hash, *size)).collect();
    let more_photos = missing.len() > MAX_PHOTO_REQUESTS;
    if server { report.photos_sent = serve_photos(&mut channel, &blobs, tracker, receipts)?; }
    let photos = request_photos(
        &mut channel,
        &blobs,
        &missing[..missing.len().min(MAX_PHOTO_REQUESTS)],
        tracker,
        receipts,
    )?;
    report.photos_received = photos.received;
    report.photos_skipped = photos.lacking.len() + photos.corrupt.len();
    if !server { report.photos_sent = serve_photos(&mut channel, &blobs, tracker, receipts)?; }
    // Skipped photos count as progress: the next session asks for the photos after them.
    let complete = complete && !(more_photos && report.photos_received + report.photos_skipped > 0);
    let peer_id = session.peer.device_id.clone();
    if store.locked() {
        with_locked(state, &vault_id, &accepted.head, |copy| {
            let db = copy.connection();
            crate::membership_exit::record_peer_seen(db, &peer_id, started).map_err(storage_error)?;
            report.peer_device_id = peer_id.clone();
            if let Some(address) = peer_address.filter(|address| crate::discovery::private_address(address.ip())) {
                let address = if server { served_peer_endpoint(db, &vault_id, &peer_id, address.ip()) } else { address };
                remember_endpoint_in(db, &vault_id, &peer_id, address).map_err(storage_error)?;
            }
            report.waiting_to_apply = locked_sync::queued(db);
            if complete {
                let now = time::OffsetDateTime::now_utc()
                    .format(&time::format_description::well_known::Rfc3339)
                    .map_err(storage_error)?;
                db.execute("INSERT INTO sync_exchange_state (vault_id, last_sync_utc) VALUES (?1, ?2) ON CONFLICT(vault_id) DO UPDATE SET last_sync_utc = excluded.last_sync_utc", params![vault_id, now]).map_err(storage_error)?;
            }
            Ok(())
        })?;
        return Ok((report, complete));
    }
    tracker.set_phase(Phase::Applying);
    with_vault(state, &vault_id, &accepted.head, |vault| {
        record_photo_skips(vault.connection(), &vault_id, &peer_id, &photos, started)?;
        apply_waiting(vault, &vault_id, &content_key)?;
        vault.record_peer_seen(&peer_id).map_err(storage_error)?;
        report.peer_device_id = peer_id.clone();
        if let Some(address) = peer_address.filter(|address| crate::discovery::private_address(address.ip())) {
            // L5: a device that connected here came from a passing port; its own listening port is
            // the one this PC last reached it on, at the same address, or else this group's port.
            let address = if server { served_peer_endpoint(vault.connection(), &vault_id, &peer_id, address.ip()) } else { address };
            remember_peer_endpoint(vault, &vault_id, &peer_id, address).map_err(storage_error)?;
        }
        let db = vault.connection();
        report.waiting_to_apply = waiting(db, &vault_id)?.len();
        report.conflicts = db
            .query_row(
                "SELECT count(*) FROM sync_conflicts WHERE resolved_at_utc = ''",
                [],
                |r| r.get::<_, u32>(0),
            )
            .map_err(storage_error)? as usize;
        if complete {
            let now = time::OffsetDateTime::now_utc()
                .format(&time::format_description::well_known::Rfc3339)
                .map_err(storage_error)?;
            db.execute("INSERT INTO sync_exchange_state (vault_id, last_sync_utc) VALUES (?1, ?2) ON CONFLICT(vault_id) DO UPDATE SET last_sync_utc = excluded.last_sync_utc", params![vault_id, now]).map_err(storage_error)?;
            // At most once a day after a complete exchange: drop history every active member applied.
            if let Err(error) = crate::compaction::run(db, &vault_id, &local.device_id, &accepted, false) {
                crate::activity::diagnostic(crate::activity::Category::Sync, "Could not clean up old sync history", error);
            }
        }
        Ok(())
    })?;
    Ok((report, complete))
}

/// What a session reads before it connects: the group, its signed history, the epoch-1 transport
/// secret, the content key (empty while locked), the signer, the photo files, the "Mark as lost"
/// freeze, the sealed key packages and the random transport secrets of rotated epochs.
type SessionKeys = (String, Vec<MembershipEvent>, Zeroizing<Vec<u8>>, Zeroizing<Vec<u8>>, crate::identity::DeviceIdentityStore,
    PhotoBlobs, Option<crate::merge_join::LostFreeze>, Vec<crate::epoch_keys::PackageSet>, BTreeMap<u64, Zeroizing<[u8; 32]>>);

/// [SessionKeys] from the transport copy of a locked vault. No content key: none is kept there.
fn locked_session_keys(state: &ManagedState) -> Result<SessionKeys> {
    let app = state.lock().map_err(|_| "Vault state unavailable")?;
    let copy = app.locked.as_ref().filter(|_| app.unlocked.is_none()).ok_or("Unlock the vault first")?;
    let db = copy.db();
    let id = copy.vault_id().to_owned();
    let freeze = crate::merge_join::lost_freeze(db, &id).map_err(storage_error)?;
    let key_sets = crate::epoch_keys::package_sets(db, &id).map_err(storage_error)?;
    let random = locked_sync::random_secrets(db, &id).map_err(storage_error)?;
    let events = read_membership(db, &id)?;
    let secret = copy.group_secret().map_err(storage_error)?;
    Ok((id, events, secret, Zeroizing::new(Vec::new()), app.store.identity_store(), app.store.photo_blobs(), freeze, key_sets, random))
}

/// [crate::epoch_keys::accept_packages] while locked: keeps each valid set (to relay it) and opens
/// this PC's package for its transport secret only. The content key of that epoch is made from
/// the vault's epoch-1 key, so it waits for the unlock (`merge_locked`).
fn accept_packages_locked(db: &Connection, events: &[MembershipEvent], verified: &VerifiedMembership,
    local_device_id: &str, private: &[u8; 32], sets: &[crate::epoch_keys::PackageSet]) -> rusqlite::Result<usize> {
    db.execute_batch(crate::epoch_keys::SCHEMA)?;
    let held = locked_sync::random_secrets(db, &verified.vault_id)?;
    let mut opened = 0;
    for set in sets.iter().take(crate::epoch_keys::MAX_SETS) {
        if !set.valid_in(events, verified) {
            continue;
        }
        db.execute(
            "INSERT OR IGNORE INTO sync_key_packages (vault_id, epoch, set_json) VALUES (?1, ?2, ?3)",
            params![verified.vault_id, set.epoch as i64, serde_json::to_string(set).unwrap_or_default()],
        )?;
        if held.contains_key(&set.epoch) {
            continue;
        }
        let Some(sealed) = set.packages.get(local_device_id).and_then(|text| URL_SAFE_NO_PAD.decode(text).ok()) else { continue };
        let Some((secret, _)) = crate::epoch_keys::open_package(&verified.vault_id, set.epoch, local_device_id, private, &sealed)
        else { continue };
        locked_sync::store_secret(db, &verified.vault_id, set.epoch, &secret)?;
        opened += 1;
    }
    Ok(opened)
}

/// Alternates bounded receive and send batches in Android's order (the phone serves first).
/// Returns `false` when the round limit ended the session before both sides were caught up.
#[cfg(test)]
#[allow(clippy::too_many_arguments)]
fn exchange_rounds<R: Read, W: Write>(channel: &mut EncryptedSyncChannel<R, W>,
    state: &ManagedState, membership: &VerifiedMembership, key: &[u8], local: &str,
    peer: &str, tracker: &SyncTracker) -> Result<(SyncReport, bool)> {
    exchange_rounds_role(channel, Store::Vault(state), membership, key, local, peer, tracker, false, false)
}

#[allow(clippy::too_many_arguments)]
fn exchange_rounds_role<R: Read, W: Write>(
    channel: &mut EncryptedSyncChannel<R, W>,
    store: Store<'_>,
    membership: &VerifiedMembership,
    key: &[u8],
    local: &str,
    peer: &str,
    tracker: &SyncTracker,
    server: bool,
    relay_removed: bool,
) -> Result<(SyncReport, bool)> {
    let mut report = SyncReport::default();
    // What the peer acknowledged in this session, by author: never sent again in this session.
    let mut acknowledged = BTreeMap::new();
    for _ in 0..MAX_ROUNDS {
        let (sent, received) = if server {
            let sent = send_batch(channel, store, membership, local, peer, tracker, relay_removed, &mut acknowledged)?;
            (sent, receive_batch(channel, store, membership, key, local, peer, tracker)?)
        } else {
            let received = receive_batch(channel, store, membership, key, local, peer, tracker)?;
            (send_batch(channel, store, membership, local, peer, tracker, relay_removed, &mut acknowledged)?, received)
        };
        report.received += received;
        report.sent += sent;
        if sent == 0 && received == 0 {
            return Ok((report, true));
        }
    }
    Ok((report, false))
}

fn endpoint(address: &str, vault_id: &str) -> Result<SocketAddr> {
    let endpoint = address
        .trim()
        .parse::<SocketAddr>()
        .or_else(|_| {
            address
                .trim()
                .parse::<IpAddr>()
                .map(|ip| SocketAddr::new(ip, sync_port(vault_id)))
        })
        .map_err(|_| "Enter the phone's Wi-Fi IP address, optionally followed by :port")?;
    let private = match endpoint.ip() {
        IpAddr::V4(ip) => ip.is_private(),
        IpAddr::V6(ip) => ip.is_unique_local(),
    };
    if !private || endpoint.port() < 1024 {
        return Err("Use a private local-network address and a port above 1023".into());
    }
    Ok(endpoint)
}

/// Java's `String.hashCode` of the group ID, the same number Android derives its ports from
/// (and, with a prefix, its sync windows: `sync_windows.rs`).
fn group_hash(vault_id: &str) -> i32 {
    crate::sync_windows::java_string_hash(vault_id)
}

/// L5: the first of the ports this group listens on, and how many there are: 20000 to 32767, below
/// the ports Windows (49152 and up) and Android (32768 and up) hand out for outgoing connections.
/// Shared with Android (`LocalSyncNetwork.kt`), vectors in `fixtures/sync-ports-v2.json`.
const SYNC_PORT_FIRST: i32 = 20_000;
const SYNC_PORT_COUNT: i32 = 12_768;
/// How many ports older versions spread groups over (20000 to 49999).
const LEGACY_SYNC_PORT_COUNT: i32 = 30_000;

/// The port this group listens on and connects to first.
pub(crate) fn sync_port(vault_id: &str) -> u16 {
    (SYNC_PORT_FIRST + group_hash(vault_id).rem_euclid(SYNC_PORT_COUNT)) as u16
}

/// L5: the port the listener takes when another program holds [`sync_port`]: half the range away,
/// so it is the same on every start. Devices find it through the local advertisement, as before,
/// and remember the address they reached; nothing on the wire changes.
pub(crate) fn fallback_sync_port(vault_id: &str) -> u16 {
    let port = i32::from(sync_port(vault_id));
    (SYNC_PORT_FIRST + (port - SYNC_PORT_FIRST + SYNC_PORT_COUNT / 2).rem_euclid(SYNC_PORT_COUNT)) as u16
}

/// L5: the port versions before `sync-ports-v2` listen on and connect to. This PC also listens
/// there while a paired device may still use it ([`legacy_port_needed`]).
pub(crate) fn legacy_sync_port(vault_id: &str) -> u16 {
    (SYNC_PORT_FIRST + group_hash(vault_id).rem_euclid(LEGACY_SYNC_PORT_COUNT)) as u16
}

/// L5: the ports to try at a saved or typed address, in order: the one given, then this group's
/// port, its second port and the port older versions use. [`connect_sync`] moves on only when the
/// device refused the connection, so an address that doesn't answer costs one timeout, as before.
fn sync_targets(first: SocketAddr, vault_id: &str) -> Vec<SocketAddr> {
    let mut targets = vec![first];
    for port in [sync_port(vault_id), fallback_sync_port(vault_id), legacy_sync_port(vault_id)] {
        let target = SocketAddr::new(first.ip(), port);
        if !targets.contains(&target) { targets.push(target); }
    }
    targets
}

/// Connects to a paired device at `address` (see [`sync_targets`]). Every port is on the same
/// private address, and the session still proves membership before anything is exchanged.
fn connect_sync(address: &str, vault_id: &str) -> Result<TcpStream> {
    connect_first(&sync_targets(endpoint(address, vault_id)?, vault_id))
}

/// The first of `targets` that accepts, trying the next only after a refusal.
fn connect_first(targets: &[SocketAddr]) -> Result<TcpStream> {
    for target in targets {
        match TcpStream::connect_timeout(target, CONNECT_TIMEOUT) {
            Ok(stream) => return Ok(stream),
            Err(error) if error.kind() == io::ErrorKind::ConnectionRefused => continue,
            Err(_) => break,
        }
    }
    Err(UNREACHABLE.into())
}

/// L5: whether to also listen on [`legacy_sync_port`]: some other active member hasn't announced
/// `sync-ports-v2` (or announced nothing yet, like a device that just joined). Once every device
/// announced it, the older port closes, so this PC listens on one port only.
pub(crate) fn legacy_port_needed(vault: &mut UnlockedVault, local_device: &str) -> bool {
    let Ok(events) = vault.stored_membership() else { return true };
    legacy_port_needed_in(vault.connection(), &events, local_device)
}

/// [legacy_port_needed] with the signed history `events` and the peers' features in `db`.
pub(crate) fn legacy_port_needed_in(db: &Connection, events: &[MembershipEvent], local_device: &str) -> bool {
    let Ok(membership) = membership::verify(events) else { return true };
    membership.members.values().filter(|member| member.active && member.device_id != local_device).any(|member| {
        !crate::appearance::peer_features(db, &membership.vault_id, &member.device_id)
            .is_some_and(|features| features.iter().any(|feature| feature == crate::protocol::SYNC_PORTS_FEATURE))
    })
}

fn integer(value: u64) -> Result<i64> {
    value.try_into().map_err(storage_error)
}
fn counter(row: &rusqlite::Row<'_>, index: usize) -> rusqlite::Result<u64> {
    let value: i64 = row.get(index)?;
    value.try_into().map_err(|error| {
        rusqlite::Error::FromSqlConversionFailure(
            index,
            rusqlite::types::Type::Integer,
            Box::new(error),
        )
    })
}

/// Short human text for a transport failure. Never includes peer data or key material.
fn network_error(error: impl Into<WireError>) -> String {
    match error.into() {
        // M12: the device refused what this PC sent and said so; not a Wi-Fi problem.
        WireError::PeerRefused(_) => REFUSED_BY_DEVICE.into(),
        WireError::Io(error)
            if matches!(
                error.kind(),
                io::ErrorKind::TimedOut | io::ErrorKind::WouldBlock
            ) =>
        {
            TIMED_OUT.into()
        }
        _ => INTERRUPTED.into(),
    }
}
fn storage_error(error: impl std::fmt::Display) -> String {
    crate::activity::diagnostic(crate::activity::Category::Sync, "Sync storage error", error);
    "Sync data could not be verified or stored. Your existing items are kept.".into()
}

fn with_vault<T>(
    state: &ManagedState,
    vault_id: &str,
    head: &str,
    work: impl FnOnce(&mut UnlockedVault) -> Result<T>,
) -> Result<T> {
    let mut app = state.lock().map_err(|_| "Vault state unavailable")?;
    let vault = app
        .unlocked
        .as_mut()
        .ok_or("Vault locked. Unlock and retry sync.")?;
    let events = read_membership(vault.connection(), vault_id)?;
    let current = membership::verify(&events).map_err(storage_error)?;
    if current.head != head {
        return Err("Device membership changed. Retry sync.".into());
    }
    work(vault)
}

/// Where a Wi-Fi session keeps the group's sync state: the unlocked vault or, while the vault is
/// locked with "Keep syncing while Nuvori is locked" on, the transport copy (`locked_sync.rs`).
/// The copy holds no content key: changes are checked, kept and passed on there, never opened.
#[derive(Clone, Copy)]
enum Store<'a> {
    Vault(&'a ManagedState),
    Locked(&'a ManagedState),
}

impl<'a> Store<'a> {
    /// The transport copy while the vault is locked and the copy is open; otherwise the vault.
    fn of(state: &'a ManagedState) -> Self {
        if state.lock().is_ok_and(|app| app.unlocked.is_none() && app.locked.is_some()) {
            Store::Locked(state)
        } else {
            Store::Vault(state)
        }
    }

    fn locked(self) -> bool {
        matches!(self, Store::Locked(_))
    }

    /// `work` on the store's database while the signed membership head is still `head`.
    fn db<T>(self, vault_id: &str, head: &str, work: impl FnOnce(&mut Connection) -> Result<T>) -> Result<T> {
        match self {
            Store::Vault(state) => with_vault(state, vault_id, head, |vault| work(vault.connection())),
            Store::Locked(state) => with_locked(state, vault_id, head, |copy| work(copy.connection())),
        }
    }
}

/// [with_vault] for the transport copy. A vault unlocked meanwhile ends the session: unlocking
/// stores what the copy received in the vault and closes the copy.
fn with_locked<T>(
    state: &ManagedState,
    vault_id: &str,
    head: &str,
    work: impl FnOnce(&mut LockedSync) -> Result<T>,
) -> Result<T> {
    let mut app = state.lock().map_err(|_| "Vault state unavailable")?;
    if app.unlocked.is_some() {
        return Err(INTERRUPTED.into());
    }
    let copy = app.locked.as_mut().filter(|copy| copy.vault_id() == vault_id).ok_or(INTERRUPTED)?;
    let events = read_membership(copy.db(), vault_id)?;
    let current = membership::verify(&events).map_err(storage_error)?;
    if current.head != head {
        return Err("Device membership changed. Retry sync.".into());
    }
    work(copy)
}

fn read_membership(db: &Connection, id: &str) -> Result<Vec<MembershipEvent>> {
    let mut query = db
        .prepare(
            "SELECT event_json FROM sync_membership_events WHERE vault_id = ?1 ORDER BY sequence",
        )
        .map_err(storage_error)?;
    let rows = query
        .query_map([id], |r| r.get::<_, String>(0))
        .map_err(storage_error)?;
    rows.map(|row| serde_json::from_str(&row.map_err(storage_error)?).map_err(storage_error))
        .collect()
}

fn merge_membership(
    local: &[MembershipEvent],
    remote: &[MembershipEvent],
) -> Result<VerifiedMembership> {
    let current = membership::verify(local).map_err(storage_error)?;
    let incoming = membership::verify(remote).map_err(storage_error)?;
    // Either side may be ahead after a removal raised the key epoch; both must be the same chain.
    if current.vault_id != incoming.vault_id
        || local.iter().zip(remote).any(|(a, b)| a.hash != b.hash)
    {
        return Err("Conflicting device membership history".into());
    }
    Ok(if remote.len() > local.len() {
        incoming
    } else {
        current
    })
}

fn require_member(membership: &VerifiedMembership, id: &str, key: &[u8; 32]) -> Result<()> {
    if !membership
        .members
        .get(id)
        .is_some_and(|m| m.active && &m.public_key == key && m.key_epoch <= membership.key_epoch)
    {
        return Err("Device is not an active signed member of this vault".into());
    }
    Ok(())
}

fn persist_membership(
    db: &mut Connection,
    id: &str,
    local: &[MembershipEvent],
    remote: &[MembershipEvent],
    verified: &VerifiedMembership,
) -> Result<()> {
    // A frozen group ("Mark as lost") keeps the history it had, whatever path offers more.
    let freeze = crate::merge_join::lost_freeze(db, id).map_err(storage_error)?;
    let capped;
    let (remote, verified) = match &freeze {
        Some(freeze) if remote.len() as u64 > freeze.membership_count => {
            let kept = freeze.cap(remote.to_vec());
            if kept.len() <= local.len() {
                return Ok(());
            }
            capped = membership::verify(&kept).map_err(storage_error)?;
            (kept, &capped)
        }
        _ => (remote.to_vec(), verified),
    };
    let remote = remote.as_slice();
    if remote.len() <= local.len() {
        return Ok(());
    }
    let tx = db.transaction().map_err(storage_error)?;
    for event in &remote[local.len()..] {
        tx.execute("INSERT INTO sync_membership_events (vault_id, sequence, event_json) VALUES (?1, ?2, ?3)", params![id, integer(event.sequence)?, serde_json::to_string(event).map_err(storage_error)?]).map_err(storage_error)?;
    }
    for member in verified.members.values() {
        let saved: Option<String> = tx
            .query_row(
                "SELECT member_json FROM sync_memberships WHERE vault_id = ?1 AND device_id = ?2",
                params![id, member.device_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(storage_error)?;
        let name = saved
            .and_then(|s| serde_json::from_str::<SnapshotMember>(&s).ok())
            .map(|m| m.display_name)
            .unwrap_or_else(|| "Paired device".into());
        let entry = SnapshotMember {
            vault_id: id.into(),
            device_id: member.device_id.clone(),
            display_name: name,
            identity_public_key: URL_SAFE_NO_PAD.encode(member.public_key),
            status: if member.active { "ACTIVE" } else { "REVOKED" }.into(),
            added_by_device_id: member.added_by_device_id.clone(),
            membership_sequence: member.membership_sequence,
            key_epoch: member.key_epoch,
        };
        tx.execute("INSERT INTO sync_memberships (vault_id, device_id, member_json) VALUES (?1, ?2, ?3) ON CONFLICT(vault_id, device_id) DO UPDATE SET member_json = excluded.member_json", params![id, member.device_id, serde_json::to_string(&entry).map_err(storage_error)?]).map_err(storage_error)?;
    }
    tx.commit().map_err(storage_error)
}

fn identity_proof(key: &[u8], id: &str, author: &str, recipient: &str) -> Result<Vec<u8>> {
    let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(key).map_err(storage_error)?;
    mac.update(format!("nuvori-lan-identity-v2:{id}:{author}:{recipient}").as_bytes());
    Ok(mac.finalize().into_bytes().to_vec())
}

pub(crate) fn progress(db: &Connection, id: &str) -> Result<SyncProgress> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS sync_applied_operations (mutation_id TEXT NOT NULL PRIMARY KEY REFERENCES sync_operations(mutation_id), change_hash TEXT NOT NULL, outcome TEXT NOT NULL CHECK (outcome IN ('applied', 'conflict', 'obsolete')), applied_at_utc TEXT NOT NULL)").map_err(storage_error)?;
    let mut query = db
        .prepare("SELECT device_id, sequence, hash FROM sync_device_heads WHERE vault_id = ?1")
        .map_err(storage_error)?;
    let received: BTreeMap<String, (u64, String)> = query
        .query_map([id], |r| Ok((r.get(0)?, (counter(r, 1)?, r.get(2)?))))
        .map_err(storage_error)?
        .collect::<std::result::Result<_, _>>()
        .map_err(storage_error)?;
    let mut applied = received.clone();
    // Snapshot and local operations are already materialized. A received marker
    // distinguishes new remote operations until dependency checks can apply them.
    // M4: a change of a kind this version doesn't know counts as applied, as on Android. It stays
    // stored (compaction keeps unknown kinds) and applies after an update, so it never holds up
    // the frontier that other devices see.
    db.execute_batch(NEEDS_UPDATE_SCHEMA).map_err(storage_error)?;
    let first_waiting: BTreeMap<String, i64> = db
        .prepare(&format!("SELECT o.device_id, min(o.sequence) FROM {UNAPPLIED_RECEIVED} AND o.vault_id = ?1
             AND NOT EXISTS (SELECT 1 FROM sync_needs_update_operations u WHERE u.mutation_id = r.mutation_id)
             GROUP BY o.device_id"))
        .map_err(storage_error)?
        .query_map([id], |r| Ok((r.get(0)?, r.get(1)?)))
        .map_err(storage_error)?
        .collect::<std::result::Result<_, _>>()
        .map_err(storage_error)?;
    for (device, (seq, _)) in &received {
        if let Some(&first) = first_waiting.get(device) {
            let before = u64::try_from(first - 1).map_err(storage_error)?;
            let hash = if before == 0 {
                GENESIS_HASH.into()
            } else {
                db.query_row("SELECT hash FROM sync_operations WHERE vault_id = ?1 AND device_id = ?2 AND sequence = ?3", params![id, device, integer(before)?], |r| r.get(0)).map_err(storage_error)?
            };
            if before < *seq {
                applied.insert(device.clone(), (before, hash));
            }
        }
    }
    Ok(SyncProgress { received, applied })
}

const RECEIVED_SCHEMA: &str =
    "CREATE TABLE IF NOT EXISTS sync_received_operations (mutation_id TEXT NOT NULL PRIMARY KEY REFERENCES sync_operations(mutation_id))";

fn initialize_received(db: &Connection) -> Result<()> {
    db.execute_batch(RECEIVED_SCHEMA).map_err(storage_error)
}

/// M4: changes in a pairing snapshot of a kind this version doesn't know were never applied here.
/// Marked as received, they wait with the others and apply after an update, as on Android.
pub(crate) fn hold_unknown_kinds(db: &Connection, operations: &[ChangeRecord]) -> rusqlite::Result<usize> {
    db.execute_batch(RECEIVED_SCHEMA)?;
    let mut held = 0;
    for operation in operations.iter().filter(|operation| !known_entity_type(&operation.entity_type)) {
        held += db.execute("INSERT OR IGNORE INTO sync_received_operations (mutation_id) VALUES (?1)", [&operation.mutation_id])?;
    }
    Ok(held)
}

/// unknown-types-v1: after a pairing copy, the item changes in its history that the host never applied (an Android
/// host keeps an item of a type it doesn't read aside, unapplied in the history): an upsert of an item, folder, photo
/// or cover with no record here, no delete and nothing here under its ID. They wait as received changes and apply
/// on the next pass; one of a type this version doesn't read is kept and not shown (`item_types.rs`).
pub(crate) fn hold_unapplied_items(db: &Connection, vault_id: &str) -> rusqlite::Result<usize> {
    db.execute_batch(RECEIVED_SCHEMA)?;
    db.execute(
        "INSERT OR IGNORE INTO sync_received_operations (mutation_id)
         SELECT o.mutation_id FROM sync_operations o
         WHERE o.vault_id = ?1 AND o.kind = 'upsert' AND o.entity_type IN ('entry', 'group', 'photo', 'photo_cover')
           AND NOT EXISTS (SELECT 1 FROM vault_records r WHERE r.entity_type = o.entity_type AND r.entity_id = o.entity_id)
           AND NOT EXISTS (SELECT 1 FROM sync_tombstones t WHERE t.entity_type = o.entity_type AND t.entity_id = o.entity_id)
           AND NOT EXISTS (SELECT 1 FROM sync_tombstones t WHERE o.entity_type = 'photo_cover' AND t.entity_type = 'entry'
               AND t.entity_id = o.entity_id)
           AND CASE o.entity_type
               WHEN 'group' THEN NOT EXISTS (SELECT 1 FROM local_groups g WHERE g.id = o.entity_id)
               WHEN 'photo' THEN NOT EXISTS (SELECT 1 FROM local_entry_photos p WHERE p.id = o.entity_id)
               ELSE NOT EXISTS (SELECT 1 FROM local_entries e WHERE e.id = o.entity_id)
                   AND NOT EXISTS (SELECT 1 FROM local_notes n WHERE n.id = o.entity_id)
           END",
        [vault_id],
    )
}

fn operation_from_wire(bytes: &[u8]) -> Result<ChangeRecord> {
    let mut value: serde_json::Value = serde_json::from_slice(bytes).map_err(storage_error)?;
    let version: crate::protocol::RecordVersion = serde_json::from_str(
        value["recordVersionJson"]
            .as_str()
            .ok_or("Missing record version")?,
    )
    .map_err(storage_error)?;
    value
        .as_object_mut()
        .ok_or("Invalid operation")?
        .remove("recordVersionJson");
    value["recordVersion"] = serde_json::to_value(version).map_err(storage_error)?;
    serde_json::from_value(value).map_err(storage_error)
}

fn operation_wire(operation: &ChangeRecord) -> Result<Vec<u8>> {
    let mut value = serde_json::to_value(operation).map_err(storage_error)?;
    value
        .as_object_mut()
        .ok_or("Invalid operation")?
        .remove("recordVersion");
    value["recordVersionJson"] = serde_json::Value::String(
        serde_json::to_string(&operation.record_version).map_err(storage_error)?,
    );
    serde_json::to_vec(&value).map_err(storage_error)
}

const OPERATION_COLUMNS: &str = "o.format_version, o.vault_id, o.device_id, o.sequence, o.previous_hash, o.mutation_id, o.entity_type, o.entity_id, o.kind, o.base_revision, o.record_version_json, o.occurred_at_utc, o.payload_ciphertext, o.payload_nonce, o.device_signature, o.hash";

fn read_operations(
    db: &Connection,
    sql: &str,
    arguments: impl rusqlite::Params,
) -> Result<Vec<ChangeRecord>> {
    let mut query = db.prepare(sql).map_err(storage_error)?;
    let rows = query
        .query_map(arguments, |r| {
            let kind: String = r.get(8)?;
            let version: String = r.get(10)?;
            Ok((
                ChangeRecord {
                    format_version: r.get(0)?,
                    vault_id: r.get(1)?,
                    device_id: r.get(2)?,
                    sequence: counter(r, 3)?,
                    previous_hash: r.get(4)?,
                    mutation_id: r.get(5)?,
                    entity_type: r.get(6)?,
                    entity_id: r.get(7)?,
                    kind: if kind == "upsert" {
                        crate::sync::ChangeKind::Upsert
                    } else {
                        crate::sync::ChangeKind::Delete
                    },
                    base_revision: counter(r, 9)?,
                    record_version: Default::default(),
                    occurred_at_utc: r.get(11)?,
                    payload_ciphertext: r.get(12)?,
                    payload_nonce: r.get(13)?,
                    device_signature: r.get(14)?,
                    hash: r.get(15)?,
                },
                version,
            ))
        })
        .map_err(storage_error)?;
    rows.map(|row| {
        let (mut operation, version) = row.map_err(storage_error)?;
        operation.record_version = serde_json::from_str(&version).map_err(storage_error)?;
        Ok(operation)
    })
    .collect()
}

/// FROM and WHERE for received operations (`o`) that are not applied yet; callers append `AND ...`.
/// It reads the small received marks first (CROSS JOIN fixes that order) and opens a stored change
/// only when it still waits. Led by `sync_operations`, SQLite read every stored change for each
/// status poll and pass: with 44,000 changes about 2.9 s instead of 40 ms (debug build).
const UNAPPLIED_RECEIVED: &str = "sync_received_operations r CROSS JOIN sync_operations o ON o.mutation_id = r.mutation_id
    WHERE NOT EXISTS (SELECT 1 FROM sync_applied_operations a WHERE a.mutation_id = r.mutation_id)";

/// Received operations that are not applied yet, in per-device chain order.
fn waiting(db: &Connection, id: &str) -> Result<Vec<ChangeRecord>> {
    read_operations(
        db,
        &format!("SELECT {OPERATION_COLUMNS} FROM {UNAPPLIED_RECEIVED} AND o.vault_id = ?1 ORDER BY o.device_id, o.sequence"),
        [id],
    )
}

/// Received changes this PC could not read. They stay unapplied and are tried again on each pass.
const SET_ASIDE_SCHEMA: &str =
    "CREATE TABLE IF NOT EXISTS sync_set_aside_operations (mutation_id TEXT NOT NULL PRIMARY KEY)";

fn set_aside_count(db: &Connection, id: &str) -> usize {
    db.query_row(
        "SELECT count(*) FROM sync_set_aside_operations s CROSS JOIN sync_operations o ON o.mutation_id = s.mutation_id
         WHERE o.vault_id = ?1 AND NOT EXISTS (SELECT 1 FROM sync_applied_operations a WHERE a.mutation_id = s.mutation_id)",
        [id],
        |row| row.get::<_, u32>(0),
    )
    .map_or(0, |count| count as usize)
}

/// Received changes of a kind this version of Nuvori does not know (a newer device made them). They
/// wait, counted as received, until an update can apply them: the rule shared with Android (M4).
const NEEDS_UPDATE_SCHEMA: &str =
    "CREATE TABLE IF NOT EXISTS sync_needs_update_operations (mutation_id TEXT NOT NULL PRIMARY KEY)";

/// Entity types this version applies. Anything else waits for an update ([NEEDS_UPDATE_SCHEMA]).
/// A build writes a new kind only once every other active member announced the feature that reads
/// it (`SYNC_FEATURES`), as appearance, site icons and sign-in methods do. The version that adds a
/// kind must also apply held changes of that kind after a pairing snapshot: an older host stored
/// them without applying them.
fn known_entity_type(entity_type: &str) -> bool {
    matches!(entity_type, "entry" | "group" | "passkey" | "photo" | "photo_cover" | "device_name")
        || entity_type == crate::appearance::ENTITY_TYPE
        || entity_type == crate::site_icon_sync::ENTITY_TYPE
        || entity_type == crate::sign_in_sync::ENTITY_TYPE
        || entity_type == crate::password_history_sync::ENTITY_TYPE
        || entity_type == crate::sync_schedule::ENTITY_TYPE
        || entity_type == crate::lock_code::ENTITY_TYPE
}

/// Waiting changes that need a newer Nuvori on this PC, per author: `(author, count)`.
pub(crate) fn needs_update(db: &Connection, id: &str) -> Vec<(String, usize)> {
    let Ok(mut query) = db.prepare(
        "SELECT o.device_id, count(*) FROM sync_needs_update_operations u CROSS JOIN sync_operations o ON o.mutation_id = u.mutation_id
         WHERE o.vault_id = ?1 AND NOT EXISTS (SELECT 1 FROM sync_applied_operations a WHERE a.mutation_id = u.mutation_id)
         GROUP BY o.device_id ORDER BY o.device_id",
    ) else {
        return Vec::new();
    };
    query
        .query_map([id], |row| Ok((row.get::<_, String>(0)?, row.get::<_, u32>(1)? as usize)))
        .and_then(|rows| rows.collect())
        .unwrap_or_default()
}

/// Applies every received change that can apply now. A change that waits for something (its
/// group, its photo, a key, an update of this PC) stays waiting. A change that fails for any
/// other reason is set aside and retried on each pass, and the rest still apply (M3): one bad
/// change never stops the others, or the pass. Only a storage failure returns an error.
fn apply_waiting(vault: &mut UnlockedVault, id: &str, key: &[u8]) -> Result<()> {
    let blobs = vault.photo_blobs();
    let db = vault.connection();
    db.execute_batch(SET_ASIDE_SCHEMA).map_err(storage_error)?;
    db.execute_batch(NEEDS_UPDATE_SCHEMA).map_err(storage_error)?;
    // M4: after an update, a kind that waited is known now. Until it applies it holds the
    // applied frontier again (`progress`), like any received change.
    let now_known: Vec<String> = db
        .prepare("SELECT u.mutation_id, o.entity_type FROM sync_needs_update_operations u
                  JOIN sync_operations o ON o.mutation_id = u.mutation_id")
        .and_then(|mut query| {
            query.query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))?
                .collect::<rusqlite::Result<Vec<(String, String)>>>()
        })
        .map_err(storage_error)?
        .into_iter()
        .filter(|(_, entity_type)| known_entity_type(entity_type))
        .map(|(mutation_id, _)| mutation_id)
        .collect();
    for mutation_id in &now_known {
        db.execute("DELETE FROM sync_needs_update_operations WHERE mutation_id = ?1", [mutation_id]).map_err(storage_error)?;
    }
    loop {
        let mut advanced = false;
        for operation in waiting(db, id)? {
            match IncomingApply::apply_with_blobs(db, &operation, key, Some(&blobs)) {
                Ok(_) => {
                    advanced = true;
                    for table in ["sync_set_aside_operations", "sync_needs_update_operations"] {
                        db.execute(&format!("DELETE FROM {table} WHERE mutation_id = ?1"), [&operation.mutation_id])
                            .map_err(storage_error)?;
                    }
                }
                // A kind of change this version does not know: it waits for an update (M4).
                Err(ApplyError::UnsupportedEntity) if !known_entity_type(&operation.entity_type) => {
                    db.execute("INSERT OR IGNORE INTO sync_needs_update_operations (mutation_id) VALUES (?1)", [&operation.mutation_id])
                        .map_err(storage_error)?;
                }
                Err(
                    // A change of a rotated epoch waits for its key package (`epoch_keys.rs`).
                    ApplyError::Payload(crate::payload::PayloadError::MissingEpochKey(_))
                    | ApplyError::MissingGroupDependency
                    | ApplyError::MissingEntryDependency
                    | ApplyError::MissingPhotoBlob
                    | ApplyError::MissingPhotoDependency
                    | ApplyError::UnsupportedEntity
                    // appearance.json could not be written: try again next pass.
                    | ApplyError::AppearanceStorage,
                ) => {}
                // A change this PC cannot read is set aside, as Android quarantines it: it stays
                // counted as waiting, and the other changes and the rest of the pass go on.
                Err(
                    ApplyError::InvalidPayload
                    | ApplyError::Payload(_)
                    | ApplyError::Json(_)
                    | ApplyError::Passkey(_)
                    | ApplyError::PasskeyIdConflict
                    // By a managing device marked as lost after it arrived.
                    | ApplyError::FrozenAuthor,
                ) => {
                    db.execute("INSERT OR IGNORE INTO sync_set_aside_operations (mutation_id) VALUES (?1)", [&operation.mutation_id])
                        .map_err(storage_error)?;
                    crate::activity::global().record_coalesced(
                    crate::activity::Level::Warning,
                    crate::activity::Category::Sync,
                    "A received change could not be read and was set aside. Other changes still sync".to_owned(),
                    Duration::from_secs(15 * 60),
                    );
                }
                // Anything else (a database rule, a record in an unexpected state) is set aside too
                // and tried again on each pass. It used to stop every other change from applying,
                // end the Wi-Fi session and stop the Google Drive pass before its uploads (M3).
                Err(error) => {
                    let new = db.execute("INSERT OR IGNORE INTO sync_set_aside_operations (mutation_id) VALUES (?1)", [&operation.mutation_id])
                        .map_err(storage_error)?;
                    if new > 0 {
                        crate::activity::diagnostic(crate::activity::Category::Sync, "A received change could not be applied", &error);
                        crate::activity::global().record_coalesced(
                            crate::activity::Level::Warning,
                            crate::activity::Category::Sync,
                            format!("A change from {} could not be applied and was set aside. Other changes still sync, and it is tried again on each sync",
                                device_name(db, &operation.device_id)),
                            Duration::from_secs(15 * 60),
                        );
                    }
                }
            }
        }
        if !advanced {
            break;
        }
    }
    for (author, count) in needs_update(db, id) {
        crate::activity::global().record_coalesced(
            crate::activity::Level::Warning,
            crate::activity::Category::Sync,
            format!("{} {} from {} need a newer version of Nuvori on this PC. Update Nuvori to apply them",
                count, if count == 1 { "change" } else { "changes" }, device_name(db, &author)),
            Duration::from_secs(6 * 60 * 60),
        );
    }
    // M2: a conflict whose two sides changed different fields closes with both edits. One that
    // can't yet stays for review, and never fails the pass.
    if let Err(error) = vault.merge_conflicts() {
        crate::activity::diagnostic(crate::activity::Category::Sync, "Conflicting edits could not be combined", &error);
    }
    // photo-hold-v1: an item kept against a delete gets its photos signed again, so the devices
    // that deleted it get them back. Never fails the pass; it is tried again on the next one.
    if let Err(error) = vault.republish_kept_photos() {
        crate::activity::diagnostic(crate::activity::Category::Sync, "Photos of a kept item could not be shared again", &error);
    }
    Ok(())
}

/// Applies received changes that wait (H5): when the vault unlocks and at the start of every pass,
/// so a change that arrived in an earlier session shows without waiting for the next exchange.
/// Nothing happens on a PC that is not in a sync group.
pub(crate) fn apply_received(vault: &mut UnlockedVault) -> Result<()> {
    let group: Option<(String, Vec<u8>)> = vault
        .connection()
        .query_row("SELECT vault_id, content_key FROM sync_group_state", [], |row| Ok((row.get(0)?, row.get(1)?)))
        .optional()
        .map_err(storage_error)?;
    let Some((id, key)) = group else { return Ok(()) };
    let key = Zeroizing::new(key);
    if key.len() != 32 {
        return Ok(());
    }
    apply_waiting(vault, &id, &key)
}

/// At lock: the transport copy for "Keep syncing while Nuvori is locked", or `None` when the
/// setting is off, this PC is not an active member of a group, or it waits to switch to the
/// managing phone's new master password (sync waits then, locked or not). Any earlier copy goes.
pub(crate) fn locked_copy(directory: &Path, vault: &mut UnlockedVault) -> Option<LockedSync> {
    let wanted = locked_sync::enabled(vault.connection()) && vault.is_enrolled().unwrap_or(false)
        && vault.master_password_switch().is_none();
    let built = (|| {
        if !wanted { return Ok(None); }
        let Some(local) = vault.local_device_id() else { return Ok(None) };
        let events = vault.stored_membership().map_err(storage_error)?;
        let verified = membership::verify(&events).map_err(storage_error)?;
        if !verified.members.get(&local).is_some_and(|member| member.active) { return Ok(None); }
        let peers = active_peers_in(&events, &local).unwrap_or_default();
        locked_sync::build(directory, vault.connection(), &local, &peers).map(Some)
    })();
    match built {
        Ok(Some(copy)) => Some(copy),
        Ok(None) => { let _ = locked_sync::clear(directory); None }
        Err(error) => {
            crate::activity::diagnostic(crate::activity::Category::Sync, "Could not keep syncing while locked", error);
            None
        }
    }
}

/// At unlock: stores in the vault what the transport copy received while the vault was locked,
/// checked again against the vault's chains: first a longer signed membership history, key
/// statements and sealed key packages (now opened with the vault's keys), then the changes in
/// chain order, then what the locked sessions learned about paired devices. Returns the number of
/// changes stored; they apply with the others ([apply_received]). A change that fails here is
/// dropped with the rest of its author's chain: this PC then reports less than it acknowledged,
/// and the devices send it again. When this returns an error the caller keeps the copy and tries
/// again at the next unlock (`locked_sync::keep`), with `kept` set: what is already stored is
/// skipped, and peer details the vault has learned since are not replaced by older ones.
pub(crate) fn merge_locked(vault: &mut UnlockedVault, copy: &LockedSync, local_device_id: &str,
    private: Option<&[u8; 32]>, kept: bool) -> Result<usize> {
    let id: Option<String> = vault.connection()
        .query_row("SELECT vault_id FROM local_sync_settings WHERE id = 1", [], |row| row.get(0))
        .optional().map_err(storage_error)?;
    if id.as_deref() != Some(copy.vault_id()) {
        return Ok(0);
    }
    let id = copy.vault_id();
    let mirror = copy.db();
    let stored = vault.stored_membership().map_err(storage_error)?;
    let copied = read_membership(mirror, id)?;
    if copied.len() > stored.len() && let Ok(accepted) = merge_membership(&stored, &copied) {
        persist_membership(vault.connection(), id, &stored, &copied, &accepted)?;
    }
    let events = vault.stored_membership().map_err(storage_error)?;
    let verified = membership::verify(&events).map_err(storage_error)?;
    for statement in crate::epoch_keys::statements(mirror, id).map_err(storage_error)? {
        crate::epoch_keys::accept_statement(vault.connection(), &verified, &statement).map_err(storage_error)?;
    }
    if let Some(private) = private {
        let sets = crate::epoch_keys::package_sets(mirror, id).map_err(storage_error)?;
        crate::epoch_keys::accept_packages(vault.connection(), &events, &verified, local_device_id, private, &sets)
            .map_err(storage_error)?;
    }
    let queued = read_operations(mirror, &format!("SELECT {OPERATION_COLUMNS} FROM locked_received q
        CROSS JOIN sync_operations o ON o.mutation_id = q.mutation_id WHERE o.vault_id = ?1 ORDER BY o.device_id, o.sequence"), [id])?;
    let mut stopped = BTreeSet::new();
    let mut stored_count = 0;
    for operation in &queued {
        if stopped.contains(&operation.device_id) { continue; }
        match store_verified(vault.connection(), &verified, operation, None) {
            Ok(()) => stored_count += 1,
            Err(error) => {
                crate::activity::diagnostic(crate::activity::Category::Sync, "A change received while locked was not kept", &error);
                stopped.insert(operation.device_id.clone());
            }
        }
    }
    locked_sync::merge_peer_tables(mirror, vault.connection(), id, kept).map_err(storage_error)?;
    Ok(stored_count)
}

/// Verifies one received change against its author's signed chain and commits it. Wi-Fi sync
/// and cloud sync both store changes through this function.
fn store_received(state: &ManagedState, membership: &VerifiedMembership, operation: &ChangeRecord) -> Result<()> {
    store_received_in(Store::Vault(state), membership, operation)
}

/// [store_received] into `store`. In the transport copy the change also counts toward what a
/// locked PC keeps before it must be unlocked ([locked_sync::MAX_QUEUED]).
fn store_received_in(store: Store<'_>, membership: &VerifiedMembership, operation: &ChangeRecord) -> Result<()> {
    let queued = if store.locked() { Some(operation_wire(operation)?.len()) } else { None };
    store.db(&membership.vault_id, &membership.head, |db| store_verified(db, membership, operation, queued))
}

/// Checks `operation` against its author's signed chain in `db` and stores it there. `queued`: its
/// size when `db` is the transport copy, where it is marked for the vault ([locked_sync::note_queued]).
fn store_verified(db: &mut Connection, membership: &VerifiedMembership, operation: &ChangeRecord,
    queued: Option<usize>) -> Result<()> {
    // An active member, or a removed one within its cutoff (Android `RemovalCutoff`).
    let member = membership
        .members
        .get(&operation.device_id)
        .filter(|m| m.active || crate::protocol::within_removal_cutoff(m.removal_cutoff.as_ref(), operation.sequence, &operation.hash))
        .ok_or(UNKNOWN_AUTHOR)?;
    {
        // A managing device marked as lost here: nothing after its last known change.
        if crate::merge_join::lost_freeze(db, &membership.vault_id).map_err(storage_error)?
            .is_some_and(|freeze| !freeze.allows(&operation.device_id, operation.sequence, &operation.hash))
        {
            return Err(LOST_CHANGE.into());
        }
        initialize_received(db)?;
        let head = progress(db, &membership.vault_id)?
            .received
            .get(&operation.device_id)
            .cloned()
            .unwrap_or((0, GENESIS_HASH.into()));
        if old_resend(db, &membership.vault_id, operation, &head)? {
            return Ok(());
        }
        if let Some(size) = queued
            && !locked_sync::queue_room(db, size).map_err(storage_error)?
        {
            return Err(locked_sync::QUEUE_FULL.into());
        }
        let verifier = IncomingVerifier::new(
            &membership.vault_id,
            &member.device_id,
            member.public_key,
            head.0,
            head.1,
        )
        .map_err(storage_error)?;
        let batch = verifier
            .verify_batch(vec![operation.clone()])
            .map_err(|error| match error {
                // The change does not continue this PC's copy of the chain: a fork (M5).
                IncomingError::BrokenLink => FORKED_CHANGE.to_owned(),
                // A signature or record that fails its check is the sender's, not this PC's (M12).
                error => {
                    crate::activity::diagnostic(crate::activity::Category::Sync, "A received change failed verification", error);
                    UNVERIFIED_CHANGE.to_owned()
                }
            })?;
        IncomingStore::persist_batch(db, &batch).map_err(storage_error)?;
        if let Some(size) = queued {
            locked_sync::note_queued(db, &operation.mutation_id, size).map_err(storage_error)?;
        }
        Ok(())
    }
}

/// True for a change at or below the received head that is acknowledged without storing it:
/// the same change again, or an older one this PC no longer holds (below a checkpoint or a
/// compacted floor). It could not apply anyway: the chain check accepts only head + 1. Another
/// change at a place this PC still holds is a fork and is refused.
fn old_resend(db: &Connection, id: &str, operation: &ChangeRecord, head: &(u64, String)) -> Result<bool> {
    if operation.sequence == 0 || operation.sequence > head.0 {
        return Ok(false);
    }
    let held: Option<String> = if operation.sequence == head.0 {
        Some(head.1.clone())
    } else {
        db.query_row(
            "SELECT hash FROM sync_operations WHERE vault_id = ?1 AND device_id = ?2 AND sequence = ?3",
            params![id, operation.device_id, integer(operation.sequence)?],
            |r| r.get(0),
        )
        .optional()
        .map_err(storage_error)?
    };
    match held {
        Some(hash) if hash == operation.hash => Ok(true),
        Some(_) => Err(FORKED_CHANGE.into()),
        None => {
            crate::activity::global().record_coalesced(
                crate::activity::Level::Info,
                crate::activity::Category::Sync,
                "An older change was sent again. It is already part of this PC's history".to_owned(),
                Duration::from_secs(15 * 60),
            );
            Ok(true)
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn receive_batch<R: Read, W: Write>(
    channel: &mut EncryptedSyncChannel<R, W>,
    store: Store<'_>,
    membership: &VerifiedMembership,
    key: &[u8],
    local: &str,
    peer: &str,
    tracker: &SyncTracker,
) -> Result<usize> {
    tracker.set_phase(Phase::Receiving);
    let encoded = store.db(&membership.vault_id, &membership.head, |db| {
        initialize_received(db)?;
        progress(db, &membership.vault_id)?
            .encode()
            .map_err(storage_error)
    })?;
    channel.send(&encoded).map_err(network_error)?;
    let count = channel.receive().map_err(network_error)?;
    let count: usize = refuse_on(
        std::str::from_utf8(&count).map_err(storage_error).and_then(|count| count.parse().map_err(storage_error)),
        channel,
        crate::refusal::PROTOCOL,
    )?;
    if count > MAX_BATCH_OPERATIONS {
        channel.refuse(crate::refusal::PROTOCOL);
        return Err("Sync batch too large".into());
    }
    tracker.incoming_announced(count as u64);
    for _ in 0..count {
        let frame = channel.receive().map_err(network_error)?;
        let operation = refuse_on(operation_from_wire(&frame), channel, crate::refusal::PROTOCOL)?;
        if let Err(error) = store_received_in(store, membership, &operation) {
            // M12: a change this PC refuses is told to the sender; a problem on this PC is not.
            if refuses_change(&error) {
                channel.refuse(crate::refusal::CHANGE);
            }
            // The sender waits for this change's acknowledgement, so the session ends here; the
            // message says which device sent it and whose changes differ (M5).
            return Err(store.db(&membership.vault_id, &membership.head, |db| {
                Ok(named_refusal(db, &error, peer, &operation.device_id, local))
            }).unwrap_or(error));
        }
        // Acknowledge only after the verified operation is committed.
        channel
            .send(operation.hash.as_bytes())
            .map_err(network_error)?;
        tracker.received_one();
    }
    // A locked PC can't open changes: they apply on unlock (`merge_locked`).
    if let (true, Store::Vault(state)) = (count > 0, store) {
        tracker.set_phase(Phase::Applying);
        with_vault(state, &membership.vault_id, &membership.head, |vault| {
            apply_waiting(vault, &membership.vault_id, key)
        })?;
    }
    Ok(count)
}

/// The name a paired device gave itself, for messages; "a paired device" when it has none yet.
pub(crate) fn device_name(db: &Connection, device_id: &str) -> String {
    db.query_row("SELECT member_json FROM sync_memberships WHERE device_id = ?1", [device_id], |row| row.get::<_, String>(0))
        .optional()
        .ok()
        .flatten()
        .and_then(|json| serde_json::from_str::<SnapshotMember>(&json).ok())
        .map(|member| member.display_name)
        .filter(|name| !name.trim().is_empty() && name != "Paired device")
        .unwrap_or_else(|| "a paired device".to_owned())
}

/// `text` with its first letter in upper case, for a device name that starts a sentence.
fn sentence_start(text: &str) -> String {
    let mut chars = text.chars();
    chars.next().map_or_else(String::new, |first| first.to_uppercase().chain(chars).collect())
}

/// "this PC" for the local device, otherwise its name.
fn author_label(db: &Connection, author: &str, local_id: &str) -> String {
    if author == local_id { "this PC".to_owned() } else { device_name(db, author) }
}

/// The message for a change refused from `peer` (M5), naming the devices so the user can tell
/// which device's data differs. Any other error passes through unchanged.
fn named_refusal(db: &Connection, error: &str, peer: &str, author: &str, local_id: &str) -> String {
    let sender = sentence_start(&device_name(db, peer));
    match error {
        FORKED_CHANGE => format!("{sender}'s copy of the changes from {} doesn't match this PC's. Wi-Fi sync with it stops at that change.",
            author_label(db, author, local_id)),
        LOST_CHANGE => format!("{sender} sent changes from {}, which this PC marked as lost. Wi-Fi sync with it stops at that change.",
            device_name(db, author)),
        _ => error.to_owned(),
    }
}

/// Checks a peer's progress report and saves it. `live`: the report came in a Wi-Fi session now.
///
/// H2 (shared rule with Android): a live report whose received head for an author is lower than
/// the one saved, with a hash that matches where this PC still holds that change, means the peer
/// lost ground (it set a change aside, or restored older data). It is accepted, logged and saved,
/// and the changes it lacks are sent again from the lower head. A different hash at the same
/// sequence is still refused. A Google Drive `p.` file can be older than a report this PC already
/// got over Wi-Fi, so a lower head from Drive is still refused there (the file is skipped).
///
/// M5: in a live report, a head that does not match this PC's copy of an author's chain (a fork,
/// for instance after one device's data was copied back from an old backup) no longer ends the
/// session. That author is returned, the caller sends none of its changes to this peer (the peer
/// would refuse them), and the author is left out of what is saved for this peer, so history
/// cleanup keeps waiting for it. Every other author keeps syncing. A Drive report still fails.
fn validate_peer_progress(
    db: &mut Connection,
    id: &str,
    local_id: &str,
    peer: &str,
    progress: &SyncProgress,
    live: bool,
) -> Result<std::collections::BTreeSet<String>> {
    progress.validate().map_err(storage_error)?;
    let tx = db.transaction().map_err(storage_error)?;
    let mut forked = std::collections::BTreeSet::new();
    for (author, (seq, hash)) in progress.received.iter().chain(&progress.applied) {
        let known: Option<String> = if *seq == 0 {
            Some(GENESIS_HASH.into())
        } else {
            tx.query_row("SELECT hash FROM sync_operations WHERE vault_id = ?1 AND device_id = ?2 AND sequence = ?3", params![id, author, integer(*seq)?], |r| r.get(0)).optional().map_err(storage_error)?
        };
        // A missing own change is unknown only above this PC's head: below it, history
        // compaction may have deleted it after every member applied it.
        let unknown_own = author == local_id
            && known.is_none()
            && *seq > local_head(&tx, id, local_id)?;
        if known.as_ref().is_some_and(|known| known != hash) || unknown_own {
            if !live {
                return Err(CONFLICTING_HEAD.into());
            }
            forked.insert(author.clone());
        }
    }
    for author in &forked {
        let message = if author == local_id {
            format!("{} holds newer changes from this PC than this PC has. This PC's data may have been copied back from an old backup. This PC's changes aren't sent to it",
                sentence_start(&device_name(&tx, peer)))
        } else {
            format!("{}'s copy of the changes from {} doesn't match this PC's. Those changes aren't sent to it, and everything else keeps syncing",
                sentence_start(&device_name(&tx, peer)), device_name(&tx, author))
        };
        crate::activity::global().record_coalesced(
            crate::activity::Level::Warning, crate::activity::Category::Sync, message, Duration::from_secs(6 * 60 * 60));
    }
    for (author, (seq, _)) in progress.received.iter().filter(|(author, _)| !forked.contains(*author)) {
        let old: Option<i64> = tx.query_row("SELECT sequence FROM sync_peer_acknowledgements WHERE vault_id = ?1 AND peer_device_id = ?2 AND source_device_id = ?3", params![id, peer, author], |r| r.get(0)).optional().map_err(storage_error)?;
        let sequence = integer(*seq)?;
        if let Some(old) = old.filter(|old| *old > sequence) {
            if !live {
                return Err(PROGRESS_BACKWARD.into());
            }
            crate::activity::global().record_coalesced(
                crate::activity::Level::Warning,
                crate::activity::Category::Sync,
                format!("{} now has {} fewer changes from {} than it reported before. They are sent again",
                    sentence_start(&device_name(&tx, peer)), old - sequence, author_label(&tx, author, local_id)),
                Duration::from_secs(15 * 60),
            );
        }
        tx.execute("INSERT INTO sync_peer_acknowledgements (vault_id, peer_device_id, source_device_id, sequence, acknowledged_at_utc) VALUES (?1, ?2, ?3, ?4, '') ON CONFLICT(vault_id, peer_device_id, source_device_id) DO UPDATE SET sequence = excluded.sequence", params![id, peer, author, sequence]).map_err(storage_error)?;
    }
    // The whole report, for the per-device counts in the devices list (as the phone shows them).
    // Forked authors are left out: a missing author counts as nothing applied (M5).
    let mut kept = progress.clone();
    kept.received.retain(|author, _| !forked.contains(author));
    kept.applied.retain(|author, _| !forked.contains(author));
    let encoded = String::from_utf8(kept.encode().map_err(storage_error)?).map_err(storage_error)?;
    tx.execute("CREATE TABLE IF NOT EXISTS sync_peer_progress (vault_id TEXT NOT NULL, peer_device_id TEXT NOT NULL, progress_json TEXT NOT NULL, PRIMARY KEY (vault_id, peer_device_id))", [])
        .map_err(storage_error)?;
    tx.execute("INSERT INTO sync_peer_progress (vault_id, peer_device_id, progress_json) VALUES (?1, ?2, ?3) ON CONFLICT(vault_id, peer_device_id) DO UPDATE SET progress_json = excluded.progress_json",
        params![id, peer, encoded]).map_err(storage_error)?;
    tx.commit().map_err(storage_error)?;
    Ok(forked)
}

fn local_head(db: &Connection, id: &str, local_id: &str) -> Result<u64> {
    let head: Option<i64> = db
        .query_row("SELECT sequence FROM sync_device_heads WHERE vault_id = ?1 AND device_id = ?2", params![id, local_id], |r| r.get(0))
        .optional()
        .map_err(storage_error)?;
    Ok(head.map_or(0, |head| head.max(0) as u64))
}

/// Operations the peer lacks, in `(device_id, sequence)` order, bounded by count and bytes.
/// Returns the batch with each operation's wire bytes and the total number still missing.
fn pending_operations(
    db: &Connection,
    id: &str,
    frontier: &BTreeMap<String, (u64, String)>,
    max_count: usize,
    max_bytes: usize,
    relay_limit: &dyn Fn(&str) -> Option<u64>,
) -> Result<(Vec<(ChangeRecord, Vec<u8>)>, usize)> {
    let devices: Vec<String> = db
        .prepare("SELECT DISTINCT device_id FROM sync_operations WHERE vault_id = ?1 ORDER BY device_id")
        .map_err(storage_error)?
        .query_map([id], |r| r.get(0))
        .map_err(storage_error)?
        .collect::<std::result::Result<_, _>>()
        .map_err(storage_error)?;
    let mut batch = Vec::new();
    let mut bytes = 0usize;
    let mut remaining = 0usize;
    let mut full = max_count == 0;
    // A receiver rejects a change by a device that is not an active member, and that ends the
    // session. A removed device's changes go only up to its cutoff, and only to peers that take them.
    for device in devices {
        let Some(limit) = relay_limit(&device) else { continue };
        let limit = i64::try_from(limit).unwrap_or(i64::MAX);
        let after = integer(frontier.get(&device).map_or(0, |head| head.0))?;
        // Only the gap-free run right after the peer's frontier is counted and sent. Below a
        // checkpoint or a compacted floor this PC holds gaps on purpose, and a receiver refuses a
        // change that does not continue its chain. The peer gets older changes elsewhere.
        let limit = gap_free_end(db, id, &device, after)?.min(limit);
        let missing = (limit - after).max(0);
        remaining += usize::try_from(missing).map_err(storage_error)?;
        if full || missing == 0 {
            continue;
        }
        let count_limit = integer((max_count - batch.len()) as u64)?;
        let operations = read_operations(
            db,
            &format!("SELECT {OPERATION_COLUMNS} FROM sync_operations o WHERE o.vault_id = ?1 AND o.device_id = ?2 AND o.sequence > ?3 AND o.sequence <= ?5 ORDER BY o.sequence LIMIT ?4"),
            params![id, device, after, count_limit, limit],
        )?;
        for operation in operations {
            let wire = operation_wire(&operation)?;
            if wire.len() > MAX_FRAME - 16 {
                return Err(TOO_LARGE.into());
            }
            if !batch.is_empty() && bytes + wire.len() > max_bytes {
                full = true;
                break;
            }
            bytes += wire.len();
            batch.push((operation, wire));
            if batch.len() >= max_count {
                full = true;
                break;
            }
        }
    }
    Ok((batch, remaining))
}

/// The last sequence of `device`'s gap-free run that starts right after `after`; `after` when
/// this PC lacks `after + 1`. Both lookups use the unique (vault, device, sequence) index.
fn gap_free_end(db: &Connection, id: &str, device: &str, after: i64) -> Result<i64> {
    let next: bool = db
        .query_row(
            "SELECT EXISTS (SELECT 1 FROM sync_operations WHERE vault_id = ?1 AND device_id = ?2 AND sequence = ?3)",
            params![id, device, after + 1],
            |r| r.get(0),
        )
        .map_err(storage_error)?;
    if !next {
        return Ok(after);
    }
    db.query_row(
        "SELECT o.sequence FROM sync_operations o WHERE o.vault_id = ?1 AND o.device_id = ?2 AND o.sequence > ?3
           AND NOT EXISTS (SELECT 1 FROM sync_operations n
                           WHERE n.vault_id = o.vault_id AND n.device_id = o.device_id AND n.sequence = o.sequence + 1)
         ORDER BY o.sequence LIMIT 1",
        params![id, device, after],
        |r| r.get(0),
    )
    .map_err(storage_error)
}

/// The frontier one round sends after: the peer's reported head for each author, raised to what it
/// acknowledged earlier in this session. A peer on an older build that set a change aside reports
/// a lower head than it acknowledged (H2), so without this the same changes would go every round
/// until the round limit. Across sessions they still go again once, as Android does.
fn session_frontier(
    reported: &BTreeMap<String, (u64, String)>,
    acknowledged: &BTreeMap<String, (u64, String)>,
) -> BTreeMap<String, (u64, String)> {
    let mut frontier = reported.clone();
    for (author, head) in acknowledged {
        if frontier.get(author).is_none_or(|reported| reported.0 < head.0) {
            frontier.insert(author.clone(), head.clone());
        }
    }
    frontier
}

/// [crate::epoch_keys::stranded] in `store`: the transport copy reads the transport secrets it
/// holds, as the vault reads its epoch keys.
fn stranded_in(store: Store<'_>, db: &Connection, events: &[MembershipEvent], membership: &VerifiedMembership,
    local: &str) -> rusqlite::Result<bool> {
    if !store.locked() {
        return crate::epoch_keys::stranded(db, events, membership, local);
    }
    let Some(awaited) = crate::epoch_keys::awaited_epoch(events, membership, local,
        &crate::epoch_keys::package_sets(db, &membership.vault_id)?, &crate::epoch_keys::statements(db, &membership.vault_id)?)
    else { return Ok(false) };
    let newest = locked_sync::random_secrets(db, &membership.vault_id)?.keys().next_back().copied().unwrap_or(1);
    Ok(awaited > newest)
}

#[allow(clippy::too_many_arguments)]
fn send_batch<R: Read, W: Write>(
    channel: &mut EncryptedSyncChannel<R, W>,
    store: Store<'_>,
    membership: &VerifiedMembership,
    local: &str,
    peer: &str,
    tracker: &SyncTracker,
    relay_removed: bool,
    acknowledged: &mut BTreeMap<String, (u64, String)>,
) -> Result<usize> {
    let report = channel.receive().map_err(network_error)?;
    let progress = refuse_on(SyncProgress::parse(&report).map_err(storage_error), channel, crate::refusal::PROTOCOL)?;
    tracker.set_phase(Phase::Sending);
    let selected = store.db(&membership.vault_id, &membership.head, |db| {
        let forked = validate_peer_progress(db, &membership.vault_id, local, peer, &progress, true)?;
        // Waiting for new keys (H1): nothing leaves this PC until they arrive.
        let events = read_membership(db, &membership.vault_id)?;
        if stranded_in(store, db, &events, membership, local).map_err(storage_error)? {
            return Ok((Vec::new(), 0));
        }
        pending_operations(
            db,
            &membership.vault_id,
            &session_frontier(&progress.received, acknowledged),
            MAX_BATCH_OPERATIONS,
            BATCH_BYTE_BUDGET,
            &|author| match membership.members.get(author) {
                // The peer's copy of this author's chain differs: it would refuse these (M5).
                _ if forked.contains(author) => None,
                Some(member) if member.active => Some(u64::MAX),
                Some(member) if relay_removed => member.removal_cutoff.as_ref().map(|cutoff| cutoff.0),
                _ => None,
            },
        )
    });
    // M12: a report that contradicts this PC's chain is refused like a change.
    if let Err(error) = &selected {
        if refuses_change(error) {
            channel.refuse(crate::refusal::CHANGE);
        }
    }
    let (pending, remaining) = selected?;
    tracker.outgoing_remaining(remaining as u64);
    channel
        .send(pending.len().to_string().as_bytes())
        .map_err(network_error)?;
    for (operation, wire) in &pending {
        store.db(&membership.vault_id, &membership.head, |_| Ok(()))?;
        channel.send(wire).map_err(network_error)?;
        if channel.receive().map_err(network_error)? != operation.hash.as_bytes() {
            channel.refuse(crate::refusal::PROTOCOL);
            return Err("Peer did not acknowledge the saved change".into());
        }
        if acknowledged.get(&operation.device_id).is_none_or(|head| head.0 < operation.sequence) {
            acknowledged.insert(operation.device_id.clone(), (operation.sequence, operation.hash.clone()));
        }
        tracker.sent_one();
    }
    Ok(pending.len())
}

/// What one photo request brought: the photos saved, and the photos the peer lacks or sent with
/// bytes that failed the integrity check. [record_photo_skips] keeps the last two from being
/// asked from that peer again for a while (M5, M13).
#[derive(Debug, Default, PartialEq, Eq)]
struct PhotoOutcome {
    received: usize,
    lacking: Vec<String>,
    corrupt: Vec<String>,
}

/// Android `requestPhotos` counterpart: asks for missing blobs, resuming partial downloads.
/// Chunks go straight to blob files, so no vault lock is held while bytes arrive. `receipts`: the
/// peer announced `photo-receipts-v1`, so every 16 chunks this PC confirms what it holds (M11).
fn request_photos<R: Read, W: Write>(
    channel: &mut EncryptedSyncChannel<R, W>,
    blobs: &PhotoBlobs,
    missing: &[(String, u64)],
    tracker: &SyncTracker,
    receipts: bool,
) -> Result<PhotoOutcome> {
    let mut requests = Vec::with_capacity(missing.len());
    for (hash, size) in missing {
        let mut offset = blobs.partial_size(hash).map_err(storage_error)?;
        if offset > *size {
            blobs.discard_partial(hash).map_err(storage_error)?;
            offset = 0;
        }
        tracker.photo_expected(size - offset);
        requests.push(serde_json::json!({"hash": hash, "offset": offset}));
    }
    channel
        .send(&serde_json::to_vec(&requests).map_err(storage_error)?)
        .map_err(network_error)?;
    if !requests.is_empty() {
        tracker.set_phase(Phase::Receiving);
    }
    let mut outcome = PhotoOutcome::default();
    for request in &requests {
        let hash = request["hash"].as_str().unwrap_or_default();
        let offset = request["offset"].as_u64().unwrap_or_default();
        let size = channel.receive().map_err(network_error)?;
        let size: i64 = refuse_on(
            std::str::from_utf8(&size).map_err(storage_error).and_then(|size| size.parse().map_err(storage_error)),
            channel,
            crate::refusal::PROTOCOL,
        )?;
        if size == -2 {
            // The phone's copy is shorter than our partial: start over next time.
            blobs.discard_partial(hash).map_err(storage_error)?;
            continue;
        }
        if size < 0 {
            outcome.lacking.push(hash.to_owned());
            continue;
        }
        let size = size as u64;
        if !photo_blobs::valid_size(size) || offset > size {
            channel.refuse(crate::refusal::PROTOCOL);
            return Err("Invalid photo transfer".into());
        }
        let mut position = offset;
        let mut chunks = 0;
        while position < size {
            let chunk = channel.receive().map_err(network_error)?;
            let allowed = (size - position).min(photo_blobs::CHUNK_BYTES as u64) as usize;
            if chunk.is_empty() || chunk.len() > allowed {
                channel.refuse(crate::refusal::PROTOCOL);
                return Err("Invalid photo transfer".into());
            }
            blobs.append(hash, position, &chunk).map_err(storage_error)?;
            position += chunk.len() as u64;
            tracker.photo_moved(chunk.len() as u64);
            chunks += 1;
            if receipts && crate::refusal::receipt_due(chunks) {
                channel.send(&crate::refusal::receipt(position)).map_err(network_error)?;
            }
        }
        // M5: a photo whose bytes fail the check is dropped and skipped, not a failed session.
        // The sender only checks that the acknowledgement names the photo (Android `servePhotos`
        // too), so it is acknowledged like any other and the session goes on.
        let verified = blobs.finish(hash, size).is_ok();
        channel.send(hash.as_bytes()).map_err(network_error)?;
        if verified {
            outcome.received += 1;
        } else {
            let _ = blobs.discard_partial(hash);
            outcome.corrupt.push(hash.to_owned());
        }
    }
    Ok(outcome)
}

/// Photos `peer` recently lacked or sent corrupt, which are not asked from it now (M5, M13).
fn photo_skips(db: &Connection, id: &str, peer: &str, now_millis: i64) -> Result<std::collections::BTreeSet<String>> {
    db.execute_batch(PHOTO_SKIPS_SCHEMA).map_err(storage_error)?;
    db.execute("DELETE FROM sync_photo_skips WHERE until_millis <= ?1", [now_millis]).map_err(storage_error)?;
    let mut query = db.prepare("SELECT hash FROM sync_photo_skips WHERE vault_id = ?1 AND peer_device_id = ?2").map_err(storage_error)?;
    let hashes = query.query_map(params![id, peer], |row| row.get(0)).map_err(storage_error)?
        .collect::<std::result::Result<_, _>>().map_err(storage_error)?;
    Ok(hashes)
}

/// Saves what [request_photos] found, and names the device when its photo bytes were bad.
fn record_photo_skips(db: &Connection, id: &str, peer: &str, outcome: &PhotoOutcome, now_millis: i64) -> Result<()> {
    db.execute_batch(PHOTO_SKIPS_SCHEMA).map_err(storage_error)?;
    for (hashes, wait) in [(&outcome.lacking, PHOTO_LACKING_WAIT), (&outcome.corrupt, PHOTO_CORRUPT_WAIT)] {
        let until = now_millis.saturating_add(i64::try_from(wait.as_millis()).unwrap_or(i64::MAX));
        for hash in hashes {
            db.execute("INSERT INTO sync_photo_skips (vault_id, peer_device_id, hash, until_millis) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(vault_id, peer_device_id, hash) DO UPDATE SET until_millis = excluded.until_millis",
                params![id, peer, hash, until]).map_err(storage_error)?;
        }
    }
    if !outcome.corrupt.is_empty() {
        let count = outcome.corrupt.len();
        crate::activity::global().record_coalesced(
            crate::activity::Level::Warning,
            crate::activity::Category::Sync,
            format!("{count} {} from {} failed {} integrity check and {} saved. {} asked for again later",
                if count == 1 { "photo" } else { "photos" }, device_name(db, peer),
                if count == 1 { "its" } else { "their" }, if count == 1 { "wasn't" } else { "weren't" },
                if count == 1 { "It's" } else { "They're" }),
            Duration::from_secs(6 * 60 * 60),
        );
    }
    Ok(())
}

/// Android `servePhotos` counterpart: answers with each blob's size (`-1` unknown, `-2` the
/// requested offset is past our copy) and streams it from the offset in 64 KiB chunks. `receipts`:
/// the peer announced `photo-receipts-v1`, so this PC waits for its receipt every 16 chunks (M11).
fn serve_photos<R: Read, W: Write>(
    channel: &mut EncryptedSyncChannel<R, W>,
    blobs: &PhotoBlobs,
    tracker: &SyncTracker,
    receipts: bool,
) -> Result<usize> {
    let requests = channel.receive().map_err(network_error)?;
    let requests: serde_json::Value =
        refuse_on(serde_json::from_slice(&requests).map_err(storage_error), channel, crate::refusal::PROTOCOL)?;
    let requests = refuse_on(
        requests.as_array().filter(|items| items.len() <= MAX_PHOTO_REQUESTS).ok_or_else(|| "Invalid photo request".to_owned()),
        channel,
        crate::refusal::PROTOCOL,
    )?;
    let mut parsed = Vec::with_capacity(requests.len());
    for request in requests {
        // Android 2.1.1-2.1.3 release builds sent R8-renamed keys `a` and `b`.
        let hash = request["hash"]
            .as_str()
            .or_else(|| request["a"].as_str())
            .filter(|hash| photo_blobs::valid_hash(hash));
        let offset = request["offset"].as_u64().or_else(|| request["b"].as_u64());
        let (Some(hash), Some(offset)) = (hash, offset) else {
            channel.refuse(crate::refusal::PROTOCOL);
            return Err("Invalid photo request".into());
        };
        parsed.push((hash.to_owned(), offset));
    }
    if !parsed.is_empty() {
        tracker.set_phase(Phase::Sending);
    }
    let mut sent = 0;
    for (hash, offset) in parsed {
        let size = blobs.size(&hash).map_err(storage_error)?;
        let answer: i64 = match size {
            None => -1,
            Some(size) if offset > size => -2,
            Some(size) => size as i64,
        };
        channel.send(answer.to_string().as_bytes()).map_err(network_error)?;
        let Some(size) = size.filter(|size| offset <= *size) else {
            continue;
        };
        tracker.photo_expected(size - offset);
        let mut file = blobs.open_at(&hash, offset).map_err(storage_error)?;
        let mut buffer = vec![0u8; photo_blobs::CHUNK_BYTES];
        let (mut position, mut chunks) = (offset, 0);
        loop {
            let count = file.read(&mut buffer).map_err(storage_error)?;
            if count == 0 {
                break;
            }
            channel.send(&buffer[..count]).map_err(network_error)?;
            tracker.photo_moved(count as u64);
            position += count as u64;
            chunks += 1;
            if receipts && crate::refusal::receipt_due(chunks)
                && channel.receive().map_err(network_error)? != crate::refusal::receipt(position)
            {
                channel.refuse(crate::refusal::PROTOCOL);
                return Err("Photo receipt doesn't match what was sent".into());
            }
        }
        if channel.receive().map_err(network_error)? != hash.as_bytes() {
            channel.refuse(crate::refusal::PROTOCOL);
            return Err("Photo transfer was not acknowledged".into());
        }
        sent += 1;
    }
    Ok(sent)
}

/// Reads and checks a `removed1` history. Only a verified history that extends ours and removes
/// this device makes Windows leave; anything else counts as an ordinary connection failure. A
/// "Mark as lost" freeze caps the history first (L1), so the lost manager can't detach this PC. A
/// history this PC already holds comes with the packages it waits for (H1): it takes them.
fn accept_removal<R: Read, W: Write>(
    state: &ManagedState,
    frames: &mut SyncFrames<R, W>,
    stored: &[MembershipEvent],
    local_device: &str,
    freeze: Option<&crate::merge_join::LostFreeze>,
) -> String {
    let Ok(history) = frames.receive(1_000_000) else {
        return INTERRUPTED.into();
    };
    let Ok(received) = serde_json::from_slice::<Vec<MembershipEvent>>(&history) else {
        return INTERRUPTED.into();
    };
    let received = crate::merge_join::cap(freeze, received);
    let known = !received.is_empty() && received.len() <= stored.len()
        && received.iter().zip(stored).all(|(left, right)| left.hash == right.hash);
    let outcome = if known { MEMBERSHIP_UPDATED.to_owned() } else { adopt_history(state, stored, &received, local_device) };
    // A newer server also sends the key packages of the epochs this PC missed (`epoch_keys.rs`).
    if outcome == MEMBERSHIP_UPDATED
        && let Ok(frame) = frames.receive(1_000_000)
        && let Some((_, sets)) = crate::epoch_keys::parse_frame(&frame)
        && let Ok(mut app) = state.lock()
    {
        let identity = app.store.identity_store();
        if let (Some(vault), Ok(private)) = (app.unlocked.as_mut(), identity.x25519_private()) {
            if let Ok(events) = vault.stored_membership()
                && let Ok(verified) = membership::verify(&events)
            {
                let opened = crate::epoch_keys::accept_packages(vault.connection(), &events, &verified, local_device, &private, &sets);
                if known && opened.unwrap_or(0) == 0 {
                    return REJECTED.into();
                }
            }
        }
    } else if known {
        return REJECTED.into();
    }
    outcome
}

/// Acts on a signed history that is longer than ours: leaves the group when it removes this
/// device, otherwise stores the new events. Returns the sentence to show.
fn adopt_history(
    state: &ManagedState,
    stored: &[MembershipEvent],
    received: &[MembershipEvent],
    local_device: &str,
) -> String {
    let Ok(notice) = crate::membership_exit::verify_removal(stored, received, local_device) else {
        return INTERRUPTED.into();
    };
    let Ok(mut app) = state.lock() else {
        return INTERRUPTED.into();
    };
    let Some(vault) = app.unlocked.as_mut() else {
        return "Vault locked. Unlock and retry sync.".into();
    };
    // The local history must not have moved while we were reading.
    if vault.stored_membership().ok().as_deref() != Some(stored) {
        return INTERRUPTED.into();
    }
    let removal = match notice {
        crate::membership_exit::Notice::Removed(removal) => removal,
        crate::membership_exit::Notice::CatchUp(verified) => {
            let Ok(vault_id) = vault.connection().query_row(
                "SELECT vault_id FROM local_sync_settings WHERE id = 1", [], |row| row.get::<_, String>(0)) else {
                return INTERRUPTED.into();
            };
            return match persist_membership(vault.connection(), &vault_id, stored, received, &verified) {
                Ok(()) => MEMBERSHIP_UPDATED.into(),
                Err(error) => error,
            };
        }
    };
    let by = vault
        .display_name_of(&removal.issuer_device_id)
        .unwrap_or_else(|| "the managing device".to_owned());
    let at = crate::activity::now_millis() as i64;
    if vault.leave_after_removal(&by, at).is_err() {
        return storage_error("leave");
    }
    crate::activity::log(
        crate::activity::Level::Warning,
        crate::activity::Category::Pairing,
        format!("{by} removed this PC from the sync group. Items stay on this PC"),
    );
    REMOVED_NOTICE.into()
}

/// Sends the pending SPEC3 `leave1` request to each saved address in turn until the managing
/// device confirms, at most once per `min_gap_millis`. Returns the last answer, or `None` when
/// nothing was due.
pub(crate) fn deliver_leave(
    state: &ManagedState,
    min_gap_millis: i64,
) -> Result<Option<crate::membership_exit::LeaveReply>> {
    deliver_leave_with(state, min_gap_millis, connect_sync)
}

fn deliver_leave_with(
    state: &ManagedState,
    min_gap_millis: i64,
    connect: impl Fn(&str, &str) -> Result<TcpStream>,
) -> Result<Option<crate::membership_exit::LeaveReply>> {
    use crate::membership_exit::LeaveReply;
    let pending = {
        let app = state.lock().map_err(|_| "Vault state unavailable")?;
        let Some(vault) = app.unlocked.as_ref() else {
            return Ok(None);
        };
        let Some(pending) = vault.pending_leave().map_err(storage_error)? else {
            return Ok(None);
        };
        if pending.address.is_empty() || !vault.claim_leave_attempt(min_gap_millis).map_err(storage_error)? {
            return Ok(None);
        }
        pending
    };
    let mut outcome = Err(UNREACHABLE.to_owned());
    for address in pending.address.split(',').filter(|address| !address.is_empty()) {
        let reply = send_leave(state, &pending, address, &connect);
        let confirmed = matches!(reply, Ok(LeaveReply::Left));
        // Keep the most useful answer: any reply beats an unreachable address.
        if reply.is_ok() || outcome.is_err() {
            outcome = reply;
        }
        if confirmed {
            break;
        }
    }
    outcome.map(Some)
}

/// One `leave1` attempt at `address`.
fn send_leave(
    state: &ManagedState,
    pending: &crate::membership_exit::PendingLeave,
    address: &str,
    connect: &impl Fn(&str, &str) -> Result<TcpStream>,
) -> Result<crate::membership_exit::LeaveReply> {
    use crate::membership_exit::{LeaveReply, leave_frame, leave_reply};
    let stream = connect(address, &pending.request.vault_id)?;
    stream.set_read_timeout(Some(Duration::from_secs(30))).map_err(network_error)?;
    let writer = PacedWriter { stream: stream.try_clone().map_err(network_error)? };
    let mut frames = SyncFrames::new(stream, writer);
    let challenge = frames.receive(4096).map_err(|error| closed_as(error, BUSY))?;
    if challenge.len() != 32 {
        return Err("Invalid peer challenge".into());
    }
    let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(&pending.transport_secret).map_err(storage_error)?;
    mac.update(b"nuvori-lan-probe-v1");
    mac.update(&challenge);
    let frame = leave_frame(&mac.finalize().into_bytes(), &pending.request.json(), &pending.signature);
    frames.send(frame.as_bytes(), 4096).map_err(network_error)?;
    // Old phones cannot decode the frame and simply close: keep the request for later.
    let reply = frames.receive(4096).map_or(LeaveReply::Unknown, |reply| leave_reply(&reply));
    use crate::activity::{Category, Level, log};
    match reply {
        LeaveReply::Left => {
            let app = state.lock().map_err(|_| "Vault state unavailable")?;
            if let Some(vault) = app.unlocked.as_ref() {
                vault.finish_pending_leave().map_err(storage_error)?;
            }
            log(Level::Success, Category::Pairing, "The managing phone removed this PC from the group");
        }
        LeaveReply::NotManager => log(Level::Info, Category::Pairing, "The device at a saved address does not manage the group. Leave request kept"),
        LeaveReply::Busy => log(Level::Info, Category::Pairing, "The managing phone is busy. Leave request kept"),
        LeaveReply::Unknown => {}
    }
    Ok(reply)
}

/// Maps a closed connection at a step where the phone deliberately hangs up to `message`.
fn closed_as(error: WireError, message: &str) -> String {
    match &error {
        WireError::Io(io)
            if matches!(
                io.kind(),
                io::ErrorKind::UnexpectedEof
                    | io::ErrorKind::ConnectionReset
                    | io::ErrorKind::ConnectionAborted
            ) =>
        {
            message.into()
        }
        _ => network_error(error),
    }
}

fn handshake_error(error: PairingError) -> String {
    match error {
        PairingError::Wire(error) => closed_as(error, REJECTED),
        PairingError::Io(error) => closed_as(WireError::Io(error), REJECTED),
        PairingError::HelperUnavailable => {
            "The pairing helper is missing. Rebuild or reinstall Nuvori.".into()
        }
        _ => REJECTED.into(),
    }
}

/// Cloud sync shares this module's storage, verify and apply functions.
#[path = "cloud_sync.rs"]
pub(crate) mod cloud;

#[cfg(test)]
#[path = "lost_manager_tests.rs"]
mod lost_manager_tests;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_check_schedule_keeps_only_listed_intervals() {
        let db = Connection::open_in_memory().unwrap();
        assert_eq!(schedule(&db), Schedule { wifi_seconds: 60, drive_seconds: 15 });
        set_schedule(&db, Schedule { wifi_seconds: 300, drive_seconds: 0 }).unwrap();
        assert_eq!(schedule(&db), Schedule { wifi_seconds: 300, drive_seconds: 0 });
        assert!(set_schedule(&db, Schedule { wifi_seconds: 7, drive_seconds: 15 }).is_err());
        assert!(set_schedule(&db, Schedule { wifi_seconds: 60, drive_seconds: 1 }).is_err());
        assert_eq!(schedule(&db), Schedule { wifi_seconds: 300, drive_seconds: 0 }, "a refused value changes nothing");
        // A value written by a later version that this one does not offer falls back to the default.
        db.execute("UPDATE local_sync_schedule SET drive_seconds = 2", []).unwrap();
        assert_eq!(schedule(&db).drive_seconds, 15);
    }

    #[test]
    fn sync_on_open_is_on_until_turned_off_and_kept_per_pc() {
        let db = Connection::open_in_memory().unwrap();
        assert!(sync_on_open(&db), "on by default, before anything is saved");
        set_sync_on_open(&db, false).unwrap();
        assert!(!sync_on_open(&db));
        set_sync_on_open(&db, true).unwrap();
        assert!(sync_on_open(&db));
        // Saving it leaves the check schedule alone.
        assert_eq!(schedule(&db), Schedule { wifi_seconds: 60, drive_seconds: 15 });
    }
    use crate::{
        AppState, change_store::ChangeStore, identity::DeviceIdentity,
        membership::MembershipAction, protocol::RecordVersion, sync::ChangeKind, vault::VaultStore,
    };
    use ed25519_dalek::{Signer, SigningKey};
    use sha2::Digest;

    pub(super) fn phone_change() -> ChangeRecord {
        let signer = SigningKey::from_bytes(&[17; 32]);
        let plaintext = serde_json::to_vec(&serde_json::json!({"group": {
            "id": "phone-folder", "name": "Phone notes", "notes": "", "folderType": "NOTE"
        }}))
        .unwrap();
        let payload = crate::payload::encrypt(
            &[4; 32],
            "group",
            "vault-a",
            "phone-change",
            "phone-folder",
            &plaintext,
        )
        .unwrap();
        ChangeRecord::create_signed_with(
            "vault-a",
            "phone",
            1,
            GENESIS_HASH,
            "phone-change",
            "group",
            "phone-folder",
            ChangeKind::Upsert,
            0,
            RecordVersion::from_entries([("phone", 1)]),
            "2026-10-02T12:00:00Z",
            payload.ciphertext,
            payload.nonce,
            |bytes| Ok::<_, ()>(signer.sign(bytes).to_bytes()),
        )
        .unwrap()
    }

    pub(super) fn signed_member(
        previous: Option<&MembershipEvent>,
        subject: &DeviceIdentity,
    ) -> MembershipEvent {
        let signer = SigningKey::from_bytes(&[17; 32]);
        let mut event = MembershipEvent {
            vault_id: "vault-a".into(),
            sequence: previous.map_or(1, |e| e.sequence + 1),
            format_version: 1,
            previous_hash: previous.map_or(GENESIS_HASH.into(), |e| e.hash.clone()),
            action: if previous.is_none() {
                MembershipAction::Genesis
            } else {
                MembershipAction::Add
            },
            issuer_device_id: "phone".into(),
            subject_device_id: subject.device_id.clone(),
            subject_public_key: subject.public_key_base64_url(),
            key_epoch: 1,
            signature: String::new(),
            hash: String::new(),
        };
        let bytes = event.signing_bytes().unwrap();
        event.signature = URL_SAFE_NO_PAD.encode(signer.sign(&bytes).to_bytes());
        let mut digest = Sha256::new();
        digest.update(&bytes);
        digest.update(event.signature.as_bytes());
        event.hash = hex::encode(digest.finalize());
        event
    }

    #[test]
    fn waiting_changes_are_found_from_the_received_marks() {
        let mut db = Connection::open_in_memory().unwrap();
        ChangeStore::initialize(&db).unwrap();
        let signer = SigningKey::from_bytes(&[17; 32]);
        let mut previous = GENESIS_HASH.to_owned();
        let mut operations = Vec::new();
        for sequence in 1..=3u64 {
            let mutation = format!("phone-change-{sequence}");
            let payload = crate::payload::encrypt(&[4; 32], "group", "vault-a", &mutation, "phone-folder", b"{}").unwrap();
            let operation = ChangeRecord::create_signed_with("vault-a", "phone", sequence, previous.as_str(), mutation.as_str(),
                "group", "phone-folder", ChangeKind::Upsert, sequence - 1, RecordVersion::from_entries([("phone", sequence)]),
                "2026-10-02T12:00:00Z", payload.ciphertext, payload.nonce, |bytes| Ok::<_, ()>(signer.sign(bytes).to_bytes()))
                .unwrap();
            previous = operation.hash.clone();
            operations.push(operation);
        }
        let key = signer.verifying_key().to_bytes();
        let verifier = IncomingVerifier::new("vault-a", "phone", key, 0, GENESIS_HASH).unwrap();
        IncomingStore::persist_batch(&mut db, &verifier.verify_batch(operations.clone()).unwrap()).unwrap();
        db.execute(
            "INSERT INTO sync_applied_operations (mutation_id, change_hash, outcome, applied_at_utc) VALUES ('phone-change-1', ?1, 'applied', 'now')",
            [&operations[0].hash],
        )
        .unwrap();

        let ids: Vec<String> = waiting(&db, "vault-a").unwrap().into_iter().map(|operation| operation.mutation_id).collect();
        assert_eq!(ids, ["phone-change-2", "phone-change-3"], "only unapplied changes, in chain order");
        assert!(waiting(&db, "vault-b").unwrap().is_empty(), "another group's changes never wait here");
        let heads = progress(&db, "vault-a").unwrap();
        assert_eq!(heads.received["phone"], (3, operations[2].hash.clone()));
        assert_eq!(heads.applied["phone"], (1, operations[0].hash.clone()), "applied stops before the first waiting change");
        db.execute_batch(SET_ASIDE_SCHEMA).unwrap();
        db.execute("INSERT INTO sync_set_aside_operations (mutation_id) VALUES ('phone-change-1'), ('phone-change-2')", []).unwrap();
        assert_eq!(set_aside_count(&db, "vault-a"), 1, "an applied change no longer counts as set aside");

        // The plan starts from the received marks, so a long history is never read in full.
        let plan: String = db
            .query_row(&format!("EXPLAIN QUERY PLAN SELECT o.mutation_id FROM {UNAPPLIED_RECEIVED} AND o.vault_id = 'vault-a'"), [], |row| row.get(3))
            .unwrap();
        assert!(plan.starts_with("SCAN r"), "{plan}");
    }

    #[test]
    fn staging_marker_and_operation_roll_back_together() {
        let mut db = Connection::open_in_memory().unwrap();
        ChangeStore::initialize(&db).unwrap();
        db.execute_batch("CREATE TRIGGER fail_marker BEFORE INSERT ON sync_received_operations BEGIN SELECT RAISE(ABORT, 'interrupted'); END;").unwrap();
        let operation = phone_change();
        let key = SigningKey::from_bytes(&[17; 32]).verifying_key().to_bytes();
        let verifier = IncomingVerifier::new("vault-a", "phone", key, 0, GENESIS_HASH).unwrap();
        let batch = verifier.verify_batch(vec![operation.clone()]).unwrap();
        assert!(IncomingStore::persist_batch(&mut db, &batch).is_err());
        assert_eq!(
            db.query_row("SELECT count(*) FROM sync_operations", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            0
        );
        db.execute_batch("DROP TRIGGER fail_marker;").unwrap();
        IncomingStore::persist_batch(&mut db, &batch).unwrap();
        let heads = progress(&db, "vault-a").unwrap();
        assert_eq!(heads.received["phone"], (1, operation.hash.clone()));
        assert_eq!(heads.applied["phone"], (0, GENESIS_HASH.into()));
        // A consistent report of a different chain: the same position, another hash.
        let forged = SyncProgress {
            received: BTreeMap::from([("phone".into(), (1, "a".repeat(64)))]),
            applied: BTreeMap::from([("phone".into(), (1, "a".repeat(64)))]),
        };
        // Live: the forked author is skipped for this peer instead of ending the session (M5).
        assert_eq!(validate_peer_progress(&mut db, "vault-a", "phone", "pc", &forged, true).unwrap(),
            std::collections::BTreeSet::from(["phone".to_owned()]));
        assert!(validate_peer_progress(&mut db, "vault-a", "phone", "pc", &forged, false).is_err(), "a Drive report is still refused");
    }

    #[test]
    fn manual_exchange_authenticates_both_directions_and_resumes_without_duplicates() {
        let helper = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../pairing-helper/publish/Nuvori.PairingHelper.exe");
        assert!(
            helper.is_file(),
            "Run npm run prepare:pairing before this test"
        );
        let directory =
            std::env::temp_dir().join(format!("nuvori-lan-test-{}", uuid::Uuid::new_v4()));
        let store = VaultStore::new(&directory);
        let mut vault = store.create("synthetic-test-password").unwrap();
        let local = store.identity_store().get_or_create().unwrap();
        let phone_key = SigningKey::from_bytes(&[17; 32]);
        let phone = DeviceIdentity {
            device_id: "phone".into(),
            public_key: phone_key.verifying_key().to_bytes(),
        };
        let first = signed_member(None, &phone);
        let second = signed_member(Some(&first), &local);
        let events = vec![first, second];
        let db = vault.connection();
        db.execute(
            "UPDATE local_sync_settings SET vault_id = 'vault-a' WHERE id = 1",
            [],
        )
        .unwrap();
        db.execute("INSERT INTO sync_group_state (vault_id, content_key, transport_secret) VALUES ('vault-a', ?1, ?2)", params![&[4u8; 32], &[5u8; 32]]).unwrap();
        for event in &events {
            db.execute("INSERT INTO sync_membership_events (vault_id, sequence, event_json) VALUES ('vault-a', ?1, ?2)", params![integer(event.sequence).unwrap(), serde_json::to_string(event).unwrap()]).unwrap();
        }
        vault
            .save_note(None, "Windows note", "Offline Windows edit", Some(vec![]))
            .unwrap();
        let state = std::sync::Arc::new(std::sync::Mutex::new(AppState {
            store,
            unlocked: Some(vault),
            locked: None,
        }));
        let phone_operation = phone_change();
        let mut acknowledged = None;
        for pass in 0..3 {
            let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let endpoint = listener.local_addr().unwrap();
            let server_helper = helper.clone();
            let server_events = events.clone();
            let server_phone = phone.clone();
            let server_local = local.clone();
            let server_change = phone_operation.clone();
            let phone_key = phone_key.clone();
            let server = std::thread::spawn(move || {
                let (stream, _) = listener.accept().unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(10)))
                    .unwrap();
                let mut frames = SyncFrames::new(stream.try_clone().unwrap(), stream);
                let challenge = [9u8; 32];
                frames.send(&challenge, 4096).unwrap();
                let proof = URL_SAFE_NO_PAD
                    .decode(frames.receive(4096).unwrap())
                    .unwrap();
                let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(&[5; 32]).unwrap();
                mac.update(b"nuvori-lan-probe-v1");
                mac.update(&challenge);
                mac.verify_slice(&proof).unwrap();
                frames.send(b"ok", 4096).unwrap();
                let session = pairing::handshake(
                    &mut frames,
                    &server_helper,
                    &server_phone,
                    &URL_SAFE_NO_PAD.encode([5; 32]),
                    &URL_SAFE_NO_PAD.encode(challenge),
                    "vault-a",
                    true,
                    Some(&server_local),
                )
                .unwrap();
                let mut channel = EncryptedSyncChannel::new(frames, &session.key, true).unwrap();
                channel
                    .send(&serde_json::to_vec(&server_events).unwrap())
                    .unwrap();
                let _: Vec<MembershipEvent> =
                    serde_json::from_slice(&channel.receive().unwrap()).unwrap();
                let proof =
                    identity_proof(&session.key, "vault-a", "phone", &server_local.device_id)
                        .unwrap();
                channel.send(&phone_key.sign(&proof).to_bytes()).unwrap();
                let signature: [u8; 64] = channel.receive().unwrap().try_into().unwrap();
                assert!(verify_signature(
                    &server_local.public_key,
                    &identity_proof(&session.key, "vault-a", &server_local.device_id, "phone")
                        .unwrap(),
                    &signature
                ));
                // Both announce epoch-keys-v1: one key frame each way, as Android sends it.
                channel.send(&crate::epoch_keys::encode_frame(None, &[])).unwrap();
                let (statement, _) = crate::epoch_keys::parse_frame(&channel.receive().unwrap()).unwrap();
                assert_eq!(statement.unwrap().device_id, server_local.device_id);
                let change = server_change;
                let mut received_local: Option<ChangeRecord> = acknowledged;
                loop {
                    let progress = SyncProgress::parse(&channel.receive().unwrap()).unwrap();
                    let send = progress.received.get("phone").map(|h| h.0).unwrap_or(0) == 0;
                    channel.send(if send { b"1" } else { b"0" }).unwrap();
                    if send {
                        channel.send(&operation_wire(&change).unwrap()).unwrap();
                        if pass == 0 {
                            return received_local;
                        }
                        assert_eq!(channel.receive().unwrap(), change.hash.as_bytes());
                    }
                    let mut heads = BTreeMap::from([("phone".into(), (1, change.hash.clone()))]);
                    if let Some(op) = &received_local {
                        heads.insert(
                            server_local.device_id.clone(),
                            (op.sequence, op.hash.clone()),
                        );
                    }
                    channel
                        .send(
                            &SyncProgress {
                                received: heads.clone(),
                                applied: heads,
                            }
                            .encode()
                            .unwrap(),
                        )
                        .unwrap();
                    let count: usize = std::str::from_utf8(&channel.receive().unwrap())
                        .unwrap()
                        .parse()
                        .unwrap();
                    for _ in 0..count {
                        let op = operation_from_wire(&channel.receive().unwrap()).unwrap();
                        let verifier = IncomingVerifier::new(
                            "vault-a",
                            &server_local.device_id,
                            server_local.public_key,
                            0,
                            GENESIS_HASH,
                        )
                        .unwrap();
                        verifier.verify_batch(vec![op.clone()]).unwrap();
                        let payload = crate::payload::decrypt(&[4; 32], &op).unwrap();
                        let payload: serde_json::Value = serde_json::from_slice(&payload).unwrap();
                        assert_eq!(payload["entry"]["title"], "Windows note");
                        channel.send(op.hash.as_bytes()).unwrap();
                        received_local = Some(op);
                    }
                    if !send && count == 0 {
                        break;
                    }
                }
                assert_eq!(channel.receive().unwrap(), b"[]");
                channel.send(b"[]").unwrap();
                received_local
            });
            let result = exchange(&state, &helper, &SyncTracker::default(), |_| {
                TcpStream::connect(endpoint).map_err(network_error)
            })
            .map(|(report, complete)| {
                assert!(complete);
                report
            });
            if pass == 0 {
                assert!(result.is_err());
            } else {
                let report = result.unwrap();
                assert_eq!(report.sent, if pass == 1 { 1 } else { 0 });
                assert_eq!(report.received, 0);
                assert_eq!(report.waiting_to_apply, 0);
            }
            acknowledged = server.join().unwrap();
        }
        {
            let mut app = state.lock().unwrap();
            let vault = app.unlocked.as_mut().unwrap();
            assert_eq!(vault.list_groups().unwrap()[0].name, "Phone notes");
            assert_eq!(vault.list_notes().unwrap().len(), 1);
            assert!(!status(vault).unwrap().last_sync.is_empty());
            configure(vault, "192.168.1.24", true).unwrap();
            assert_eq!(configuration(vault).unwrap(), ("192.168.1.24".into(), true));
            assert!(configure(vault, "8.8.8.8", true).is_err());
            configure(vault, "192.168.1.24", false).unwrap();
            assert!(!status(vault).unwrap().automatic);
            vault.stop_sharing().unwrap();
            assert_eq!(configuration(vault).unwrap(), (String::new(), true));
            assert_eq!(vault.list_groups().unwrap()[0].name, "Phone notes");
        }
        drop(state);
        std::fs::remove_dir_all(directory).unwrap();
    }
    fn phone_group_change(sequence: u64, previous: &str) -> ChangeRecord {
        let signer = SigningKey::from_bytes(&[17; 32]);
        let id = format!("phone-folder-{sequence}");
        let mutation = format!("phone-change-{sequence}");
        let plaintext = serde_json::to_vec(&serde_json::json!({"group": {
            "id": id, "name": format!("Phone folder {sequence}"), "notes": "", "folderType": ""
        }}))
        .unwrap();
        let payload =
            crate::payload::encrypt(&[4; 32], "group", "vault-a", &mutation, &id, &plaintext)
                .unwrap();
        ChangeRecord::create_signed_with(
            "vault-a",
            "phone",
            sequence,
            previous,
            mutation,
            "group",
            id,
            ChangeKind::Upsert,
            0,
            RecordVersion::from_entries([("phone", 1)]),
            "2026-10-02T12:00:00Z",
            payload.ciphertext,
            payload.nonce,
            |bytes| Ok::<_, ()>(signer.sign(bytes).to_bytes()),
        )
        .unwrap()
    }

    fn phone_chain(count: u64) -> Vec<ChangeRecord> {
        let mut previous = GENESIS_HASH.to_owned();
        (1..=count)
            .map(|sequence| {
                let change = phone_group_change(sequence, &previous);
                previous = change.hash.clone();
                change
            })
            .collect()
    }

    pub(super) struct Synthetic {
        pub(super) directory: std::path::PathBuf,
        pub(super) state: ManagedState,
        pub(super) local: DeviceIdentity,
        pub(super) membership: VerifiedMembership,
    }

    pub(super) fn synthetic_vault(local_notes: usize) -> Synthetic {
        let directory =
            std::env::temp_dir().join(format!("nuvori-lan-test-{}", uuid::Uuid::new_v4()));
        let store = VaultStore::new(&directory);
        let mut vault = store.create("synthetic-test-password").unwrap();
        let local = store.identity_store().get_or_create().unwrap();
        let phone = DeviceIdentity {
            device_id: "phone".into(),
            public_key: SigningKey::from_bytes(&[17; 32]).verifying_key().to_bytes(),
        };
        let first = signed_member(None, &phone);
        let second = signed_member(Some(&first), &local);
        let events = vec![first, second];
        let db = vault.connection();
        db.execute("UPDATE local_sync_settings SET vault_id = 'vault-a' WHERE id = 1", [])
            .unwrap();
        db.execute("INSERT INTO sync_group_state (vault_id, content_key, transport_secret) VALUES ('vault-a', ?1, ?2)", params![&[4u8; 32], &[5u8; 32]]).unwrap();
        for event in &events {
            db.execute("INSERT INTO sync_membership_events (vault_id, sequence, event_json) VALUES ('vault-a', ?1, ?2)", params![integer(event.sequence).unwrap(), serde_json::to_string(event).unwrap()]).unwrap();
        }
        for index in 0..local_notes {
            vault
                .save_note(None, &format!("Note {index}"), "Body", Some(vec![]))
                .unwrap();
        }
        Synthetic {
            directory,
            state: std::sync::Arc::new(std::sync::Mutex::new(AppState {
                store,
                unlocked: Some(vault),
                locked: None,
            })),
            local,
            membership: membership::verify(&events).unwrap(),
        }
    }

    /// What the scripted phone observed in one session.
    struct PhoneSession {
        received: Vec<ChangeRecord>,
        reported_phone_heads: Vec<u64>,
        batch_sizes: Vec<usize>,
    }

    /// Plays Android's server side of `LanSyncExchange.run` after authentication. With
    /// `cut_after`, the phone hangs up right after sending that many operations.
    fn scripted_phone(
        listener: std::net::TcpListener,
        ops: Vec<ChangeRecord>,
        mut received: Vec<ChangeRecord>,
        local_id: String,
        cut_after: Option<usize>,
    ) -> std::thread::JoinHandle<PhoneSession> {
        std::thread::spawn(move || {
            let (stream, _) = listener.accept().unwrap();
            stream.set_read_timeout(Some(Duration::from_secs(20))).unwrap();
            let frames = SyncFrames::new(stream.try_clone().unwrap(), stream);
            let mut channel = EncryptedSyncChannel::new(frames, &[8; 32], true).unwrap();
            let mut session = PhoneSession {
                received: Vec::new(),
                reported_phone_heads: Vec::new(),
                batch_sizes: Vec::new(),
            };
            let mut sent_total = 0;
            for _ in 0..MAX_ROUNDS {
                let progress = SyncProgress::parse(&channel.receive().unwrap()).unwrap();
                let head = progress.received.get("phone").map_or(0, |h| h.0);
                session.reported_phone_heads.push(head);
                let pending: Vec<_> = ops
                    .iter()
                    .filter(|op| op.sequence > head)
                    .take(100)
                    .collect();
                channel.send(pending.len().to_string().as_bytes()).unwrap();
                for op in &pending {
                    channel.send(&operation_wire(op).unwrap()).unwrap();
                    sent_total += 1;
                    if cut_after == Some(sent_total) {
                        session.received = received;
                        return session;
                    }
                    assert_eq!(channel.receive().unwrap(), op.hash.as_bytes());
                }
                let last = ops.last().unwrap();
                let mut heads = BTreeMap::from([("phone".into(), (last.sequence, last.hash.clone()))]);
                if let Some(op) = received.last() {
                    heads.insert(local_id.clone(), (op.sequence, op.hash.clone()));
                }
                channel
                    .send(&SyncProgress { received: heads.clone(), applied: heads }.encode().unwrap())
                    .unwrap();
                let count: usize = std::str::from_utf8(&channel.receive().unwrap())
                    .unwrap()
                    .parse()
                    .unwrap();
                assert!(count <= 100, "Android rejects batches above 100");
                session.batch_sizes.push(count);
                for _ in 0..count {
                    let op = operation_from_wire(&channel.receive().unwrap()).unwrap();
                    assert_eq!(op.sequence, received.last().map_or(0, |o| o.sequence) + 1);
                    channel.send(op.hash.as_bytes()).unwrap();
                    received.push(op);
                }
                if pending.is_empty() && count == 0 {
                    break;
                }
            }
            session.received = received;
            session
        })
    }

    fn windows_rounds(
        synthetic: &Synthetic,
        address: std::net::SocketAddr,
        tracker: &SyncTracker,
    ) -> Result<(SyncReport, bool)> {
        let stream = TcpStream::connect(address).unwrap();
        stream.set_read_timeout(Some(Duration::from_secs(20))).unwrap();
        let frames = SyncFrames::new(stream.try_clone().unwrap(), stream);
        let mut channel = EncryptedSyncChannel::new(frames, &[8; 32], false).unwrap();
        exchange_rounds(
            &mut channel,
            &synthetic.state,
            &synthetic.membership,
            &[4; 32],
            &synthetic.local.device_id,
            "phone",
            tracker,
        )
    }

    #[test]
    fn interrupted_pagination_commits_received_batches_and_resumes_from_frontier() {
        let synthetic = synthetic_vault(120);
        let ops = phone_chain(150);
        let tracker = SyncTracker::default();

        // Session 1: one full batch each way, then the phone drops mid-way through batch two.
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let phone = scripted_phone(listener, ops.clone(), Vec::new(), synthetic.local.device_id.clone(), Some(120));
        tracker.begin();
        let first = windows_rounds(&synthetic, address, &tracker);
        let first_session = phone.join().unwrap();
        assert!(first.is_err());
        assert_eq!(first_session.batch_sizes, vec![100]);
        assert_eq!(first_session.received.len(), 100);
        {
            let mut app = synthetic.state.lock().unwrap();
            let db = app.unlocked.as_mut().unwrap().connection();
            let stored: i64 = db
                .query_row("SELECT count(*) FROM sync_operations WHERE device_id = 'phone'", [], |r| r.get(0))
                .unwrap();
            assert_eq!(stored, 120, "every operation received before the cut is committed");
        }
        let (_, done, total) = tracker.progress();
        assert!(done >= 219 && total >= done, "{done}/{total}");

        // Session 2 resumes from the saved frontier without duplicates in either direction.
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let phone = scripted_phone(listener, ops.clone(), first_session.received, synthetic.local.device_id.clone(), None);
        let (report, complete) = windows_rounds(&synthetic, address, &tracker).unwrap();
        let second_session = phone.join().unwrap();
        assert!(complete);
        assert_eq!(second_session.reported_phone_heads[0], 120);
        assert_eq!(report.received, 30);
        assert_eq!(report.sent, 20);
        assert_eq!(second_session.received.len(), 120);
        let mut app = synthetic.state.lock().unwrap();
        let vault = app.unlocked.as_mut().unwrap();
        let groups = vault.list_groups().unwrap();
        assert_eq!(groups.len(), 150);
        assert_eq!(
            groups.iter().map(|g| &g.id).collect::<std::collections::BTreeSet<_>>().len(),
            150
        );
        assert_eq!(waiting(vault.connection(), "vault-a").unwrap().len(), 0);
        drop(app);
        drop(synthetic.state);
        std::fs::remove_dir_all(synthetic.directory).unwrap();
    }

    #[test]
    fn outgoing_batches_respect_count_and_byte_budget() {
        let synthetic = synthetic_vault(5);
        let mut app = synthetic.state.lock().unwrap();
        let db = app.unlocked.as_mut().unwrap().connection();
        let frontier = BTreeMap::new();
        let (all, remaining) = pending_operations(db, "vault-a", &frontier, 100, usize::MAX, &|_| Some(u64::MAX)).unwrap();
        assert_eq!((all.len(), remaining), (5, 5));
        let two = all[0].1.len() + all[1].1.len();
        let (budgeted, remaining) = pending_operations(db, "vault-a", &frontier, 100, two, &|_| Some(u64::MAX)).unwrap();
        assert_eq!((budgeted.len(), remaining), (2, 5));
        let (minimum, _) = pending_operations(db, "vault-a", &frontier, 100, 1, &|_| Some(u64::MAX)).unwrap();
        assert_eq!(minimum.len(), 1, "a batch always carries at least one change");
        let (counted, _) = pending_operations(db, "vault-a", &frontier, 3, usize::MAX, &|_| Some(u64::MAX)).unwrap();
        assert_eq!(counted.len(), 3);
        let after_two = BTreeMap::from([(
            synthetic.local.device_id.clone(),
            (2, all[1].0.hash.clone()),
        )]);
        let (rest, remaining) = pending_operations(db, "vault-a", &after_two, 100, usize::MAX, &|_| Some(u64::MAX)).unwrap();
        assert_eq!(remaining, 3);
        assert_eq!(rest.iter().map(|(op, _)| op.sequence).collect::<Vec<_>>(), vec![3, 4, 5]);
        // Changes of a device that is no longer an active member are never offered: the peer
        // would reject them and end the session.
        let (none, remaining) = pending_operations(db, "vault-a", &frontier, 100, usize::MAX, &|_| None).unwrap();
        assert_eq!((none.len(), remaining), (0, 0));
        drop(app);
        drop(synthetic.state);
        std::fs::remove_dir_all(synthetic.directory).unwrap();
    }

    #[test]
    fn outgoing_batches_stop_at_a_gap_in_held_history() {
        let synthetic = synthetic_vault(6);
        let mut app = synthetic.state.lock().unwrap();
        let db = app.unlocked.as_mut().unwrap().connection();
        let author = synthetic.local.device_id.clone();
        let all: Vec<ChangeRecord> = pending_operations(db, "vault-a", &BTreeMap::new(), 100, usize::MAX, &|_| Some(u64::MAX))
            .unwrap().0.into_iter().map(|(op, _)| op).collect();
        // Change 3 is gone, as below a checkpoint or a compacted floor.
        db.execute_batch("PRAGMA foreign_keys = OFF").unwrap();
        db.execute("DELETE FROM sync_operations WHERE device_id = ?1 AND sequence = 3", [&author]).unwrap();
        let (first, remaining) = pending_operations(db, "vault-a", &BTreeMap::new(), 100, usize::MAX, &|_| Some(u64::MAX)).unwrap();
        assert_eq!(first.iter().map(|(op, _)| op.sequence).collect::<Vec<_>>(), vec![1, 2]);
        assert_eq!(remaining, 2, "only the gap-free run counts");
        let at_two = BTreeMap::from([(author.clone(), (2, all[1].hash.clone()))]);
        let (none, remaining) = pending_operations(db, "vault-a", &at_two, 100, usize::MAX, &|_| Some(u64::MAX)).unwrap();
        assert_eq!((none.len(), remaining), (0, 0), "a peer below the gap gets nothing of that author from here");
        let at_three = BTreeMap::from([(author.clone(), (3, all[2].hash.clone()))]);
        let (rest, remaining) = pending_operations(db, "vault-a", &at_three, 100, usize::MAX, &|_| Some(u64::MAX)).unwrap();
        assert_eq!(rest.iter().map(|(op, _)| op.sequence).collect::<Vec<_>>(), vec![4, 5, 6]);
        assert_eq!(remaining, 3);
        let (capped, _) = pending_operations(db, "vault-a", &at_three, 100, usize::MAX, &|_| Some(5)).unwrap();
        assert_eq!(capped.iter().map(|(op, _)| op.sequence).collect::<Vec<_>>(), vec![4, 5], "a removal cutoff still applies");

        // Resends at or below the received head.
        let head = (6, all[5].hash.clone());
        assert!(old_resend(db, "vault-a", &all[5], &head).unwrap(), "the head again");
        assert!(old_resend(db, "vault-a", &all[0], &head).unwrap(), "a held older change again");
        assert!(old_resend(db, "vault-a", &all[2], &head).unwrap(), "an older change this PC no longer holds");
        let mut fork = all[1].clone();
        fork.hash = "f".repeat(64);
        assert!(old_resend(db, "vault-a", &fork, &head).is_err(), "another change at a held place is a fork");
        let mut next = all[5].clone();
        next.sequence = 7;
        assert!(!old_resend(db, "vault-a", &next, &head).unwrap(), "head + 1 goes to the chain check");

        // A peer may report applying an own change this PC no longer holds (compacted); one above
        // this PC's head is still refused.
        let report = |sequence: u64, hash: &str| crate::progress::SyncProgress {
            received: BTreeMap::from([(author.clone(), (sequence, hash.to_owned()))]),
            applied: BTreeMap::from([(author.clone(), (sequence, hash.to_owned()))]),
        };
        validate_peer_progress(db, "vault-a", &author, "phone", &report(3, &all[2].hash), true).unwrap();
        assert_eq!(validate_peer_progress(db, "vault-a", &author, "phone", &report(7, &"e".repeat(64)), true).unwrap(),
            std::collections::BTreeSet::from([author.clone()]), "this PC's own chain is not sent to that peer");
        assert!(validate_peer_progress(db, "vault-a", &author, "phone", &report(7, &"e".repeat(64)), false).is_err());
        drop(app);
        drop(synthetic.state);
        std::fs::remove_dir_all(synthetic.directory).unwrap();
    }

    /// M3: one change that fails in an unexpected way (here a database rule) is set aside and the
    /// others still apply. It used to stop every change after it and end the session. It applies
    /// once the cause is gone. H5: `apply_received` (unlock, start of a pass) applies what waits.
    #[test]
    fn an_unexpected_apply_error_sets_one_change_aside_and_the_rest_apply() {
        let synthetic = synthetic_vault(0);
        let version = RecordVersion::from_entries([("phone", 1)]);
        let mut previous = GENESIS_HASH.to_owned();
        let mut chain = Vec::new();
        for id in ["login-a", "login-b", "login-c"] {
            let change = phone_op(chain.len() as u64 + 1, &previous, "entry", id, version.clone(), 0,
                serde_json::json!({"entry": login_entry(id, id), "groupIds": []}));
            previous = change.hash.clone();
            chain.push(change);
        }
        stage(&synthetic, &chain);
        let mut app = synthetic.state.lock().unwrap();
        let vault = app.unlocked.as_mut().unwrap();
        vault.connection().execute_batch(&format!(
            "CREATE TEMP TRIGGER refuse_b BEFORE INSERT ON main.sync_applied_operations WHEN NEW.mutation_id = '{}'
             BEGIN SELECT RAISE(ABORT, 'refused for the test'); END;", chain[1].mutation_id)).unwrap();
        apply_waiting(vault, "vault-a", &[4; 32]).expect("one bad change no longer fails the whole apply");
        let mut titles: Vec<String> = vault.list_entries().unwrap().into_iter().map(|entry| entry["title"].as_str().unwrap().to_owned()).collect();
        titles.sort();
        assert_eq!(titles, ["login-a", "login-c"]);
        let db = vault.connection();
        assert_eq!((waiting(db, "vault-a").unwrap().len(), set_aside_count(db, "vault-a")), (1, 1));
        assert_eq!(progress(db, "vault-a").unwrap().applied["phone"].0, 1, "the applied head stops before the change set aside");
        assert_eq!(progress(db, "vault-a").unwrap().received["phone"].0, 3, "it still counts as received");
        db.execute_batch("DROP TRIGGER refuse_b").unwrap();
        apply_received(vault).unwrap();
        let db = vault.connection();
        assert_eq!((waiting(db, "vault-a").unwrap().len(), set_aside_count(db, "vault-a")), (0, 0), "it applies on the next try");
        assert_eq!(vault.list_entries().unwrap().len(), 3);
        drop(app);
        drop(synthetic.state);
        std::fs::remove_dir_all(synthetic.directory).unwrap();
    }

    /// M5: a change that does not continue this PC's copy of an author's chain is a fork. It is
    /// refused, and the message names the device that sent it and whose changes differ.
    #[test]
    fn a_forked_change_is_refused_with_the_devices_named() {
        let synthetic = synthetic_vault(0);
        let version = RecordVersion::from_entries([("phone", 1)]);
        let entry = |sequence: u64, previous: &str, id: &str| phone_op(sequence, previous, "entry", id, version.clone(), 0,
            serde_json::json!({"entry": login_entry(id, "Login"), "groupIds": []}));
        let held = entry(1, GENESIS_HASH, "login-a");
        stage(&synthetic, &[held]);
        let other = entry(1, GENESIS_HASH, "login-b");
        let next = entry(2, &other.hash, "login-c");
        assert_eq!(store_received(&synthetic.state, &synthetic.membership, &other).unwrap_err(), FORKED_CHANGE, "another change at a held place");
        assert_eq!(store_received(&synthetic.state, &synthetic.membership, &next).unwrap_err(), FORKED_CHANGE, "a change after another chain");
        let mut app = synthetic.state.lock().unwrap();
        let db = app.unlocked.as_mut().unwrap().connection();
        let member = serde_json::json!({"vaultId": "vault-a", "deviceId": "phone", "displayName": "Pixel 9", "identityPublicKey": "",
            "status": "ACTIVE", "addedByDeviceId": "phone", "membershipSequence": 1, "keyEpoch": 1});
        db.execute("INSERT OR REPLACE INTO sync_memberships (vault_id, device_id, member_json) VALUES ('vault-a', 'phone', ?1)", [member.to_string()]).unwrap();
        let local = synthetic.local.device_id.clone();
        assert_eq!(named_refusal(db, FORKED_CHANGE, "phone", &local, &local),
            "Pixel 9's copy of the changes from this PC doesn't match this PC's. Wi-Fi sync with it stops at that change.");
        assert_eq!(named_refusal(db, LOST_CHANGE, "pc-2", "phone", &local),
            "A paired device sent changes from Pixel 9, which this PC marked as lost. Wi-Fi sync with it stops at that change.");
        assert_eq!(named_refusal(db, TIMED_OUT, "phone", "phone", &local), TIMED_OUT, "other errors pass through");
        drop(app);
        drop(synthetic.state);
        std::fs::remove_dir_all(synthetic.directory).unwrap();
    }

    /// M5, M13: a photo whose bytes fail the check is acknowledged, dropped and skipped instead of
    /// ending the session; a photo the peer lacks is skipped too. Neither is asked from that peer
    /// again for a while, so the next missing photos get their turn.
    #[test]
    fn a_corrupt_or_lacking_photo_is_skipped_and_the_session_goes_on() {
        let synthetic = synthetic_vault(0);
        let blobs = synthetic.state.lock().unwrap().unlocked.as_ref().unwrap().photo_blobs();
        let (bad, missing) = ("a".repeat(64), "b".repeat(64));
        let wanted = vec![(bad.clone(), 70_000), (missing.clone(), 1_000)];
        let tracker = SyncTracker::default();
        let (listener, address) = loopback_pair();
        let phone = std::thread::spawn(move || {
            let mut channel = phone_channel(&listener);
            let requests: serde_json::Value = serde_json::from_slice(&channel.receive().unwrap()).unwrap();
            assert_eq!(requests.as_array().unwrap().len(), 2);
            let garbage = vec![7u8; 70_000];
            channel.send(garbage.len().to_string().as_bytes()).unwrap();
            for chunk in garbage.chunks(photo_blobs::CHUNK_BYTES) {
                channel.send(chunk).unwrap();
            }
            let acknowledged = channel.receive().unwrap();
            channel.send(b"-1").unwrap();
            acknowledged
        });
        let outcome = request_photos(&mut windows_channel(address), &blobs, &wanted, &tracker, false).unwrap();
        assert_eq!(phone.join().unwrap(), bad.as_bytes(), "the sender gets the acknowledgement it waits for");
        assert_eq!(outcome, PhotoOutcome { received: 0, lacking: vec![missing.clone()], corrupt: vec![bad.clone()] });
        assert!(!blobs.has(&bad, 70_000) && blobs.partial_size(&bad).unwrap() == 0, "bad bytes are not kept");

        let mut app = synthetic.state.lock().unwrap();
        let db = app.unlocked.as_mut().unwrap().connection();
        let now = 1_000_000_000;
        record_photo_skips(db, "vault-a", "phone", &outcome, now).unwrap();
        let skipped = photo_skips(db, "vault-a", "phone", now).unwrap();
        assert_eq!(skipped, std::collections::BTreeSet::from([bad.clone(), missing.clone()]));
        assert!(photo_skips(db, "vault-a", "pc-2", now).unwrap().is_empty(), "another device is still asked");
        let hour = PHOTO_LACKING_WAIT.as_millis() as i64;
        assert_eq!(photo_skips(db, "vault-a", "phone", now + hour).unwrap(), std::collections::BTreeSet::from([bad]),
            "a lacking photo is asked again after an hour, a corrupt one after a day");
        drop(app);
        drop(synthetic.state);
        std::fs::remove_dir_all(synthetic.directory).unwrap();
    }

    /// M4: a kind of change this version doesn't know waits (never set aside), counts as received,
    /// and the sync status names the device and the count. The changes after it still apply.
    #[test]
    fn an_unknown_change_type_waits_for_an_update_and_is_shown_by_device() {
        let synthetic = synthetic_vault(0);
        let version = RecordVersion::from_entries([("phone", 1)]);
        let future = phone_op(1, GENESIS_HASH, "calendar_event", "event-1", version.clone(), 0, serde_json::json!({"event": {"id": "event-1"}}));
        let login = phone_op(2, &future.hash, "entry", "login-a", version, 0,
            serde_json::json!({"entry": login_entry("login-a", "After the unknown change"), "groupIds": []}));
        stage(&synthetic, &[future, login]);
        let mut app = synthetic.state.lock().unwrap();
        let vault = app.unlocked.as_mut().unwrap();
        apply_waiting(vault, "vault-a", &[4; 32]).unwrap();
        assert_eq!(vault.list_entries().unwrap().len(), 1, "later changes still apply");
        let db = vault.connection();
        assert_eq!(set_aside_count(db, "vault-a"), 0, "an unknown type is never set aside");
        assert_eq!(needs_update(db, "vault-a"), vec![("phone".to_owned(), 1)]);
        let heads = progress(db, "vault-a").unwrap();
        assert_eq!((heads.received["phone"].0, heads.applied["phone"].0), (2, 2),
            "counted as applied, so other devices don't wait on it (it stays stored here)");
        // Without its row (a kind known after an update) it holds the frontier until it applies.
        db.execute("DELETE FROM sync_needs_update_operations", []).unwrap();
        assert_eq!(progress(db, "vault-a").unwrap().applied["phone"].0, 0, "a received change that hasn't applied holds the frontier");
        // A row whose kind this version knows goes on the next pass; the unknown one comes back.
        db.execute("INSERT INTO sync_needs_update_operations (mutation_id) SELECT mutation_id FROM sync_operations
                    WHERE device_id = 'phone' AND sequence = 2", []).unwrap();
        drop(app);
        let mut app = synthetic.state.lock().unwrap();
        let vault = app.unlocked.as_mut().unwrap();
        apply_waiting(vault, "vault-a", &[4; 32]).unwrap();
        let db = vault.connection();
        assert_eq!(needs_update(db, "vault-a"), vec![("phone".to_owned(), 1)]);
        let known_rows: i64 = db.query_row("SELECT count(*) FROM sync_needs_update_operations u JOIN sync_operations o
            ON o.mutation_id = u.mutation_id WHERE o.entity_type = 'entry'", [], |row| row.get(0)).unwrap();
        assert_eq!(known_rows, 0);
        assert_eq!(progress(db, "vault-a").unwrap().applied["phone"].0, 2);
        drop(app);
        let mut app = synthetic.state.lock().unwrap();
        let status = status(app.unlocked.as_mut().unwrap()).unwrap();
        assert_eq!(status.needs_update, vec![NeedsUpdate { device_id: "phone".into(), name: "a paired device".into(), count: 1 }]);
        assert_eq!(status.waiting_to_apply, 1);
        drop(app);
        drop(synthetic.state);
        std::fs::remove_dir_all(synthetic.directory).unwrap();
    }

    /// H2 (audit R10): a peer that set a change aside reports a lower received head for this PC.
    /// Over Wi-Fi that is lost ground: accepted, saved, and the changes go again. A different hash at
    /// the same place is still refused, and an older Google Drive report is still skipped.
    #[test]
    fn a_live_peer_that_lost_ground_is_accepted_and_resent_but_a_fork_is_not() {
        let synthetic = synthetic_vault(3);
        let local = synthetic.local.device_id.clone();
        let mut app = synthetic.state.lock().unwrap();
        let db = app.unlocked.as_mut().unwrap().connection();
        let hash = |sequence: u64| -> String {
            db.query_row("SELECT hash FROM sync_operations WHERE device_id = ?1 AND sequence = ?2",
                params![local, sequence as i64], |r| r.get(0)).unwrap()
        };
        let (h1, h3) = (hash(1), hash(3));
        let report = |sequence: u64, hash: &str| SyncProgress {
            received: BTreeMap::from([(local.clone(), (sequence, hash.to_owned()))]),
            applied: BTreeMap::from([(local.clone(), (sequence, hash.to_owned()))]),
        };
        validate_peer_progress(db, "vault-a", &local, "phone", &report(3, &h3), true).expect("first report");
        for _ in 0..3 {
            validate_peer_progress(db, "vault-a", &local, "phone", &report(1, &h1), true).expect("lost ground is accepted every time");
        }
        let saved: i64 = db.query_row("SELECT sequence FROM sync_peer_acknowledgements WHERE peer_device_id = 'phone' AND source_device_id = ?1",
            [&local], |r| r.get(0)).unwrap();
        assert_eq!(saved, 1, "the lower head replaces the saved one");
        let (resend, remaining) = pending_operations(db, "vault-a", &report(1, &h1).received, 100, usize::MAX, &|_| Some(u64::MAX)).unwrap();
        assert_eq!((resend.iter().map(|(op, _)| op.sequence).collect::<Vec<_>>(), remaining), (vec![2, 3], 2), "the lost changes go again");
        // The same place with another hash is a fork: that author is not sent to this peer, and
        // nothing is saved for it (M5). A Drive report with a fork is still refused.
        assert_eq!(validate_peer_progress(db, "vault-a", &local, "phone", &report(1, &"e".repeat(64)), true).unwrap(),
            std::collections::BTreeSet::from([local.clone()]));
        let saved: i64 = db.query_row("SELECT sequence FROM sync_peer_acknowledgements WHERE peer_device_id = 'phone' AND source_device_id = ?1",
            [&local], |r| r.get(0)).unwrap();
        assert_eq!(saved, 1, "a forked head is not saved");
        let kept: String = db.query_row("SELECT progress_json FROM sync_peer_progress WHERE peer_device_id = 'phone'", [], |r| r.get(0)).unwrap();
        assert!(SyncProgress::parse(kept.as_bytes()).unwrap().applied.is_empty(), "cleanup keeps waiting for a forked author");
        assert_eq!(validate_peer_progress(db, "vault-a", &local, "pc-2", &report(1, &"e".repeat(64)), false).unwrap_err(),
            "Peer reported a conflicting change head");
        // A Drive report older than the saved one is skipped, as Android skips a stale `p.` file.
        validate_peer_progress(db, "vault-a", &local, "pc-2", &report(3, &h3), false).unwrap();
        assert_eq!(validate_peer_progress(db, "vault-a", &local, "pc-2", &report(1, &h1), false).unwrap_err(), "Peer progress moved backward");
        drop(app);
        drop(synthetic.state);
        std::fs::remove_dir_all(synthetic.directory).unwrap();
    }

    /// H2 with a peer on an older build: it acknowledges this PC's changes, sets one aside and
    /// keeps reporting a lower head. Each change goes once in a session, which then ends as
    /// finished instead of resending every round up to the round limit.
    #[test]
    fn a_peer_that_reports_a_lower_head_after_acknowledging_gets_each_change_once_per_session() {
        let synthetic = synthetic_vault(3);
        let local = synthetic.local.device_id.clone();
        let tracker = SyncTracker::default();
        // The one change the phone keeps; it still has it in the next session.
        let mut kept: Option<ChangeRecord> = None;
        for session in 0..2 {
            let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let address = listener.local_addr().unwrap();
            let author = local.clone();
            let mut first = kept.take();
            let phone = std::thread::spawn(move || {
                let (stream, _) = listener.accept().unwrap();
                stream.set_read_timeout(Some(Duration::from_secs(20))).unwrap();
                let frames = SyncFrames::new(stream.try_clone().unwrap(), stream);
                let mut channel = EncryptedSyncChannel::new(frames, &[8; 32], true).unwrap();
                let mut sizes = Vec::new();
                for _ in 0..MAX_ROUNDS {
                    let _ = channel.receive().unwrap();
                    channel.send(b"0").unwrap();
                    // Only the first change is kept; the rest are acknowledged and set aside.
                    let heads: BTreeMap<String, (u64, String)> = first.iter()
                        .map(|op| (author.clone(), (op.sequence, op.hash.clone()))).collect();
                    channel.send(&SyncProgress { received: heads.clone(), applied: heads }.encode().unwrap()).unwrap();
                    let count: usize = std::str::from_utf8(&channel.receive().unwrap()).unwrap().parse().unwrap();
                    sizes.push(count);
                    for _ in 0..count {
                        let op = operation_from_wire(&channel.receive().unwrap()).unwrap();
                        channel.send(op.hash.as_bytes()).unwrap();
                        if op.sequence == 1 { first = Some(op); }
                    }
                    if count == 0 { break; }
                }
                (sizes, first)
            });
            tracker.begin();
            let (report, complete) = windows_rounds(&synthetic, address, &tracker).unwrap();
            let (sizes, first) = phone.join().unwrap();
            kept = first;
            assert!(complete, "session {session} ends as finished, not at the round limit");
            if session == 0 {
                assert_eq!((report.sent, sizes), (3, vec![3, 0]));
            } else {
                assert_eq!((report.sent, sizes), (2, vec![2, 0]), "the next session sends what was set aside once more");
            }
        }
        drop(synthetic.state);
        std::fs::remove_dir_all(synthetic.directory).unwrap();
    }

    #[test]
    fn sessions_continue_until_caught_up_and_stop_without_progress() {
        let mut calls = 0;
        let report = run_sessions(|| {
            calls += 1;
            Ok((
                SyncReport { sent: 10, received: 5, ..Default::default() },
                calls == 3,
            ))
        })
        .unwrap();
        assert_eq!((calls, report.sent, report.received), (3, 30, 15));
        let mut calls = 0;
        let stalled = run_sessions(|| {
            calls += 1;
            Ok((SyncReport::default(), false))
        });
        assert_eq!((calls, stalled), (1, Err(MORE_REMAIN.to_owned())));
        // L1: the session cap with progress every time is progress, and the next pass continues.
        let mut calls = 0;
        let capped = run_sessions(|| {
            calls += 1;
            Ok((SyncReport { received: 100, ..Default::default() }, false))
        })
        .unwrap();
        assert_eq!((calls, capped.received, capped.more_remain), (MAX_SESSIONS, 100 * MAX_SESSIONS, true));
        assert!(!report.more_remain, "a pass that caught up has nothing more");
        let failed = run_sessions(|| Err(UNREACHABLE.to_owned()));
        assert_eq!(failed, Err(UNREACHABLE.to_owned()));
    }

    #[test]
    fn retry_backoff_grows_with_jitter_and_caps_at_five_minutes() {
        assert_eq!(retry_delay(0, 0), Duration::ZERO);
        assert!((Duration::from_millis(14_900)..=Duration::from_secs(15)).contains(&retry_delay(1, u16::MAX / 2)));
        assert_eq!(retry_delay(1, 0), Duration::from_secs(12));
        assert_eq!(retry_delay(1, u16::MAX), Duration::from_secs(18));
        assert!(retry_delay(3, 0) > retry_delay(2, u16::MAX));
        for failures in 6..40 {
            assert!(retry_delay(failures, u16::MAX) <= Duration::from_secs(300));
            assert!(retry_delay(failures, 0) >= Duration::from_secs(240));
        }
    }

    #[test]
    fn timeouts_scale_with_payload_and_errors_stay_human() {
        assert_eq!(write_timeout(0), WRITE_IDLE);
        assert!(write_timeout(MAX_FRAME) >= WRITE_IDLE + Duration::from_secs(60));
        let eof = || WireError::Io(io::Error::from(io::ErrorKind::UnexpectedEof));
        assert_eq!(closed_as(eof(), REJECTED), REJECTED);
        assert_eq!(closed_as(eof(), BUSY), BUSY);
        assert_eq!(network_error(io::Error::from(io::ErrorKind::TimedOut)), TIMED_OUT);
        assert_eq!(network_error(io::Error::from(io::ErrorKind::WouldBlock)), TIMED_OUT);
        assert_eq!(network_error(eof()), INTERRUPTED);
        assert_eq!(network_error(WireError::AuthenticationFailed), INTERRUPTED);
        assert_eq!(handshake_error(PairingError::InvalidHandshake), REJECTED);
    }

    #[test]
    fn tracker_reports_progress_failures_and_retry() {
        let tracker = SyncTracker::default();
        tracker.begin();
        tracker.incoming_announced(3);
        tracker.received_one();
        tracker.outgoing_remaining(2);
        tracker.sent_one();
        assert_eq!(tracker.progress(), (Phase::Connecting, 2, 5));
        tracker.fail(TIMED_OUT);
        tracker.fail(TIMED_OUT);
        tracker.schedule_retry(Some(Instant::now() + Duration::from_secs(30)));
        let mut status = SyncStatus {
            last_sync: String::new(), waiting_to_apply: 0, set_aside: 0, waiting_for_keys: false, conflicts: 0,
            phone_address: String::new(), automatic: true, running: false,
            message: String::new(), phase: "idle", progress_done: 0, progress_total: 0,
            last_error: String::new(), last_attempt: String::new(),
            consecutive_failures: 0, next_retry_seconds: 0, wifi_check_seconds: 60, drive_check_seconds: 15,
            sync_on_open: true, keep_syncing_locked: false, locked_changes_kept: false, device_failures: Vec::new(), needs_update: Vec::new(),
        };
        tracker.fill(&mut status);
        assert_eq!(status.phase, "error");
        assert_eq!(status.last_error, TIMED_OUT);
        assert_eq!(status.consecutive_failures, 2);
        assert!((29..=30).contains(&status.next_retry_seconds));
        assert!(!status.last_attempt.is_empty());
        let json = serde_json::to_value(&status).unwrap();
        for key in ["phase", "progressDone", "progressTotal", "lastError", "lastAttempt", "consecutiveFailures", "nextRetrySeconds"] {
            assert!(json.get(key).is_some(), "{key}");
        }
        tracker.succeed();
        tracker.fill(&mut status);
        assert_eq!((status.phase, status.consecutive_failures, status.next_retry_seconds), ("done", 0, 0));
        assert!(status.last_error.is_empty());
    }

    /// M12: a refusal by one device stays shown on it and as the status while another device
    /// syncs, without counting toward the fast retry; its next good session clears it.
    #[test]
    fn one_devices_refusal_is_not_hidden_by_another_devices_success() {
        assert_eq!(failure_class(INTERRUPTED), FailureClass::Temporary);
        assert_eq!(failure_class(UNREACHABLE), FailureClass::Temporary);
        assert_eq!(failure_class(REMOVED), FailureClass::NeedsYou);
        assert_eq!(failure_class("Sync data could not be verified or stored. Your existing items are kept."), FailureClass::NeedsYou);
        assert_eq!(failure_class("Peer identity proof failed"), FailureClass::Refused);
        assert_eq!(failure_class(DEVICE_REFUSED), FailureClass::Refused);
        let tracker = SyncTracker::default();
        let status = || {
            let mut app_status = SyncStatus { last_sync: String::new(), waiting_to_apply: 0, set_aside: 0, waiting_for_keys: false,
                conflicts: 0, phone_address: String::new(), automatic: true, running: false, message: String::new(), phase: "idle",
                progress_done: 0, progress_total: 0, last_error: String::new(), last_attempt: String::new(), consecutive_failures: 0,
                next_retry_seconds: 0, wifi_check_seconds: 60, drive_check_seconds: 15, sync_on_open: true, keep_syncing_locked: false, locked_changes_kept: false, device_failures: Vec::new(), needs_update: Vec::new() };
            tracker.fill(&mut app_status);
            app_status
        };
        tracker.begin();
        tracker.session_peer("pixel");
        assert_eq!(tracker.take_session_peer().as_deref(), Some("pixel"));
        assert_eq!(tracker.take_session_peer(), None, "taken once");
        tracker.device_failed("pixel", "Peer identity proof failed");
        tracker.device_failed("tablet", INTERRUPTED);
        tracker.succeed();
        let shown = status();
        assert_eq!((shown.phase, shown.last_error.as_str(), shown.consecutive_failures), ("error", DEVICE_REFUSED, 0));
        assert_eq!(shown.device_failures, vec![
            DeviceFailure { device_id: "pixel".into(), kind: FailureClass::Refused, message: PEER_REFUSED.into() },
            DeviceFailure { device_id: "tablet".into(), kind: FailureClass::Temporary, message: INTERRUPTED.into() },
        ]);
        let json = serde_json::to_value(&shown).unwrap();
        assert_eq!(json["deviceFailures"][0]["kind"], "refused");
        tracker.device_succeeded("pixel");
        tracker.succeed();
        let shown = status();
        assert_eq!((shown.phase, shown.last_error.as_str()), ("done", ""), "a temporary failure stays on its row only");
        assert_eq!(shown.device_failures.len(), 1);
        tracker.keep_devices(&std::collections::BTreeSet::from(["pixel".to_owned()]));
        assert!(status().device_failures.is_empty(), "a removed device is forgotten");
        // M12: the device refused what this PC sent and said so: its own words on its row and as the status.
        assert_eq!(network_error(WireError::PeerRefused(crate::refusal::CHANGE)), REFUSED_BY_DEVICE);
        assert_eq!(failure_class(REFUSED_BY_DEVICE), FailureClass::Refused);
        tracker.device_failed("pixel", REFUSED_BY_DEVICE);
        tracker.succeed();
        let shown = status();
        assert_eq!((shown.phase, shown.last_error.as_str()), ("error", REFUSED_BY_DEVICE));
        assert_eq!(shown.device_failures, vec![
            DeviceFailure { device_id: "pixel".into(), kind: FailureClass::Refused, message: PEER_REFUSED_OURS.into() },
        ]);
        // A change this PC refuses is told to the sender; a problem on this PC never is.
        for refused in [FORKED_CHANGE, LOST_CHANGE, UNVERIFIED_CHANGE, UNKNOWN_AUTHOR, CONFLICTING_HEAD, PROGRESS_BACKWARD] {
            assert!(refuses_change(refused), "{refused}");
        }
        for local in [storage_error("disk full"), INTERRUPTED.to_owned(), TIMED_OUT.to_owned(), "Vault state unavailable".to_owned()] {
            assert!(!refuses_change(&local), "{local}");
        }
    }

    /// M11: two devices that announced photo receipts move a photo of several megabytes, also from
    /// a partial copy; M12: a bad photo request is told to the device that sent it.
    #[test]
    fn photo_receipts_keep_both_devices_in_step_and_a_bad_request_is_refused() {
        let root = std::env::temp_dir().join(format!("nuvori-receipts-{}", uuid::Uuid::new_v4()));
        let owner = PhotoBlobs::new(root.join("owner"));
        let requester = PhotoBlobs::new(root.join("requester"));
        let image: Vec<u8> = (0..3 * 1024 * 1024 + 77).map(|at| (at * 13 + 5) as u8).collect();
        let (hash, size) = owner.create(&[4; 32], "vault-a", "photo-1", &image).unwrap();
        // A partial copy from an earlier session that dropped.
        let mut path = owner.open_at(&hash, 0).unwrap();
        let mut partial = vec![0; 700_000];
        path.read_exact(&mut partial).unwrap();
        requester.append(&hash, 0, &partial).unwrap();
        let (listener, address) = loopback_pair();
        let served = std::thread::spawn(move || {
            let mut channel = phone_channel(&listener);
            channel.set_refusals(true);
            serve_photos(&mut channel, &owner, &SyncTracker::default(), true)
        });
        let mut channel = windows_channel(address);
        channel.set_refusals(true);
        let outcome = request_photos(&mut channel, &requester, &[(hash.clone(), size)], &SyncTracker::default(), true).unwrap();
        assert_eq!(outcome.received, 1);
        assert_eq!(served.join().unwrap(), Ok(1));
        assert!(requester.has(&hash, size));

        let (listener, address) = loopback_pair();
        let owner = PhotoBlobs::new(root.join("owner"));
        let served = std::thread::spawn(move || {
            let mut channel = phone_channel(&listener);
            channel.set_refusals(true);
            serve_photos(&mut channel, &owner, &SyncTracker::default(), true)
        });
        let mut channel = windows_channel(address);
        channel.set_refusals(true);
        channel.send(br#"[{"hash": "not-a-hash", "offset": 0}]"#).unwrap();
        assert!(matches!(channel.receive(), Err(WireError::PeerRefused(crate::refusal::PROTOCOL))));
        assert_eq!(served.join().unwrap(), Err("Invalid photo request".to_owned()));
        let _ = std::fs::remove_dir_all(root);
    }

    pub(super) fn phone_op(sequence: u64, previous: &str, entity_type: &str, entity_id: &str, version: RecordVersion, base: u64, body: serde_json::Value) -> ChangeRecord {
        let signer = SigningKey::from_bytes(&[17; 32]);
        let mutation = format!("phone-op-{sequence}-{}", uuid::Uuid::new_v4());
        let payload = crate::payload::encrypt(&[4; 32], entity_type, "vault-a", &mutation, entity_id,
            &serde_json::to_vec(&body).unwrap()).unwrap();
        ChangeRecord::create_signed_with("vault-a", "phone", sequence, previous, mutation, entity_type, entity_id,
            ChangeKind::Upsert, base, version, "2026-10-04T12:00:00Z", payload.ciphertext, payload.nonce,
            |bytes| Ok::<_, ()>(signer.sign(bytes).to_bytes())).unwrap()
    }

    pub(super) fn login_entry(id: &str, title: &str) -> serde_json::Value {
        serde_json::json!({
            "id": id, "type": "PASSWORD", "title": title, "primaryValue": "user", "secondaryValue": "pw",
            "tertiaryValue": "", "fourthValue": "", "cardKind": "CREDIT", "network": "", "totpAlgorithm": "SHA1",
            "totpDigits": 6, "totpPeriod": 30, "linkedApps": "", "autofillSignatures": "", "autofillOrigins": "",
            "linkedAuthenticatorId": "", "notes": "", "color": 1, "tags": "", "favorite": false,
            "lastOpenedAt": 0, "sortOrder": 1, "createdAt": 1, "updatedAt": 2
        })
    }

    /// Verifies and stages phone operations exactly as `receive_batch` does.
    pub(super) fn stage(synthetic: &Synthetic, operations: &[ChangeRecord]) {
        let mut app = synthetic.state.lock().unwrap();
        let db = app.unlocked.as_mut().unwrap().connection();
        initialize_received(db).unwrap();
        for operation in operations {
            let head = progress(db, "vault-a").unwrap().received.get("phone").cloned().unwrap_or((0, GENESIS_HASH.into()));
            let key = SigningKey::from_bytes(&[17; 32]).verifying_key().to_bytes();
            let verifier = IncomingVerifier::new("vault-a", "phone", key, head.0, head.1).unwrap();
            let batch = verifier.verify_batch(vec![operation.clone()]).unwrap();
            IncomingStore::persist_batch(db, &batch).unwrap();
        }
    }

    fn loopback_pair() -> (std::net::TcpListener, std::net::SocketAddr) {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        (listener, address)
    }

    fn windows_channel(address: std::net::SocketAddr) -> EncryptedSyncChannel<TcpStream, TcpStream> {
        let stream = TcpStream::connect(address).unwrap();
        stream.set_read_timeout(Some(Duration::from_secs(20))).unwrap();
        EncryptedSyncChannel::new(SyncFrames::new(stream.try_clone().unwrap(), stream), &[8; 32], false).unwrap()
    }

    fn phone_channel(listener: &std::net::TcpListener) -> EncryptedSyncChannel<TcpStream, TcpStream> {
        let (stream, _) = listener.accept().unwrap();
        stream.set_read_timeout(Some(Duration::from_secs(20))).unwrap();
        EncryptedSyncChannel::new(SyncFrames::new(stream.try_clone().unwrap(), stream), &[8; 32], true).unwrap()
    }

    #[test]
    fn phone_photo_downloads_resume_verify_and_apply() {
        let synthetic = synthetic_vault(0);
        let phone_blobs = PhotoBlobs::new(synthetic.directory.join("phone-blobs"));
        let mut image = vec![0xff, 0xd8, 0xff, 0xe0];
        image.extend(std::iter::repeat_n(9u8, 150_000));
        let (hash, size) = phone_blobs.create(&[4; 32], "vault-a", "photo-p", &image).unwrap();
        let entry = phone_op(1, GENESIS_HASH, "entry", "entry-p", RecordVersion::from_entries([("phone", 1)]), 0,
            serde_json::json!({"entry": login_entry("entry-p", "Phone login"), "groupIds": []}));
        let photo = phone_op(2, &entry.hash, "photo", "photo-p", RecordVersion::from_entries([("phone", 1)]), 0,
            serde_json::json!({"photo": {"id": "photo-p", "entryId": "entry-p", "isCover": true, "addedAt": 5,
                "blobHash": hash, "blobSize": size}}));
        stage(&synthetic, &[entry, photo]);
        let (blobs, wanted) = {
            let mut app = synthetic.state.lock().unwrap();
            let vault = app.unlocked.as_mut().unwrap();
            apply_waiting(vault, "vault-a", &[4; 32]).unwrap();
            assert_eq!(waiting(vault.connection(), "vault-a").unwrap().len(), 1, "the photo waits for its blob");
            (vault.photo_blobs(), vault.waiting_photo_blobs().unwrap())
        };
        assert_eq!(wanted, vec![(hash.clone(), size)]);
        let mut blob = Vec::new();
        phone_blobs.open_at(&hash, 0).unwrap().read_to_end(&mut blob).unwrap();
        let tracker = SyncTracker::default();

        // Session 1: the phone sends one chunk, then the connection drops.
        let (listener, address) = loopback_pair();
        let first = blob.clone();
        let phone = std::thread::spawn(move || {
            let mut channel = phone_channel(&listener);
            let requests: serde_json::Value = serde_json::from_slice(&channel.receive().unwrap()).unwrap();
            assert_eq!(requests[0]["offset"], 0);
            channel.send(first.len().to_string().as_bytes()).unwrap();
            channel.send(&first[..photo_blobs::CHUNK_BYTES]).unwrap();
        });
        assert!(request_photos(&mut windows_channel(address), &blobs, &wanted, &tracker, false).is_err());
        phone.join().unwrap();
        assert_eq!(blobs.partial_size(&hash).unwrap(), photo_blobs::CHUNK_BYTES as u64);

        // Session 2 resumes at the stored offset and acknowledges only verified data.
        let (listener, address) = loopback_pair();
        let rest = blob.clone();
        let phone = std::thread::spawn(move || {
            let mut channel = phone_channel(&listener);
            let requests: serde_json::Value = serde_json::from_slice(&channel.receive().unwrap()).unwrap();
            let offset = requests[0]["offset"].as_u64().unwrap() as usize;
            assert_eq!(offset, photo_blobs::CHUNK_BYTES);
            channel.send(rest.len().to_string().as_bytes()).unwrap();
            for chunk in rest[offset..].chunks(photo_blobs::CHUNK_BYTES) {
                channel.send(chunk).unwrap();
            }
            channel.receive().unwrap()
        });
        assert_eq!(request_photos(&mut windows_channel(address), &blobs, &wanted, &tracker, false).unwrap().received, 1);
        assert_eq!(phone.join().unwrap(), hash.as_bytes());
        let (moved, total) = tracker.photo_bytes();
        assert!(moved >= size && total >= moved);

        let mut app = synthetic.state.lock().unwrap();
        let vault = app.unlocked.as_mut().unwrap();
        apply_waiting(vault, "vault-a", &[4; 32]).unwrap();
        assert_eq!(waiting(vault.connection(), "vault-a").unwrap().len(), 0, "waitingToApply clears once the photo lands");
        assert_eq!(vault.photos_waiting_for_data().unwrap(), 0);
        let photos = vault.list_entry_photos("entry-p").unwrap();
        assert_eq!((photos.len(), photos[0].is_cover, photos[0].added_at, photos[0].mime_type.as_str()), (1, true, 5, "image/jpeg"));
        drop(app);
        drop(synthetic.state);
        std::fs::remove_dir_all(synthetic.directory).unwrap();
    }

    #[test]
    fn windows_photos_are_signed_served_in_chunks_and_deleted_with_their_entry() {
        let synthetic = synthetic_vault(0);
        let image = [b"\x89PNG\r\n\x1a\n".as_slice(), &vec![3u8; 100_000]].concat();
        let (entry_id, blobs, hash, size) = {
            let mut app = synthetic.state.lock().unwrap();
            let vault = app.unlocked.as_mut().unwrap();
            let entry = vault.save_entry(serde_json::json!({"type": "CARD", "title": "Card", "primaryValue": "4111"})).unwrap();
            let id = entry["id"].as_str().unwrap().to_owned();
            vault.add_entry_photo(&id, "image/png", &base64::engine::general_purpose::STANDARD.encode(&image)).unwrap();
            let photo = vault.list_entry_photos(&id).unwrap().remove(0);
            let (ciphertext, nonce, mutation): (String, String, String) = vault.connection().query_row(
                "SELECT payload_ciphertext, payload_nonce, mutation_id FROM sync_operations WHERE entity_type = 'photo'",
                [], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?))).unwrap();
            let operation = ChangeRecord::create("vault-a", "", 1, GENESIS_HASH, mutation, "photo", &photo.id,
                ChangeKind::Upsert, 0, RecordVersion::default(), "", ciphertext, nonce, "");
            let payload: serde_json::Value = serde_json::from_slice(&crate::payload::decrypt(&[4; 32], &operation).unwrap()).unwrap();
            // A new photo is never the cover by itself (covers in lists show only chosen ones).
            assert_eq!((payload["photo"]["entryId"].as_str(), payload["photo"]["isCover"].as_bool()), (Some(id.as_str()), Some(false)));
            let hash = payload["photo"]["blobHash"].as_str().unwrap().to_owned();
            let size = payload["photo"]["blobSize"].as_u64().unwrap();
            assert_eq!(&*vault.photo_blobs().decrypt(&[4; 32], "vault-a", &photo.id, &hash, size).unwrap(), image.as_slice());
            (id, vault.photo_blobs(), hash, size)
        };
        let (listener, address) = loopback_pair();
        let wanted = hash.clone();
        let phone = std::thread::spawn(move || {
            let mut channel = phone_channel(&listener);
            channel.send(serde_json::json!([
                {"hash": wanted, "offset": 10},
                {"hash": wanted, "offset": size + 5},
                {"hash": "a".repeat(64), "offset": 0},
            ]).to_string().as_bytes()).unwrap();
            let size: u64 = String::from_utf8(channel.receive().unwrap()).unwrap().parse().unwrap();
            let mut received = 10;
            while received < size {
                let chunk = channel.receive().unwrap();
                assert!(!chunk.is_empty() && chunk.len() <= photo_blobs::CHUNK_BYTES);
                received += chunk.len() as u64;
            }
            channel.send(wanted.as_bytes()).unwrap();
            let past_end = channel.receive().unwrap();
            let unknown = channel.receive().unwrap();
            (size, past_end, unknown)
        });
        let tracker = SyncTracker::default();
        assert_eq!(serve_photos(&mut windows_channel(address), &blobs, &tracker, false).unwrap(), 1);
        let (served, past_end, unknown) = phone.join().unwrap();
        assert_eq!((served, past_end.as_slice(), unknown.as_slice()), (size, b"-2".as_slice(), b"-1".as_slice()));

        let mut app = synthetic.state.lock().unwrap();
        let vault = app.unlocked.as_mut().unwrap();
        vault.delete_entry(&entry_id).unwrap();
        let deletes: Vec<String> = vault.connection()
            .prepare("SELECT entity_type FROM sync_operations WHERE kind = 'delete' ORDER BY sequence").unwrap()
            .query_map([], |row| row.get(0)).unwrap().collect::<std::result::Result<_, _>>().unwrap();
        assert_eq!(deletes, vec!["photo", "entry"], "a published photo gets its own tombstone first");
        vault.sweep_orphan_photos().unwrap();
        assert!(!blobs.has(&hash, size), "the unreferenced blob is pruned");
        drop(app);
        drop(synthetic.state);
        std::fs::remove_dir_all(synthetic.directory).unwrap();
    }

    #[test]
    fn orphan_sweep_keeps_photos_whose_entry_is_still_arriving() {
        let synthetic = synthetic_vault(0);
        let waiting_entry = phone_op(1, GENESIS_HASH, "entry", "entry-late", RecordVersion::from_entries([("phone", 1)]), 0,
            serde_json::json!({"entry": login_entry("entry-late", "Late"), "groupIds": ["missing-folder"]}));
        stage(&synthetic, &[waiting_entry]);
        let mut app = synthetic.state.lock().unwrap();
        let vault = app.unlocked.as_mut().unwrap();
        apply_waiting(vault, "vault-a", &[4; 32]).unwrap();
        vault.connection().execute_batch(
            "INSERT INTO local_entry_photos (id, entry_id, mime_type, data) VALUES ('orphan', 'gone-entry', 'image/png', x'00');
             INSERT INTO local_entry_photos (id, entry_id, mime_type, data) VALUES ('early', 'entry-late', 'image/png', x'00');").unwrap();
        assert_eq!(vault.sweep_orphan_photos().unwrap(), 1);
        let left: Vec<String> = vault.connection().prepare("SELECT id FROM local_entry_photos").unwrap()
            .query_map([], |row| row.get(0)).unwrap().collect::<std::result::Result<_, _>>().unwrap();
        assert_eq!(left, vec!["early"]);
        drop(app);
        drop(synthetic.state);
        std::fs::remove_dir_all(synthetic.directory).unwrap();
    }

    #[test]
    fn edits_during_a_session_are_sent_and_remote_edits_never_overwrite_them() {
        let synthetic = synthetic_vault(0);
        let (entry_id, stored) = {
            let mut app = synthetic.state.lock().unwrap();
            let vault = app.unlocked.as_mut().unwrap();
            let entry = vault.save_entry(serde_json::json!({"type": "PASSWORD", "title": "Shared", "secondaryValue": "pw"})).unwrap();
            let id = entry["id"].as_str().unwrap().to_owned();
            let mut stored = entry.clone();
            stored.as_object_mut().unwrap().remove("groupIds");
            (id, stored)
        };
        let (edit_now, edit_requested) = std::sync::mpsc::channel::<()>();
        let (edit_done, edit_finished) = std::sync::mpsc::channel::<()>();
        let (listener, address) = loopback_pair();
        let local_id = synthetic.local.device_id.clone();
        let mut remote_entry = stored.clone();
        remote_entry["title"] = "Phone title".into();
        let phone_edit = phone_op(1, GENESIS_HASH, "entry", &entry_id,
            RecordVersion::new(BTreeMap::from([(local_id.clone(), 1), ("phone".into(), 1)])), 1,
            serde_json::json!({"entry": remote_entry, "groupIds": []}));
        let phone = std::thread::spawn(move || {
            let mut channel = phone_channel(&listener);
            let mut received: Vec<ChangeRecord> = Vec::new();
            let mut sent_edit = false;
            for round in 0..MAX_ROUNDS {
                let _windows_progress = SyncProgress::parse(&channel.receive().unwrap()).unwrap();
                let send = round == 1 && !sent_edit;
                channel.send(if send { b"1" } else { b"0" }).unwrap();
                if send {
                    channel.send(&operation_wire(&phone_edit).unwrap()).unwrap();
                    assert_eq!(channel.receive().unwrap(), phone_edit.hash.as_bytes());
                    sent_edit = true;
                }
                let mut heads = BTreeMap::new();
                if sent_edit {
                    heads.insert("phone".to_owned(), (1, phone_edit.hash.clone()));
                }
                if let Some(op) = received.last() {
                    heads.insert(local_id.clone(), (op.sequence, op.hash.clone()));
                }
                channel.send(&SyncProgress { received: heads.clone(), applied: heads }.encode().unwrap()).unwrap();
                let count: usize = String::from_utf8(channel.receive().unwrap()).unwrap().parse().unwrap();
                for _ in 0..count {
                    let op = operation_from_wire(&channel.receive().unwrap()).unwrap();
                    channel.send(op.hash.as_bytes()).unwrap();
                    received.push(op);
                }
                if round == 0 {
                    // The user edits the same login on the PC while the session is running.
                    edit_now.send(()).unwrap();
                    edit_finished.recv().unwrap();
                }
                if round > 1 && !send && count == 0 {
                    break;
                }
            }
            received
        });
        let editor_state = synthetic.state.clone();
        let editor_id = entry_id.clone();
        let editor = std::thread::spawn(move || {
            edit_requested.recv().unwrap();
            let mut app = editor_state.lock().unwrap();
            app.unlocked.as_mut().unwrap()
                .save_entry(serde_json::json!({"id": editor_id, "title": "PC title"})).unwrap();
            drop(app);
            edit_done.send(()).unwrap();
        });
        let tracker = SyncTracker::default();
        let (report, complete) = windows_rounds(&synthetic, address, &tracker).unwrap();
        editor.join().unwrap();
        let received = phone.join().unwrap();
        assert!(complete);
        assert_eq!((report.sent, report.received), (2, 1));
        assert_eq!(received.iter().map(|op| op.sequence).collect::<Vec<_>>(), vec![1, 2], "the mid-session edit went out in the same session");
        let mut app = synthetic.state.lock().unwrap();
        let vault = app.unlocked.as_mut().unwrap();
        let entry = vault.list_entries().unwrap().into_iter().find(|e| e["id"] == entry_id.as_str()).unwrap();
        assert_eq!(entry["title"], "PC title", "the concurrent phone edit does not overwrite the local edit");
        let conflicts = vault.list_conflicts().unwrap();
        assert_eq!(conflicts.len(), 1);
        assert_eq!(conflicts[0].summary, "Different: Title");
        drop(app);
        drop(synthetic.state);
        std::fs::remove_dir_all(synthetic.directory).unwrap();
    }

    pub(super) fn remove_event(previous: &MembershipEvent, subject: &str, valid: bool) -> MembershipEvent {
        let signer = SigningKey::from_bytes(&[if valid { 17 } else { 99 }; 32]);
        let mut event = MembershipEvent {
            vault_id: "vault-a".into(), sequence: previous.sequence + 1, format_version: 1,
            previous_hash: previous.hash.clone(), action: MembershipAction::Remove,
            issuer_device_id: "phone".into(), subject_device_id: subject.into(), subject_public_key: String::new(),
            key_epoch: 2, signature: String::new(), hash: String::new(),
        };
        let bytes = event.signing_bytes().unwrap();
        event.signature = URL_SAFE_NO_PAD.encode(signer.sign(&bytes).to_bytes());
        let mut digest = Sha256::new();
        digest.update(&bytes);
        digest.update(event.signature.as_bytes());
        event.hash = hex::encode(digest.finalize());
        event
    }

    fn removal_server(history: Vec<MembershipEvent>) -> (std::thread::JoinHandle<()>, std::net::SocketAddr) {
        let (listener, address) = loopback_pair();
        let server = std::thread::spawn(move || {
            let (stream, _) = listener.accept().unwrap();
            let mut frames = SyncFrames::new(stream.try_clone().unwrap(), stream);
            frames.send(&[9; 32], 4096).unwrap();
            let _proof = frames.receive(4096).unwrap();
            frames.send(b"removed1", 4096).unwrap();
            frames.send(&serde_json::to_vec(&history).unwrap(), 1_000_000).unwrap();
        });
        (server, address)
    }

    #[test]
    fn verified_removal_notice_leaves_locally_and_forged_ones_do_not() {
        let helper = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../pairing-helper/publish/Nuvori.PairingHelper.exe");
        let synthetic = synthetic_vault(1);
        let stored = {
            let app = synthetic.state.lock().unwrap();
            app.unlocked.as_ref().unwrap().stored_membership().unwrap()
        };
        let tracker = SyncTracker::default();
        let forged = remove_event(&stored[1], &synthetic.local.device_id, false);
        let (server, address) = removal_server(vec![stored[0].clone(), stored[1].clone(), forged]);
        let result = exchange(&synthetic.state, &helper, &tracker, |_| TcpStream::connect(address).map_err(network_error));
        server.join().unwrap();
        assert_eq!(result.unwrap_err(), INTERRUPTED, "an unverified claim is only a connection failure");
        assert!(synthetic.state.lock().unwrap().unlocked.as_ref().unwrap().is_enrolled().unwrap());

        let removal = remove_event(&stored[1], &synthetic.local.device_id, true);
        let (server, address) = removal_server(vec![stored[0].clone(), stored[1].clone(), removal]);
        let result = exchange(&synthetic.state, &helper, &tracker, |_| TcpStream::connect(address).map_err(network_error));
        server.join().unwrap();
        assert_eq!(result.unwrap_err(), REMOVED_NOTICE);
        let app = synthetic.state.lock().unwrap();
        let vault = app.unlocked.as_ref().unwrap();
        assert!(!vault.is_enrolled().unwrap());
        assert_eq!(vault.list_notes().unwrap().len(), 1, "items stay on this PC");
        let status = vault.membership_status().unwrap();
        let notice = status.removed_notice.clone().unwrap();
        assert_eq!(notice.by, "the managing device");
        assert!(notice.at > 0 && status.devices.is_empty() && status.manager_device_id.is_empty());
        vault.dismiss_removed_notice().unwrap();
        assert!(vault.membership_status().unwrap().removed_notice.is_none());
        drop(app);
        drop(synthetic.state);
        std::fs::remove_dir_all(synthetic.directory).unwrap();
    }

    /// Reinstall flow, "Unlock it": the phone removed this PC while Nuvori was uninstalled. The
    /// new install shows "Welcome back", the old password unlocks, the first sync gets the
    /// removal notice, and this PC gets the removed banner and a new identity, so it can pair again.
    #[test]
    fn a_reinstalled_pc_unlocks_learns_it_was_removed_and_can_pair_again() {
        use crate::install_marker::{Install, InstallMarker};
        let helper = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../pairing-helper/publish/Nuvori.PairingHelper.exe");
        let synthetic = synthetic_vault(1);
        InstallMarker::new(&synthetic.directory, Install { id: "exe:earlier".into(), installed_at: 1 }).record().unwrap();
        let stored = {
            let mut app = synthetic.state.lock().unwrap();
            let stored = app.unlocked.as_ref().unwrap().stored_membership().unwrap();
            app.unlocked = None;
            stored
        };
        // The reinstall: same vault folder, a new install.
        let reinstalled = InstallMarker::new(&synthetic.directory, Install { id: "exe:reinstalled".into(), installed_at: 2 });
        {
            let mut app = synthetic.state.lock().unwrap();
            assert!(app.welcome_back_for(Some(&reinstalled)));
            app.unlocked = Some(app.store.unlock("synthetic-test-password").unwrap());
            reinstalled.record().unwrap();
            assert!(!app.welcome_back_for(Some(&reinstalled)));
            assert!(app.unlocked.as_ref().unwrap().is_enrolled().unwrap(), "it still thinks it is in the group");
        }
        let tracker = SyncTracker::default();
        let removal = remove_event(&stored[1], &synthetic.local.device_id, true);
        let (server, address) = removal_server(vec![stored[0].clone(), stored[1].clone(), removal]);
        let result = exchange(&synthetic.state, &helper, &tracker, |_| TcpStream::connect(address).map_err(network_error));
        server.join().unwrap();
        assert_eq!(result.unwrap_err(), REMOVED_NOTICE);
        {
            let app = synthetic.state.lock().unwrap();
            let vault = app.unlocked.as_ref().unwrap();
            assert!(!vault.is_enrolled().unwrap());
            assert_eq!(vault.list_notes().unwrap().len(), 1, "items stay on this PC");
            assert!(vault.membership_status().unwrap().removed_notice.is_some(), "the removed banner shows");
            let new = app.store.identity_store().get_or_create().unwrap();
            assert_ne!(new.device_id, synthetic.local.device_id, "a removed PC gets a new identity");
            assert_ne!(new.public_key, synthetic.local.public_key);
        }
        let controller = crate::PairingController {
            progress: std::sync::Mutex::new(Default::default()),
            approval: std::sync::Condvar::new(),
            helper_path: helper.clone(),
        };
        if helper.is_file() {
            crate::ensure_pairing_ready(&synthetic.state, &controller).unwrap();
        }
        // Locking and unlocking again keeps the new identity and the banner.
        let mut app = synthetic.state.lock().unwrap();
        let new = app.store.identity_store().get_or_create().unwrap();
        app.unlocked = None;
        assert!(!app.welcome_back_for(Some(&reinstalled)));
        let vault = app.store.unlock("synthetic-test-password").unwrap();
        assert_eq!(app.store.identity_store().get_or_create().unwrap(), new);
        assert!(vault.membership_status().unwrap().removed_notice.is_some());
        drop(vault);
        drop(app);
        drop(synthetic.state);
        std::fs::remove_dir_all(synthetic.directory).unwrap();
    }

    /// Reinstall flow, "Unlock it": the PC applied the removal before the uninstall, and the
    /// app stopped before it changed the identity. The unlock in the new install finishes it.
    #[test]
    fn a_reinstalled_pc_removed_before_the_uninstall_gets_a_new_identity_on_unlock() {
        let synthetic = synthetic_vault(1);
        let mut app = synthetic.state.lock().unwrap();
        app.unlocked.as_mut().unwrap().leave_after_removal("Pixel 8", 1_000).unwrap();
        let current = app.store.identity_store().get_or_create().unwrap();
        assert_ne!(current.device_id, synthetic.local.device_id);
        // As if the app stopped after the leave committed but before the identity changed: the
        // retired identity file is what the reinstall finds.
        crate::membership_exit::retire_identity(app.unlocked.as_mut().unwrap().connection(), &current.device_id, 2).unwrap();
        app.unlocked = None;
        let vault = app.store.unlock("synthetic-test-password").unwrap();
        let after = app.store.identity_store().get_or_create().unwrap();
        assert_ne!(after.device_id, current.device_id);
        let notice = vault.membership_status().unwrap().removed_notice.unwrap();
        assert_eq!(notice.by, "Pixel 8");
        assert!(!vault.is_enrolled().unwrap());
        drop(vault);
        drop(app);
        drop(synthetic.state);
        std::fs::remove_dir_all(synthetic.directory).unwrap();
    }

    /// A vault created by an older build has no tables added to the change store since, and
    /// only a completed LAN exchange used to create them. Unlocking must add them so status
    /// and leaving work before the first sync.
    #[test]
    fn older_vault_without_newer_sync_tables_reports_status_and_leaves_after_unlock() {
        let synthetic = synthetic_vault(1);
        let mut app = synthetic.state.lock().unwrap();
        let vault = app.unlocked.as_mut().unwrap();
        vault
            .connection()
            .execute_batch(
                "DROP TABLE sync_received_operations; DROP TABLE sync_applied_operations;
                 DROP TABLE sync_exchange_state; DROP TABLE sync_peer_acknowledgements;",
            )
            .unwrap();
        assert!(status(vault).is_err(), "the old schema reproduces the failure");
        app.unlocked = None;
        let mut vault = app.store.unlock("synthetic-test-password").unwrap();
        let reported = status(&mut vault).unwrap();
        assert_eq!(reported.waiting_to_apply, 0);
        assert!(reported.phone_address.is_empty());
        vault.leave_group(true).unwrap();
        assert!(!vault.is_enrolled().unwrap());
        assert!(vault.membership_status().unwrap().pending_leave);
    }

    #[test]
    fn leaving_with_an_empty_vault_removes_items_but_keeps_the_leave_request_and_password() {
        let synthetic = synthetic_vault(3);
        let mut app = synthetic.state.lock().unwrap();
        let vault = app.unlocked.as_mut().unwrap();
        assert_eq!(vault.list_notes().unwrap().len(), 3);
        vault.leave_group(false).unwrap();
        assert!(!vault.is_enrolled().unwrap());
        assert!(vault.list_notes().unwrap().is_empty());
        assert!(vault.membership_status().unwrap().pending_leave);
        let operations: i64 = vault
            .connection()
            .query_row("SELECT count(*) FROM sync_operations", [], |row| row.get(0))
            .unwrap();
        assert_eq!(operations, 0);
        app.unlocked = None;
        let mut vault = app.store.unlock("synthetic-test-password").unwrap();
        assert!(vault.list_notes().unwrap().is_empty());
        vault.save_note(None, "Fresh start", "Body", Some(vec![])).unwrap();
        assert_eq!(vault.list_notes().unwrap().len(), 1);
    }

    #[test]
    fn leaving_gives_this_pc_a_new_identity_so_it_can_pair_again() {
        let synthetic = synthetic_vault(2);
        let old = synthetic.local.clone();
        let mut app = synthetic.state.lock().unwrap();
        app.unlocked.as_mut().unwrap().leave_group(true).unwrap();
        let new = app.store.identity_store().get_or_create().unwrap();
        assert_ne!(new.device_id, old.device_id);
        assert_ne!(new.public_key, old.public_key);
        // The request names and is signed by the old identity, and still verifies with its key.
        let pending = app.unlocked.as_ref().unwrap().pending_leave().unwrap().unwrap();
        assert_eq!(pending.request.device_id, old.device_id);
        assert!(verify_signature(&old.public_key, &pending.request.signing_bytes(), &pending.signature));
        // The independent history after the leave is signed by the new identity only.
        let authors: Vec<String> = app.unlocked.as_mut().unwrap().connection()
            .prepare("SELECT DISTINCT device_id FROM sync_operations").unwrap()
            .query_map([], |row| row.get(0)).unwrap().collect::<std::result::Result<_, _>>().unwrap();
        assert_eq!(authors, vec![new.device_id.clone()]);
        // Joining again with this identity keeps the old identity's request: it removes the old entry.
        assert!(!app.unlocked.as_ref().unwrap().forget_own_pending_leave().unwrap());
        app.unlocked = None;
        let vault = app.store.unlock("synthetic-test-password").unwrap();
        assert_eq!(app.store.identity_store().get_or_create().unwrap(), new, "unlocking keeps the new identity");
        assert!(vault.pending_leave().unwrap().is_some());
    }

    #[test]
    fn an_unlock_finishes_an_identity_change_that_stopped_after_the_leave() {
        let synthetic = synthetic_vault(1);
        let mut app = synthetic.state.lock().unwrap();
        app.unlocked.as_mut().unwrap().leave_group(true).unwrap();
        let current = app.store.identity_store().get_or_create().unwrap();
        // As if the app stopped after the leave committed but before the identity changed.
        crate::membership_exit::retire_identity(app.unlocked.as_mut().unwrap().connection(), &current.device_id, 1).unwrap();
        app.unlocked = None;
        let _vault = app.store.unlock("synthetic-test-password").unwrap();
        assert_ne!(app.store.identity_store().get_or_create().unwrap().device_id, current.device_id);
    }

    /// Two logins from the phone: one applies, one waits for a folder that never arrives. A
    /// photo waits for its image.
    fn stage_unapplied(synthetic: &Synthetic) {
        let applies = phone_op(1, GENESIS_HASH, "entry", "entry-a", RecordVersion::from_entries([("phone", 1)]), 0,
            serde_json::json!({"entry": login_entry("entry-a", "Applies"), "groupIds": []}));
        let waits = phone_op(2, &applies.hash, "entry", "entry-w", RecordVersion::from_entries([("phone", 1)]), 0,
            serde_json::json!({"entry": login_entry("entry-w", "Waits for its folder"), "groupIds": ["missing-folder"]}));
        let photo = phone_op(3, &waits.hash, "photo", "photo-w", RecordVersion::from_entries([("phone", 1)]), 0,
            serde_json::json!({"photo": {"id": "photo-w", "entryId": "entry-a", "isCover": true, "addedAt": 5,
                "blobHash": "a".repeat(64), "blobSize": 10}}));
        stage(synthetic, &[applies, waits, photo]);
    }

    #[test]
    fn a_forced_leave_keeps_unapplied_entries_in_recently_deleted() {
        let synthetic = synthetic_vault(1);
        stage_unapplied(&synthetic);
        let mut app = synthetic.state.lock().unwrap();
        let vault = app.unlocked.as_mut().unwrap();

        let kept = vault.leave_after_removal("Pixel 8", 1_000).unwrap();

        assert_eq!(kept, crate::vault::RemovalKept { kept_entries: 1, other_changes: 1 });
        assert!(!vault.is_enrolled().unwrap());
        // What could apply did apply before the leave.
        assert!(vault.list_entries().unwrap().iter().any(|entry| entry["title"] == "Applies"));
        let trash = vault.trashed_items().unwrap();
        assert_eq!(trash.len(), 1);
        assert_eq!((trash[0].title.as_str(), trash[0].reason.as_str(), trash[0].item_type.as_str()),
            ("Waits for its folder", crate::local_recovery::REASON_REMOVAL, "PASSWORD"));
        assert_eq!(vault.membership_status().unwrap().removed_notice.unwrap().kept, 1, "the banner says what was kept");
        assert_eq!(kept.message().unwrap(), "1 item that had not finished syncing is in Recently deleted. Restore it there within 30 days. \
1 other change (folders, passkeys or photos) could not be kept here. The devices that made them still have them.");
        // It restores as a new item.
        vault.restore_trashed(&trash[0].id).unwrap();
        assert!(vault.list_entries().unwrap().iter().any(|entry| entry["title"] == "Waits for its folder"));
        assert!(vault.trashed_items().unwrap().is_empty());
    }

    #[test]
    fn a_forced_leave_stays_in_the_group_when_it_cannot_keep_the_unapplied_changes() {
        let synthetic = synthetic_vault(1);
        stage_unapplied(&synthetic);
        let mut app = synthetic.state.lock().unwrap();
        let vault = app.unlocked.as_mut().unwrap();
        crate::local_recovery::initialize(vault.connection()).unwrap();
        vault.connection().execute_batch(
            "CREATE TRIGGER fail_trash BEFORE INSERT ON local_trash BEGIN SELECT RAISE(ABORT, 'disk full'); END;").unwrap();

        assert!(vault.leave_after_removal("Pixel 8", 1_000).is_err());
        assert!(vault.is_enrolled().unwrap(), "nothing is lost: the PC stays in the group");
        assert_eq!(waiting(vault.connection(), "vault-a").unwrap().len(), 2, "the unapplied changes stay");

        // The next removal notice tries again; nothing is kept twice.
        vault.connection().execute_batch("DROP TRIGGER fail_trash;").unwrap();
        assert_eq!(vault.leave_after_removal("Pixel 8", 2_000).unwrap().kept_entries, 1);
        assert!(!vault.is_enrolled().unwrap());
        assert_eq!(vault.trashed_items().unwrap().len(), 1);
    }

    #[test]
    fn a_removal_copy_is_kept_only_once_and_expires_like_a_deleted_item() {
        let db = rusqlite::Connection::open_in_memory().unwrap();
        // `purge` also reads the vault's entries for previous passwords.
        db.execute_batch("CREATE TABLE local_entries (id TEXT PRIMARY KEY)").unwrap();
        let data = serde_json::json!({"title": "T"});
        assert!(crate::local_recovery::keep_removal_copy(&db, "unapplied-h", "e", "entry", "PASSWORD", "T", &data, &[], 0).unwrap());
        assert!(!crate::local_recovery::keep_removal_copy(&db, "unapplied-h", "e", "entry", "PASSWORD", "T", &data, &[], 0).unwrap());
        crate::local_recovery::purge(&db, crate::local_recovery::TRASH_DAYS * 24 * 60 * 60 * 1000 - 1).unwrap();
        assert_eq!(crate::local_recovery::trashed_items(&db).unwrap().len(), 1);
        crate::local_recovery::purge(&db, crate::local_recovery::TRASH_DAYS * 24 * 60 * 60 * 1000 + 1).unwrap();
        assert!(crate::local_recovery::trashed_items(&db).unwrap().is_empty());
    }

    #[test]
    fn leave_request_is_signed_before_leaving_and_retried_until_the_manager_confirms() {
        let synthetic = synthetic_vault(0);
        let head = {
            let mut app = synthetic.state.lock().unwrap();
            let vault = app.unlocked.as_mut().unwrap();
            vault.connection().execute("INSERT INTO sync_exchange_state (vault_id, phone_address) VALUES ('vault-a', '192.168.1.24')", []).unwrap();
            let status = vault.membership_status().unwrap();
            assert_eq!(status.manager_device_id, "phone");
            assert_eq!(status.devices.len(), 2);
            assert!(status.devices.iter().any(|d| d.is_this_device && d.platform == "windows" && d.status == "active"));
            let head = membership::verify(&vault.stored_membership().unwrap()).unwrap().head;
            vault.leave_group(true).unwrap();
            assert!(!vault.is_enrolled().unwrap());
            assert!(vault.membership_status().unwrap().pending_leave);
            head
        };
        let local = synthetic.local.clone();
        for (reply, kept) in [(b"notmanager1".as_slice(), true), (b"left1".as_slice(), false)] {
            let (listener, address) = loopback_pair();
            let expected_head = head.clone();
            let local = local.clone();
            let server = std::thread::spawn(move || {
                let (stream, _) = listener.accept().unwrap();
                let mut frames = SyncFrames::new(stream.try_clone().unwrap(), stream);
                frames.send(&[9; 32], 4096).unwrap();
                let frame = String::from_utf8(frames.receive(4096).unwrap()).unwrap();
                let parts: Vec<&str> = frame.split('.').collect();
                assert_eq!(parts[0], "leave1");
                let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(&[5; 32]).unwrap();
                mac.update(b"nuvori-lan-probe-v1");
                mac.update(&[9; 32]);
                mac.verify_slice(&URL_SAFE_NO_PAD.decode(parts[1]).unwrap()).unwrap();
                let request: crate::membership_exit::LeaveRequest =
                    serde_json::from_slice(&URL_SAFE_NO_PAD.decode(parts[2]).unwrap()).unwrap();
                assert_eq!((request.vault_id.as_str(), request.device_id.as_str(), request.membership_head.as_str(), request.key_epoch),
                    ("vault-a", local.device_id.as_str(), expected_head.as_str(), 1));
                let signature: [u8; 64] = URL_SAFE_NO_PAD.decode(parts[3]).unwrap().try_into().unwrap();
                assert!(verify_signature(&local.public_key, &request.signing_bytes(), &signature));
                frames.send(reply, 4096).unwrap();
            });
            let answer = deliver_leave_with(&synthetic.state, 0, |address_text, vault_id| {
                assert_eq!((address_text, vault_id), ("192.168.1.24", "vault-a"));
                TcpStream::connect(address).map_err(network_error)
            })
            .unwrap();
            server.join().unwrap();
            assert!(answer.is_some());
            let app = synthetic.state.lock().unwrap();
            assert_eq!(app.unlocked.as_ref().unwrap().membership_status().unwrap().pending_leave, kept);
        }
        assert_eq!(deliver_leave_with(&synthetic.state, 0, |_, _| panic!("nothing is pending")).unwrap(), None);
        drop(synthetic.state);
        std::fs::remove_dir_all(synthetic.directory).unwrap();
    }

    /// L5: the same ports as Android for every group (`fixtures/sync-ports-v2.json`).
    #[test]
    fn ports_match_the_shared_vectors() {
        let vectors: serde_json::Value = serde_json::from_str(include_str!("../fixtures/sync-ports-v2.json")).unwrap();
        assert_eq!(vectors["rule"], "sync-ports-v2");
        for case in vectors["cases"].as_array().unwrap() {
            let group = case["group"].as_str().unwrap();
            assert_eq!(i64::from(group_hash(group)), case["hash"].as_i64().unwrap(), "{group}");
            assert_eq!(u64::from(sync_port(group)), case["port"].as_u64().unwrap(), "{group}");
            assert_eq!(u64::from(fallback_sync_port(group)), case["second"].as_u64().unwrap(), "{group}");
            assert_eq!(u64::from(legacy_sync_port(group)), case["legacy"].as_u64().unwrap(), "{group}");
            assert!((20_000..=32_767).contains(&sync_port(group)) && (20_000..=32_767).contains(&fallback_sync_port(group)));
        }
    }

    /// L5: a saved address is tried on its own port first, then this group's ports, then the port
    /// older versions use, each once.
    #[test]
    fn a_saved_address_tries_this_groups_ports_then_the_older_one() {
        let saved: SocketAddr = "192.168.1.4:41000".parse().unwrap();
        let ip = saved.ip();
        assert_eq!(sync_targets(saved, "android-vault"), vec![saved, SocketAddr::new(ip, 25364),
            SocketAddr::new(ip, 31748), SocketAddr::new(ip, 23492)]);
        let current = SocketAddr::new(ip, 25364);
        assert_eq!(sync_targets(current, "android-vault"), vec![current, SocketAddr::new(ip, 31748), SocketAddr::new(ip, 23492)]);
        // An empty group ID has the same new and old port: it is tried once.
        let empty = SocketAddr::new(ip, 20_000);
        assert_eq!(sync_targets(empty, ""), vec![empty, SocketAddr::new(ip, 26384)]);
    }

    /// L5: a refused port moves on to the next; the first that accepts is used.
    #[test]
    fn a_refused_port_moves_on_to_the_next() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let open = listener.local_addr().unwrap();
        let closed = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap();
        let stream = connect_first(&[closed, open]).unwrap();
        assert_eq!(stream.peer_addr().unwrap(), open);
        assert!(connect_first(&[closed]).is_err());
    }

    /// L5: the older port stays open until every other active member announced `sync-ports-v2`.
    #[test]
    fn the_older_port_closes_once_every_device_announced_the_new_ports() {
        let synthetic = synthetic_vault(0);
        {
            let mut app = synthetic.state.lock().unwrap();
            let vault = app.unlocked.as_mut().unwrap();
            assert!(legacy_port_needed(vault, &synthetic.local.device_id), "nothing announced yet");
            crate::appearance::record_peer_features(vault.connection(), "vault-a", "phone", &["removal-cutoff-v1".into()]).unwrap();
            assert!(legacy_port_needed(vault, &synthetic.local.device_id), "an older phone");
            crate::appearance::record_peer_features(vault.connection(), "vault-a", "phone",
                &crate::protocol::SYNC_FEATURES.map(str::to_owned)).unwrap();
            assert!(!legacy_port_needed(vault, &synthetic.local.device_id), "every device is new");
        }
        drop(synthetic.state);
        std::fs::remove_dir_all(synthetic.directory).unwrap();
    }

    /// L5: a device that connected here keeps the port this PC reached it on at the same address.
    #[test]
    fn a_device_that_connected_here_keeps_its_saved_port() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE sync_peer_endpoints (vault_id TEXT NOT NULL, peer_device_id TEXT NOT NULL,
            address TEXT NOT NULL, PRIMARY KEY (vault_id, peer_device_id))").unwrap();
        let ip: IpAddr = "192.168.1.4".parse().unwrap();
        assert_eq!(served_peer_endpoint(&db, "android-vault", "phone", ip), SocketAddr::new(ip, 25364));
        db.execute("INSERT INTO sync_peer_endpoints VALUES ('android-vault', 'phone', '192.168.1.4:23492')", []).unwrap();
        assert_eq!(served_peer_endpoint(&db, "android-vault", "phone", ip), SocketAddr::new(ip, 23492));
        let moved: IpAddr = "192.168.1.9".parse().unwrap();
        assert_eq!(served_peer_endpoint(&db, "android-vault", "phone", moved), SocketAddr::new(moved, 25364));
    }

    #[test]
    fn endpoints_are_private_and_ports_match_java() {
        assert_eq!(sync_port("android-vault"), 25364);
        // L5: the second port is half the range away, wrapping inside 20000-32767.
        assert_eq!(fallback_sync_port("android-vault"), 31748);
        assert_eq!(legacy_sync_port("android-vault"), 23492, "the port older versions use");
        assert_eq!(
            endpoint("192.168.1.4", "android-vault").unwrap().port(),
            sync_port("android-vault")
        );
        assert!(endpoint("8.8.8.8:1234", "vault").is_err());
        assert!(endpoint("127.0.0.1:1234", "vault").is_err());
        assert!(endpoint("192.168.1.4:80", "vault").is_err());
    }
    #[test]
    fn a_pc_offline_through_a_rotation_gets_its_keys_from_the_package_set() {
        // Its own group ID: the keyring is process-wide and other tests use "vault-a".
        const VAULT: &str = "vault-rotation";
        let directory = std::env::temp_dir().join(format!("nuvori-rotation-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&directory).unwrap();
        let identity = crate::identity::DeviceIdentityStore::new(directory.join("device-identity-v1.json"));
        let local = identity.get_or_create().unwrap();
        let phone_key = SigningKey::from_bytes(&[17; 32]);
        let sign = |mut event: MembershipEvent| {
            let bytes = event.signing_bytes().unwrap();
            event.signature = URL_SAFE_NO_PAD.encode(phone_key.sign(&bytes).to_bytes());
            let mut digest = Sha256::new();
            digest.update(&bytes);
            digest.update(event.signature.as_bytes());
            event.hash = hex::encode(digest.finalize());
            event
        };
        let event = |sequence: u64, previous: &str, action: MembershipAction, subject: &str, key: String, epoch: u64| MembershipEvent {
            vault_id: VAULT.into(), sequence, format_version: 1, previous_hash: previous.into(), action,
            issuer_device_id: "phone".into(), subject_device_id: subject.into(), subject_public_key: key, key_epoch: epoch,
            signature: String::new(), hash: String::new() };
        let genesis = sign(event(1, GENESIS_HASH, MembershipAction::Genesis, "phone", URL_SAFE_NO_PAD.encode(phone_key.verifying_key().to_bytes()), 1));
        let add_pc = sign(event(2, &genesis.hash, MembershipAction::Add, &local.device_id, local.public_key_base64_url(), 1));
        let add_old = sign(event(3, &add_pc.hash, MembershipAction::Add, "removed",
            URL_SAFE_NO_PAD.encode(SigningKey::from_bytes(&[55; 32]).verifying_key().to_bytes()), 1));
        let remove = sign(event(4, &add_old.hash, MembershipAction::Remove, "removed", String::new(), 2));
        let events = vec![genesis, add_pc, add_old, remove.clone()];
        let verified = membership::verify(&events).unwrap();
        // This PC's statement is what the phone sealed to.
        let statement = identity.key_statement(VAULT).unwrap();
        assert!(statement.valid(VAULT, &local.public_key));
        let (s2, k2) = ([0xA2u8; 32], [0xB2u8; 32]);
        let sealed = crate::epoch_keys::seal_package_with(VAULT, 2, &local.device_id, &statement.public_key().unwrap(),
            &s2, &k2, &[0x41; 32], &[0x51; 12]);
        let mut set = crate::epoch_keys::PackageSet { vault_id: VAULT.into(), epoch: 2, remove_hash: remove.hash.clone(),
            packages: std::collections::BTreeMap::from([(local.device_id.clone(), URL_SAFE_NO_PAD.encode(&sealed))]),
            signature: String::new() };
        set.signature = URL_SAFE_NO_PAD.encode(phone_key.sign(&set.signing_bytes()).to_bytes());
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE local_sync_settings (id INTEGER PRIMARY KEY, vault_id TEXT NOT NULL);
            INSERT INTO local_sync_settings VALUES (1, 'vault-rotation');
            CREATE TABLE sync_group_state (vault_id TEXT NOT NULL, transport_secret BLOB NOT NULL, content_key BLOB NOT NULL);").unwrap();
        db.execute("INSERT INTO sync_group_state VALUES (?1, ?2, ?3)", params![VAULT, &[5u8; 32][..], &[4u8; 32][..]]).unwrap();
        // K(2) is derived from the package key and K(1) (H3): the package alone does not give it.
        let content2 = crate::epoch_keys::content_key_from(&[4u8; 32], VAULT, 2, &k2);
        // A change of epoch 2 before the keys: it waits.
        let plain = br#"{"group":{"id":"g2","name":"After","notes":"","folderType":""}}"#;
        let payload = crate::payload::encrypt_epoch(&*content2, 2, "group", VAULT, "m2", "g2", plain, [3; 12]).unwrap();
        let change = ChangeRecord::create(VAULT, "phone", 1, GENESIS_HASH, "m2", "group", "g2", ChangeKind::Upsert, 0,
            RecordVersion::from_entries([("phone", 1)]), "2026-11-23T00:00:00Z", payload.ciphertext, payload.nonce, "sig");
        assert!(matches!(crate::payload::decrypt(&[4u8; 32], &change), Err(crate::payload::PayloadError::MissingEpochKey(2))));
        let private = identity.x25519_private().unwrap();
        let mut forged = set.clone();
        forged.signature = URL_SAFE_NO_PAD.encode(SigningKey::from_bytes(&[9; 32]).sign(&forged.signing_bytes()).to_bytes());
        assert_eq!(crate::epoch_keys::accept_packages(&db, &events, &verified, &local.device_id, &private, &[forged]).unwrap(), 0);
        assert_eq!(crate::epoch_keys::accept_packages(&db, &events, &verified, &local.device_id, &private, &[set]).unwrap(), 1);
        assert_eq!(crate::payload::decrypt(&[4u8; 32], &change).unwrap(), plain);
        // The transport secret of epoch 2 is the random one, not the root's HMAC; epoch 3 chains from it.
        let random = crate::epoch_keys::random_secrets_in(&db, VAULT).unwrap();
        assert_eq!(*crate::membership_exit::transport_epoch_secret(&[5u8; 32], VAULT, 2, &random).unwrap(), s2.to_vec());
        // At the next unlock the stored keys come back into memory, for the vault that loads them.
        crate::epoch_keys::forget(VAULT);
        let owner = crate::epoch_keys::KeyringOwner::new();
        crate::epoch_keys::load(&db, &owner).unwrap();
        assert_eq!(*crate::epoch_keys::content_key(VAULT, 2).unwrap(), *content2);
        drop(owner);
        assert!(crate::epoch_keys::content_key(VAULT, 2).is_none());
        std::fs::remove_dir_all(directory).ok();
    }

    #[test]
    fn a_phone_marked_as_lost_adds_no_device_and_no_change_here() {
        let synthetic = synthetic_vault(0);
        let key = SigningKey::from_bytes(&[17; 32]);
        let change = |sequence: u64| {
            let mutation = uuid::Uuid::new_v4().to_string();
            let sealed = crate::payload::encrypt(&[4u8; 32], "entry", "vault-a", &mutation, "e1", b"{}").unwrap();
            ChangeRecord::create_signed_with("vault-a", "phone", sequence, GENESIS_HASH, mutation, "entry", "e1",
                ChangeKind::Upsert, 0, RecordVersion::from_entries([("phone", 1)]), "2026-11-23T00:00:00Z",
                sealed.ciphertext, sealed.nonce, |message| Ok::<_, ()>(ed25519_dalek::Signer::sign(&key, message).to_bytes()))
                .unwrap()
        };
        {
            let mut app = synthetic.state.lock().unwrap();
            let vault = app.unlocked.as_mut().unwrap();
            vault.mark_manager_lost().unwrap();
            assert!(vault.membership_status().unwrap().manager_lost);
            // The lost phone (or whoever holds it) adds a device: this PC keeps the history it had.
            let events = read_membership(vault.connection(), "vault-a").unwrap();
            let rogue = DeviceIdentity { device_id: "rogue".into(),
                public_key: SigningKey::from_bytes(&[99; 32]).verifying_key().to_bytes() };
            let mut remote = events.clone();
            remote.push(signed_member(remote.last(), &rogue));
            let verified = membership::verify(&remote).unwrap();
            persist_membership(vault.connection(), "vault-a", &events, &remote, &verified).unwrap();
            assert_eq!(read_membership(vault.connection(), "vault-a").unwrap().len(), 2);
            assert_eq!(crate::merge_join::cap(crate::merge_join::lost_freeze(vault.connection(), "vault-a").unwrap().as_ref(), remote).len(), 2);
        }
        // A change by the phone after its last known one is refused.
        let refused = store_received(&synthetic.state, &synthetic.membership, &change(1)).unwrap_err();
        assert!(refused.contains("marked as lost"), "{refused}");
        // "It's back": the same change is accepted again.
        synthetic.state.lock().unwrap().unlocked.as_mut().unwrap().undo_manager_lost().unwrap();
        store_received(&synthetic.state, &synthetic.membership, &change(1)).unwrap();
        std::fs::remove_dir_all(&synthetic.directory).ok();
    }

    #[test]
    fn android_operation_wire_round_trips() {
        let fixture: serde_json::Value =
            serde_json::from_str(include_str!("../fixtures/sync-foundation-v1.json")).unwrap();
        let operation: ChangeRecord = serde_json::from_value(fixture["change"].clone()).unwrap();
        let bytes = operation_wire(&operation).unwrap();
        assert_eq!(operation_from_wire(&bytes).unwrap(), operation);
        let encoded: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert!(encoded["recordVersionJson"].is_string());
        assert!(encoded.get("recordVersion").is_none());
    }
    #[test]
    fn two_windows_exchange_photos_and_relay_android_changes_in_eight_member_group() {
        let helper = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../pairing-helper/publish/Nuvori.PairingHelper.exe");
        assert!(helper.is_file(), "Build the pairing helper before running sync tests");
        let mut a = synthetic_vault(1);
        let mut b = synthetic_vault(1);
        let phone = DeviceIdentity { device_id: "phone".into(),
            public_key: SigningKey::from_bytes(&[17; 32]).verifying_key().to_bytes() };
        let mut history = vec![signed_member(None, &phone)];
        for device in [&a.local, &b.local] {
            history.push(signed_member(history.last(), device));
        }
        for index in 2..=6 {
            let device = DeviceIdentity { device_id: format!("phone-{index}"),
                public_key: SigningKey::from_bytes(&[30 + index; 32]).verifying_key().to_bytes() };
            history.push(signed_member(history.last(), &device));
        }
        assert_eq!(membership::verify(&history).unwrap().members.len(), 8);
        let extra = DeviceIdentity { device_id: "extra".into(),
            public_key: SigningKey::from_bytes(&[50; 32]).verifying_key().to_bytes() };
        let mut too_many = history.clone();
        too_many.push(signed_member(history.last(), &extra));
        assert!(membership::verify(&too_many).is_err());
        for device in [&mut a, &mut b] {
            let mut app = device.state.lock().unwrap();
            let db = app.unlocked.as_mut().unwrap().connection();
            db.execute("DELETE FROM sync_membership_events", []).unwrap();
            let verified = membership::verify(&history).unwrap();
            persist_membership(db, "vault-a", &[], &history, &verified).unwrap();
            device.membership = verified;
        }
        stage(&a, &[phone_change()]);
        let image = [b"\x89PNG\r\n\x1a\n".as_slice(), &vec![7u8; 100_000]].concat();
        let entry_id = {
            let mut app = a.state.lock().unwrap();
            let vault = app.unlocked.as_mut().unwrap();
            let entry = vault.save_entry(serde_json::json!({"type": "CARD", "title": "From PC A", "primaryValue": "4111"})).unwrap();
            let id = entry["id"].as_str().unwrap().to_owned();
            vault.add_entry_photo(&id, "image/png", &base64::engine::general_purpose::STANDARD.encode(&image)).unwrap();
            id
        };
        let (listener, address) = loopback_pair();
        let server_state = a.state.clone();
        let server_helper = helper.clone();
        let server = std::thread::spawn(move || {
            exchange_role(&server_state, &server_helper, &SyncTracker::default(), true,
                |_| listener.accept().map(|(stream, _)| stream).map_err(network_error))
        });
        let (client_report, complete) = exchange(&b.state, &helper, &SyncTracker::default(),
            |_| TcpStream::connect(address).map_err(network_error)).unwrap();
        let (server_report, server_complete) = server.join().unwrap().unwrap();
        assert!(complete && server_complete);
        // Each PC also sends its first Drive account claim ("off", spec 3.5).
        assert_eq!((client_report.sent, client_report.received), (2, 5));
        assert_eq!((server_report.sent, server_report.received), (5, 2));
        assert_eq!((client_report.photos_received, server_report.photos_sent), (1, 1));
        {
            let mut app = b.state.lock().unwrap();
            let vault = app.unlocked.as_mut().unwrap();
            assert_eq!(vault.list_notes().unwrap().len(), 2);
            assert_eq!(vault.connection().query_row("SELECT name FROM local_groups WHERE id = 'phone-folder'", [], |row| row.get::<_, String>(0)).unwrap(), "Phone notes");
            assert_eq!(vault.list_entry_photos(&entry_id).unwrap().len(), 1);
        }
        // Swap the initiator and retry the same history. Acknowledged changes are not duplicated.
        let (listener, address) = loopback_pair();
        let server_state = b.state.clone();
        let server_helper = helper.clone();
        let server = std::thread::spawn(move || {
            exchange_role(&server_state, &server_helper, &SyncTracker::default(), true,
                |_| listener.accept().map(|(stream, _)| stream).map_err(network_error))
        });
        let (report, complete) = exchange(&a.state, &helper, &SyncTracker::default(),
            |_| TcpStream::connect(address).map_err(network_error)).unwrap();
        assert!(server.join().unwrap().unwrap().1 && complete);
        assert_eq!((report.sent, report.received, report.photos_received), (0, 0, 0));
        for device in [a, b] {
            drop(device.state);
            std::fs::remove_dir_all(device.directory).unwrap();
        }
    }

    #[test]
    fn applied_changes_advance_ui_revision_after_ciphertext_was_already_received() {
        let synthetic = synthetic_vault(0);
        stage(&synthetic, &[phone_change()]);
        let mut app = synthetic.state.lock().unwrap();
        let vault = app.unlocked.as_mut().unwrap();
        let received_revision = vault.change_revision().unwrap();
        let operations = vault.connection().query_row("SELECT count(*) FROM sync_operations", [], |row| row.get::<_, u32>(0)).unwrap();
        apply_waiting(vault, "vault-a", &[4; 32]).unwrap();
        assert!(vault.change_revision().unwrap() > received_revision);
        assert_eq!(vault.connection().query_row("SELECT count(*) FROM sync_operations", [], |row| row.get::<_, u32>(0)).unwrap(), operations);
        drop(app);
        drop(synthetic.state);
        std::fs::remove_dir_all(synthetic.directory).unwrap();
    }

    #[test]
    fn an_unreadable_change_is_set_aside_and_the_rest_still_apply() {
        let synthetic = synthetic_vault(0);
        // An item whose type is not a well-formed type name (a blank title applies with Android's fallback, L6).
        // A well-formed unknown type, such as "FUTURE", is kept instead (unknown-types-v1, `item_types.rs`).
        let mut unreadable = login_entry("bad", "Broken");
        unreadable["type"] = "not a type".into();
        let blank = phone_op(1, GENESIS_HASH, "entry", "bad", RecordVersion::from_entries([("phone", 1)]), 0,
            serde_json::json!({"entry": unreadable, "groupIds": []}));
        let good = phone_op(2, &blank.hash, "entry", "good", RecordVersion::from_entries([("phone", 2)]), 0,
            serde_json::json!({"entry": login_entry("good", "Bank"), "groupIds": []}));
        stage(&synthetic, &[blank, good]);
        let mut app = synthetic.state.lock().unwrap();
        let vault = app.unlocked.as_mut().unwrap();
        apply_waiting(vault, "vault-a", &[4; 32]).expect("one unreadable change does not fail the pass");
        apply_waiting(vault, "vault-a", &[4; 32]).unwrap();
        let reported = status(vault).unwrap();
        assert_eq!((reported.waiting_to_apply, reported.set_aside), (1, 1));
        let titles: Vec<String> = vault.list_entries().unwrap().iter()
            .map(|entry| entry["title"].as_str().unwrap_or_default().to_owned()).collect();
        assert_eq!(titles, ["Bank"]);
        drop(app);
        drop(synthetic.state);
        std::fs::remove_dir_all(synthetic.directory).unwrap();
    }

    #[test]
    #[ignore = "requires a private local IPv4 interface"]
    fn group_sync_continues_after_an_offline_endpoint_and_reports_waiting_peers() {
        let ip = crate::discovery::local_addresses().into_iter().find(|ip| ip.is_ipv4()).unwrap();
        let helper = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../pairing-helper/publish/Nuvori.PairingHelper.exe");
        let a = synthetic_vault(1);
        let b = synthetic_vault(0);
        let phone = DeviceIdentity { device_id: "phone".into(),
            public_key: SigningKey::from_bytes(&[17; 32]).verifying_key().to_bytes() };
        let mut history = vec![signed_member(None, &phone)];
        for device in [&a.local, &b.local] { history.push(signed_member(history.last(), device)); }
        for device in [&a, &b] {
            let mut app = device.state.lock().unwrap();
            let db = app.unlocked.as_mut().unwrap().connection();
            db.execute("DELETE FROM sync_membership_events", []).unwrap();
            persist_membership(db, "vault-a", &[], &history, &membership::verify(&history).unwrap()).unwrap();
        }
        let offline = std::net::TcpListener::bind((ip, 0)).unwrap();
        let offline_address = offline.local_addr().unwrap();
        drop(offline);
        let failed = SyncTracker::default();
        assert_eq!(run(&a.state, &helper, "", &failed, &[offline_address], false).unwrap_err(), UNREACHABLE);
        assert_eq!(failed.consecutive_failures(), 1, "one failed group check counts once, not once per candidate plus once per group");
        assert!(!failed.state.lock().unwrap().last_attempt.is_empty());
        // Opening Nuvori away from the other devices is not a failure: no count, no error.
        let opened = SyncTracker::default();
        assert_eq!(run(&a.state, &helper, "", &opened, &[offline_address], true).unwrap_err(), UNREACHABLE);
        assert_eq!(opened.consecutive_failures(), 0);
        assert!(opened.state.lock().unwrap().last_error.is_empty());
        assert_eq!(opened.state.lock().unwrap().phase, Phase::Idle);
        let busy_listener = std::net::TcpListener::bind((ip, 0)).unwrap();
        let busy_address = busy_listener.local_addr().unwrap();
        let busy_server = std::thread::spawn(move || {
            let stream = busy_listener.accept().unwrap().0;
            reply_busy(stream);
        });
        let busy = SyncTracker::default();
        assert_eq!(run(&a.state, &helper, "", &busy, &[busy_address, offline_address], false).unwrap_err(), BUSY);
        busy_server.join().unwrap();
        assert_eq!(busy.consecutive_failures(), 0, "busy peers are reachable and do not extend failure backoff");
        // A phone from 2.3.5 checks the proof first and may then answer busy (review L-20).
        let late_listener = std::net::TcpListener::bind((ip, 0)).unwrap();
        let late_address = late_listener.local_addr().unwrap();
        let late_server = std::thread::spawn(move || {
            let stream = late_listener.accept().unwrap().0;
            let mut frames = SyncFrames::new(stream.try_clone().unwrap(), stream);
            frames.send(&[7; 32], 4096).unwrap();
            frames.receive(4096).unwrap();
            frames.send(BUSY_REPLY, 4096).unwrap();
        });
        let late = SyncTracker::default();
        assert_eq!(run(&a.state, &helper, "", &late, &[late_address, offline_address], false).unwrap_err(), BUSY);
        late_server.join().unwrap();
        assert_eq!(late.consecutive_failures(), 0, "busy after the proof is busy, not a rejection");
        let listener = std::net::TcpListener::bind((ip, 0)).unwrap();
        let address = listener.local_addr().unwrap();
        let server_state = b.state.clone();
        let server_helper = helper.clone();
        let server = std::thread::spawn(move || serve(&server_state, &server_helper,
            listener.accept().unwrap().0, &SyncTracker::default()));
        let tracker = SyncTracker::default();
        let report = run(&a.state, &helper, "", &tracker, &[offline_address, address], false).unwrap();
        server.join().unwrap().unwrap();
        assert_eq!((report.sent, report.peers_checked, report.peers_waiting), (1, 1, 1));
        assert_eq!(tracker.consecutive_failures(), 0);
        assert_eq!(b.state.lock().unwrap().unlocked.as_ref().unwrap().list_notes().unwrap().len(), 1);
        for device in [a, b] {
            drop(device.state);
            std::fs::remove_dir_all(device.directory).unwrap();
        }
    }

    #[test]
    fn unrelated_incoming_probe_does_not_replace_successful_sync_status() {
        let synthetic = synthetic_vault(0);
        let helper = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../pairing-helper/publish/Nuvori.PairingHelper.exe");
        let tracker = std::sync::Arc::new(SyncTracker::default());
        tracker.succeed();
        let (listener, address) = loopback_pair();
        let server_state = synthetic.state.clone();
        let server_tracker = tracker.clone();
        let server = std::thread::spawn(move || serve(&server_state, &helper,
            listener.accept().unwrap().0, &server_tracker));
        let stream = TcpStream::connect(address).unwrap();
        let mut frames = SyncFrames::new(stream.try_clone().unwrap(), stream);
        assert_eq!(frames.receive(4096).unwrap().len(), 32);
        frames.send(URL_SAFE_NO_PAD.encode([0; 32]).as_bytes(), 4096).unwrap();
        assert_eq!(server.join().unwrap().unwrap_err(), REJECTED);
        assert_eq!(tracker.state.lock().unwrap().phase, Phase::Done);
        drop(synthetic.state);
        std::fs::remove_dir_all(synthetic.directory).unwrap();
    }

    /// Run with WindowsInteropSyncTest on an emulator and adb forward tcp:18474 tcp:18474.
    #[test]
    #[ignore = "requires the Android emulator interoperability instrumentation test"]
    fn android_emulator_sync_interop() {
        let helper = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../pairing-helper/publish/Nuvori.PairingHelper.exe");
        let fixture = synthetic_vault(0);
        let bootstrap = std::net::TcpListener::bind("127.0.0.1:18472").unwrap();
        let listener = std::net::TcpListener::bind("127.0.0.1:18473").unwrap();
        bootstrap.set_nonblocking(true).unwrap();
        let deadline = Instant::now() + Duration::from_secs(180);
        eprintln!("Android interoperability host ready on 18472");
        let stream = loop {
            if let Ok((stream, _)) = bootstrap.accept() { break stream; }
            assert!(Instant::now() < deadline, "Android instrumentation did not connect");
            std::thread::sleep(Duration::from_millis(100));
        };
        stream.set_nonblocking(false).unwrap();
        stream.set_read_timeout(Some(Duration::from_secs(90))).unwrap();
        let mut control = SyncFrames::new(stream.try_clone().unwrap(), stream);
        let entry_id = {
            let mut app = fixture.state.lock().unwrap();
            let vault = app.unlocked.as_mut().unwrap();
            vault.save_note(None, "Windows offline edit", "Windows body", Some(vec![])).unwrap().id
        };
        control.send(serde_json::json!({"deviceId": fixture.local.device_id,
            "publicKey": fixture.local.public_key_base64_url(), "entryId": entry_id}).to_string().as_bytes(), MAX_FRAME).unwrap();
        let history: Vec<MembershipEvent> = serde_json::from_slice(&control.receive(MAX_FRAME).unwrap()).unwrap();
        let accepted = membership::verify(&history).unwrap();
        {
            let mut app = fixture.state.lock().unwrap();
            let db = app.unlocked.as_mut().unwrap().connection();
            db.execute("DELETE FROM sync_membership_events", []).unwrap();
            db.execute("DELETE FROM sync_memberships", []).unwrap();
            persist_membership(db, "vault-a", &[], &history, &accepted).unwrap();
        }
        control.send(b"ready", MAX_FRAME).unwrap();
        let (report, complete) = exchange_role(&fixture.state, &helper, &SyncTracker::default(), true,
            |_| listener.accept().map(|(stream, _)| stream).map_err(network_error))
            .expect("Android client must complete an authenticated Windows server exchange");
        assert!(complete);
        assert_eq!((report.sent, report.received), (1, 1));
        {
            let mut app = fixture.state.lock().unwrap();
            let vault = app.unlocked.as_mut().unwrap();
            assert!(vault.list_notes().unwrap().iter().any(|note| note.title == "Android offline edit"));
            vault.save_note(Some(&entry_id), "Windows later edit", "Windows body", Some(vec![])).unwrap();
        }
        control.send(b"received", MAX_FRAME).unwrap();
        assert_eq!(control.receive(MAX_FRAME).unwrap(), b"listening");
        let (report, complete) = exchange(&fixture.state, &helper, &SyncTracker::default(),
            |_| TcpStream::connect("127.0.0.1:18474").map_err(network_error))
            .expect("Windows client must complete an authenticated Android server exchange");
        assert!(complete);
        assert_eq!((report.sent, report.received), (1, 1));
        {
            let mut app = fixture.state.lock().unwrap();
            let vault = app.unlocked.as_mut().unwrap();
            assert!(vault.list_notes().unwrap().iter().any(|note| note.title == "Android later edit"));
            assert!(waiting(vault.connection(), "vault-a").unwrap().is_empty());
        }
        control.send(b"complete", MAX_FRAME).unwrap();
        drop(fixture.state);
        std::fs::remove_dir_all(fixture.directory).unwrap();
    }

    #[test]
    fn confirmed_peer_route_is_saved_and_public_addresses_are_rejected() {
        let synthetic = synthetic_vault(0);
        {
            let mut app = synthetic.state.lock().unwrap();
            let vault = app.unlocked.as_mut().unwrap();
            let address: SocketAddr = "192.168.1.20:26578".parse().unwrap();
            remember_peer_endpoint(vault, "test-vault", "phone", address).unwrap();
            remember_peer_endpoint(vault, "test-vault", "phone", "8.8.8.8:26578".parse().unwrap()).unwrap();
            let saved: String = vault.connection().query_row(
                "SELECT address FROM sync_peer_endpoints WHERE peer_device_id = 'phone'", [], |row| row.get(0)).unwrap();
            assert_eq!(saved, address.to_string());
        }
        drop(synthetic.state);
        std::fs::remove_dir_all(synthetic.directory).unwrap();
    }

    /// M7: a connecting device proves membership before it may take the sync lock. A stranger
    /// never holds it, and a member that proved while a pass runs gets busy after the proof.
    #[test]
    fn the_sync_lock_is_taken_only_after_the_membership_proof() {
        let helper = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../pairing-helper/publish/Nuvori.PairingHelper.exe");
        let a = synthetic_vault(1);
        let b = synthetic_vault(0);
        let phone = DeviceIdentity { device_id: "phone".into(),
            public_key: SigningKey::from_bytes(&[17; 32]).verifying_key().to_bytes() };
        let mut history = vec![signed_member(None, &phone)];
        for device in [&a.local, &b.local] { history.push(signed_member(history.last(), device)); }
        for device in [&a, &b] {
            let mut app = device.state.lock().unwrap();
            let db = app.unlocked.as_mut().unwrap().connection();
            db.execute("DELETE FROM sync_membership_events", []).unwrap();
            persist_membership(db, "vault-a", &[], &history, &membership::verify(&history).unwrap()).unwrap();
        }
        let gate = std::sync::Arc::new(Mutex::new(()));
        // A stranger: while it stalls before the proof, the lock stays free; a wrong proof is refused.
        let (listener, address) = loopback_pair();
        let (server_state, server_helper, server_gate) = (b.state.clone(), helper.clone(), gate.clone());
        let server = std::thread::spawn(move || serve_proved(&server_state, &server_helper,
            listener.accept().unwrap().0, &SyncTracker::default(), Some(&server_gate)));
        let stranger = TcpStream::connect(address).unwrap();
        let mut frames = SyncFrames::new(stranger.try_clone().unwrap(), stranger);
        assert_eq!(frames.receive(4096).unwrap().len(), 32);
        assert!(gate.try_lock().is_ok(), "no lock before the proof");
        frames.send(URL_SAFE_NO_PAD.encode([9u8; 32]).as_bytes(), 4096).unwrap();
        let (result, proved) = server.join().unwrap();
        assert_eq!((result.unwrap_err(), proved), (REJECTED.to_owned(), false));
        // A member while this PC's own pass holds the lock: busy after the proof, counted as proved.
        let held = gate.lock().unwrap();
        let (listener, address) = loopback_pair();
        let (server_state, server_helper, server_gate) = (b.state.clone(), helper.clone(), gate.clone());
        let server = std::thread::spawn(move || serve_proved(&server_state, &server_helper,
            listener.accept().unwrap().0, &SyncTracker::default(), Some(&server_gate)));
        let error = exchange(&a.state, &helper, &SyncTracker::default(),
            |_| TcpStream::connect(address).map_err(network_error)).unwrap_err();
        assert_eq!(error, BUSY);
        let (result, proved) = server.join().unwrap();
        assert_eq!((result.unwrap_err(), proved), (BUSY.to_owned(), true));
        drop(held);
        for device in [a, b] {
            drop(device.state);
            std::fs::remove_dir_all(device.directory).unwrap();
        }
    }

    #[test]
    fn busy_peer_keeps_local_changes_and_enrollment() {
        let fixture = synthetic_vault(1);
        let helper = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../pairing-helper/publish/Nuvori.PairingHelper.exe");
        let (listener, address) = loopback_pair();
        let server = std::thread::spawn(move || {
            let stream = listener.accept().unwrap().0;
            reply_busy(stream);
        });
        let error = exchange(&fixture.state, &helper, &SyncTracker::default(),
            |_| TcpStream::connect(address).map_err(network_error)).unwrap_err();
        server.join().unwrap();
        assert_eq!(error, BUSY);
        let app = fixture.state.lock().unwrap();
        let vault = app.unlocked.as_ref().unwrap();
        assert!(vault.is_enrolled().unwrap());
        assert_eq!(vault.local_change_count().unwrap(), 1);
        drop(app);
        drop(fixture.state);
        std::fs::remove_dir_all(fixture.directory).unwrap();
    }

    /// Android sends `busy1` (`MembershipWire.BUSY`); Windows up to 2.1.6 sent `busy`.
    #[test]
    fn busy_word_matches_android_and_older_windows() {
        let helper = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../pairing-helper/publish/Nuvori.PairingHelper.exe");
        for word in [b"busy1".as_slice(), b"busy".as_slice()] {
            let fixture = synthetic_vault(1);
            let (listener, address) = loopback_pair();
            let server = std::thread::spawn(move || {
                let stream = listener.accept().unwrap().0;
                SyncFrames::new(io::empty(), stream).send(word, 4096).unwrap();
            });
            let error = exchange(&fixture.state, &helper, &SyncTracker::default(),
                |_| TcpStream::connect(address).map_err(network_error)).unwrap_err();
            server.join().unwrap();
            assert_eq!(error, BUSY, "{:?} is a busy reply", std::str::from_utf8(word));
            drop(fixture.state);
            std::fs::remove_dir_all(fixture.directory).unwrap();
        }
        // What this PC sends is the word a phone accepts.
        let (listener, address) = loopback_pair();
        let server = std::thread::spawn(move || reply_busy(listener.accept().unwrap().0));
        let stream = TcpStream::connect(address).unwrap();
        let sent = SyncFrames::new(stream, io::sink()).receive(4096).unwrap();
        server.join().unwrap();
        assert_eq!(sent, b"busy1");
    }

    /// A pass dials at most a few discovered addresses that aren't already targets, this group's
    /// ports first, so devices outside the group that answer slowly can't stretch a pass for long.
    #[test]
    fn a_pass_dials_a_few_discovered_addresses_this_groups_ports_first() {
        let vault = "android-vault";
        let at = |host: u8, port: u16| SocketAddr::from(([192, 168, 1, host], port));
        let ours = sync_port(vault);
        let other = if ours == 20_001 { 20_002 } else { 20_001 };
        let saved = vec![at(2, ours)];
        let mut discovered: Vec<SocketAddr> = (10..30).map(|host| at(host, other)).collect();
        discovered.push(at(2, ours));
        discovered.push(at(40, ours));
        discovered.push(at(40, ours));
        let picked = discovered_targets(&discovered, &saved, vault);
        assert_eq!(picked.len(), MAX_DISCOVERED_PER_PASS);
        assert_eq!(picked[0], at(40, ours), "a new address on this group's port comes first, once");
        assert!(!picked.contains(&at(2, ours)), "a saved address is not dialled twice");
        assert_eq!(picked[1..], discovered[..MAX_DISCOVERED_PER_PASS - 1], "then the rest, in the advertised order");
        assert!(discovered_targets(&[], &saved, vault).is_empty());
    }

    /// A device this PC dials that never finishes its challenge is given up on at the deadline,
    /// however slowly it sends, and counts as not answering (not as busy).
    #[test]
    fn a_dialled_device_that_stalls_before_its_answer_is_dropped_at_the_deadline() {
        let synthetic = synthetic_vault(0);
        let helper = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../pairing-helper/publish/Nuvori.PairingHelper.exe");
        let (listener, address) = loopback_pair();
        let stranger = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            // A 32-byte challenge announced, then one byte every 2 s: no read waits long.
            stream.write_all(&32u32.to_be_bytes()).unwrap();
            for _ in 0..16 {
                if stream.write_all(&[0]).is_err() { break; }
                std::thread::sleep(Duration::from_secs(2));
            }
        });
        let started = Instant::now();
        let result = exchange(&synthetic.state, &helper, &SyncTracker::default(), |_| {
            TcpStream::connect(address).map_err(network_error)
        });
        assert_eq!(result.unwrap_err(), UNREACHABLE);
        assert!(started.elapsed() >= DIAL_PROOF_DEADLINE && started.elapsed() < DIAL_PROOF_DEADLINE + Duration::from_secs(5));
        stranger.join().unwrap();
        drop(synthetic.state);
        std::fs::remove_dir_all(synthetic.directory).unwrap();
    }

    /// Sync windows: a window's retries are for devices not reached since it opened, either way.
    #[test]
    fn a_window_counts_devices_reached_since_it_opened() {
        let tracker = SyncTracker::default();
        let peers = std::collections::BTreeSet::from(["pixel".to_owned(), "tablet".to_owned()]);
        let now = 2_000;
        assert!(tracker.reached_all_since(&std::collections::BTreeSet::new(), 1_000, now), "no devices: nothing to reach");
        assert!(!tracker.reached_all_since(&peers, 1_000, now));
        tracker.device_succeeded_at("pixel", 900);
        tracker.device_succeeded_at("tablet", 1_500);
        assert!(!tracker.reached_all_since(&peers, 1_000, now), "the phone was reached before the window opened");
        tracker.device_succeeded_at("pixel", 1_000);
        assert!(tracker.reached_all_since(&peers, 1_000, now));
        assert!(!tracker.reached_all_since(&peers, 1_001, now));
        // The clock was set back below the stored times: they don't count, so the window still dials.
        assert!(!tracker.reached_all_since(&peers, 1_000, 1_200));
        // A device that left the group is forgotten.
        tracker.keep_devices(&std::collections::BTreeSet::from(["pixel".to_owned()]));
        assert!(!tracker.reached_all_since(&peers, 1_000, now));
    }

    /// The Sync page's last window: the devices reached since it opened, over all its passes.
    #[test]
    fn the_last_window_names_the_devices_reached_in_it() {
        let tracker = SyncTracker::default();
        assert_eq!(tracker.last_window(), None);
        tracker.device_succeeded_at("pixel", 900);
        tracker.window_pass_ended_at(1_000, 1_100);
        assert_eq!(tracker.last_window(), Some(crate::sync_windows::LastWindow { start_ms: 1_000, reached: vec![] }),
            "reached before the window opened");
        tracker.device_succeeded_at("tablet", 1_150);
        tracker.window_pass_ended_at(1_000, 1_200);
        tracker.device_succeeded_at("pixel", 1_250);
        tracker.window_pass_ended_at(1_000, 1_300);
        assert_eq!(tracker.last_window().unwrap().reached, ["tablet", "pixel"]);
        // A device that left the group is forgotten here too.
        tracker.keep_devices(&std::collections::BTreeSet::from(["pixel".to_owned()]));
        assert_eq!(tracker.last_window().unwrap().reached, ["pixel"]);
        // The next window starts over.
        tracker.window_pass_ended_at(1_900, 1_950);
        assert_eq!(tracker.last_window(), Some(crate::sync_windows::LastWindow { start_ms: 1_900, reached: vec![] }));
    }
}
