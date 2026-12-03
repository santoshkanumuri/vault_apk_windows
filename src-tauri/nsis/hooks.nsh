; Nuvori's hooks for Tauri's NSIS installer (tauri.conf.json > bundle > windows > nsis >
; installerHooks). Checked against installer.nsi of tauri-bundler 2.9.4, which
; @tauri-apps/cli 2.11.5 builds with. Recheck the order below after a Tauri CLI update.
;
; %APPDATA%\com.nuvori.desktop is the vault folder: the encrypted vault, its key files, this
; PC's device identity, sync state and Nuvori's settings. The Microsoft Store build opens the
; same folder. Tauri's uninstaller deletes it, together with %LOCALAPPDATA%\com.nuvori.desktop,
; when "Delete the application data" is ticked. These hooks take that box over, so it never
; deletes the vault:
;
; - NSIS_HOOK_PREUNINSTALL runs first in Section Uninstall. It keeps the box's state for
;   Nuvori and clears $DeleteAppDataCheckboxState, so Tauri's own RmDir lines never run.
; - NSIS_HOOK_POSTUNINSTALL runs last, after Tauri has closed a running Nuvori and removed the
;   program. When the box was ticked, and this is not an update, it deletes only what Nuvori
;   rebuilds by itself: %LOCALAPPDATA%\com.nuvori.desktop (WebView2's folder: its caches and
;   the window's own preferences, such as the theme and recent items) and diagnostics.log.
;   It also clears the installer's own registry values, as Tauri does.
;
; The box's label says so: deleteAppData in nsis/English.nsh.

Var NuvoriDeleteCache

!macro NSIS_HOOK_PREUNINSTALL
  StrCpy $NuvoriDeleteCache $DeleteAppDataCheckboxState
  StrCpy $DeleteAppDataCheckboxState 0
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  !if "${BUNDLEID}" == ""
    !error "BUNDLEID is empty"
  !endif
  ${If} $NuvoriDeleteCache = 1
  ${AndIf} $UpdateMode <> 1
    ; The install location and language the installer remembers.
    DeleteRegKey SHCTX "${MANUPRODUCTKEY}"
    DeleteRegKey /ifempty SHCTX "${MANUKEY}"
    DeleteRegValue HKCU "${MANUPRODUCTKEY}" "Installer Language"
    DeleteRegKey /ifempty HKCU "${MANUPRODUCTKEY}"
    DeleteRegKey /ifempty HKCU "${MANUKEY}"

    SetShellVarContext current
    RmDir /r "$LOCALAPPDATA\${BUNDLEID}"
    Delete "$APPDATA\${BUNDLEID}\diagnostics.log"
  ${EndIf}
!macroend
