//! Whether Windows sets its clock automatically (Settings > Time & language > Date & time > Set
//! time automatically). Phones find this PC at sync windows worked out from the clock
//! (`sync_windows.rs`), so a clock that drifts makes them miss it; the Sync page then says so.
//!
//! That switch writes the Windows Time service's `Type` value: `NoSync` when off, `NTP` (or
//! `NT5DS`, `AllSync` on a domain) when on. Read-only, from a key every user may read. A value
//! that can't be read counts as on, so the page never warns without reason.

/// True when the Windows Time service's `Type` says the clock isn't synchronized.
pub fn no_sync(service_type: Option<&str>) -> bool {
    service_type.is_some_and(|value| value.trim().eq_ignore_ascii_case("NoSync"))
}

/// True when "Set time automatically" is off on this PC.
pub fn automatic_time_off() -> bool {
    no_sync(w32time_type().as_deref())
}

fn w32time_type() -> Option<String> {
    use windows::{
        Win32::{
            Foundation::ERROR_SUCCESS,
            System::Registry::{HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ, RegGetValueW},
        },
        core::w,
    };
    let key = w!(r"SYSTEM\CurrentControlSet\Services\W32Time\Parameters");
    let mut buffer = [0_u16; 64];
    let mut size = (buffer.len() * 2) as u32;
    let status = unsafe {
        RegGetValueW(HKEY_LOCAL_MACHINE, key, w!("Type"), RRF_RT_REG_SZ, None,
            Some(buffer.as_mut_ptr().cast()), Some(&mut size))
    };
    if status != ERROR_SUCCESS {
        return None;
    }
    let units = (size as usize / 2).min(buffer.len());
    let end = buffer[..units].iter().position(|&unit| unit == 0).unwrap_or(units);
    Some(String::from_utf16_lossy(&buffer[..end]))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_no_sync_means_the_clock_is_not_set_automatically() {
        assert!(no_sync(Some("NoSync")));
        assert!(no_sync(Some("nosync")));
        assert!(no_sync(Some(" NoSync ")));
        for value in ["NTP", "NT5DS", "AllSync", ""] {
            assert!(!no_sync(Some(value)), "{value}");
        }
        assert!(!no_sync(None), "unreadable counts as on");
    }
}
