# Keep syncing while Nuvori is locked (Windows)

A setting on the Sync page, **off by default**. When it's on, phones and PCs on the same Wi-Fi can
keep syncing with this PC while Nuvori is locked. Their changes are kept, still encrypted, and show
up in the vault after you unlock. This is the Windows counterpart of the Android app's locked sync
(`LockedSyncStore.kt`).

Setting text: "Your phones can sync with this PC over Wi-Fi while Nuvori is locked. Their changes
show here after you unlock. Nuvori keeps its sync keys on this PC, protected by your Windows
account, so anyone signed in to your Windows account could sync as this PC. They still can't open
your entries."

## What Nuvori keeps while locked

When the vault locks with the setting on, Nuvori copies what a Wi-Fi session needs into a separate
file, `locked-sync.db`, next to the vault (`src-tauri/src/locked_sync.rs`):

- the group's transport secrets: the epoch 1 secret and the random secret of each newer key epoch.
  These let a device take part in a sync session. They are not the keys that open entries;
- the signed member list and its history, the "Mark as lost" state, the sealed key packages and key
  statements this PC relays;
- the changes a paired device may still need, and the changes received while locked. Their
  contents stay encrypted with the group's content keys. Their outside is readable: which device
  made each change, when, its order, the item id and kind (for example a login or a note), and
  whether it saves or deletes;
- what this PC knows about each paired device: name, last known address, progress, features, last
  contact.

It never holds the vault key, a content key or an item. `locked-sync.db` is a SQLCipher database
with its own random key. That key is stored in `locked-sync.key`, sealed with Windows DPAPI for the
current Windows user (with Nuvori's own entropy), and is in memory only while the copy is open.

This PC's device identity (its signing key and key agreement key) was already stored with DPAPI
before this setting existed, and is usable without the master password whether the setting is on
or off.

## What runs while locked

- The Wi-Fi listener, if automatic sync is on.
- Dialling paired devices at the group's sync windows, if automatic sync is on.
- In a session: changes received are checked (signature, chain, member list) and queued, still
  encrypted. Changes already written on this PC and changes it relays are sent. Package sets are
  kept and relayed. If a new key epoch was sealed to this PC, only its transport secret is opened.

Nothing is decrypted or applied while locked. Google Drive sync, photo requests, a master password
switch, conflict handling, schedule changes and anything else that needs the vault key wait for
unlock. The lock screen, auto lock (15 idle minutes, Windows lock, sleep) and every screen and
command that needs the master password behave exactly as with the setting off.

At unlock Nuvori checks the queued changes again, stores them in the vault, applies them as usual,
and deletes the copy. It is made again at the next lock. A single change that fails its check is
dropped with the rest of its author's chain, and the devices send it again.

The vault never trusts the copy's structure: only fixed tables are read, only the columns the
vault itself declares are copied (names quoted), and no SQL text from the copy runs on the vault.
Someone who rewrites the copy can at most change the device details it holds (progress, address,
features), which devices report again at the next session; queued changes are checked again as
above.

If the merge itself fails (for example the vault can't be written), the copy is kept as
`locked-sync-kept-<n>.db` with its sealed key, and tried again at each unlock, before the newest
copy, until it merges. A phone may have cleaned up history this PC acknowledged while locked, so
it couldn't send those changes again. The Sync page shows "Some changes received while locked
couldn't be added yet. They'll be tried again at the next unlock." At most 3 are kept; past that
the oldest goes. A kept copy brings back only the last contact and the last sync time, never older
device details the vault has learned since.

The copy is made while Nuvori locks (also at sleep), so it takes at most the newest 2048 changes of
each device's history. A paired device further behind than that, or one that never reported what
it has, gets those older changes after unlock.

The queue holds at most 2048 changes or 32 MB. When it is full, phones see "Unlock Nuvori on this
PC to receive more changes." and keep their changes until the next session.

## What someone could get while Nuvori is locked

The person to think about is someone signed in to your Windows account, or malware running as you.
DPAPI protects against other Windows users and against someone who only has the disk without your
Windows password. It does not protect against anything running as you.

| | Setting off | Setting on |
|---|---|---|
| Read your entries, passwords, notes, photos | No | No |
| The vault key or a content key | No | No |
| This PC's device identity (signing key) | Yes, already today | Yes |
| The group's transport secrets | No, they are inside the vault | Yes |
| Sync with your phones as this PC over Wi-Fi | No | Yes |
| See the outside of changes (who, when, item ids and kinds, how many) | No | Yes, from the copy and from phones |
| Send changes as this PC that phones keep | No | Yes, but without a content key they can't make a change that opens, so at most they can disturb syncing from this PC |
| See member names and last known device addresses | No | Yes |

If this PC manages the group, its signing key can also sign member list changes, such as adding a
device. That is possible today with the setting off too, but with the setting on the same person
can also deliver such a change to your phones over Wi-Fi. A device added that way gets no key to
open entries from this PC, which holds none while locked.

**After a restart:** the copy and its sealed key stay on disk. When you sign in to Windows and
Nuvori starts, it opens the copy and keeps syncing while locked. Before you sign in to Windows, the
copy can't be opened. With the setting off, nothing sync related can be opened without the master
password (or Windows Hello).

**When the copy is deleted:** at unlock once it merged, when you turn the setting off, when you
start fresh or reset the vault, and when the copy can't be opened (it is then deleted and Nuvori
syncs only while unlocked until the next lock). Kept copies (above) go when they merge, when you
turn the setting off, and when you start fresh or reset the vault.

## Why it's off by default

With it off, a locked Nuvori gives nothing sync related to someone who has your Windows session but
not your master password. With it on, that person can sync as this PC, see the outside of your
changes and disturb syncing, though they still can't read entries. Turn it on only on a PC whose
Windows account you trust, for example one with a sign-in password or PIN that only you know.

## Limits

- Wi-Fi only. Google Drive runs again after unlock.
- If this PC was removed from the group, it learns that after unlock.
- If the vault is waiting on a master password switch, or this PC isn't an active member, no copy
  is made and the PC syncs only while unlocked.
- Photos aren't requested while locked; photos already on this PC are still served.

## Compatibility

No new change type, frame or field on the wire. A locked PC speaks the same session protocol as an
unlocked one, so devices on the current release see no difference. The only new stored data is
local: the table `local_locked_sync` in the vault (the setting) and the files `locked-sync.db`,
`locked-sync.key` and any `locked-sync-kept-<n>.db` and `.key`, which older builds ignore.
