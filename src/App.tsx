import { ConfirmProvider } from "./app/confirm";
import { useEffect } from "react";
import { UpdateNotice } from "./pages/UpdateCheck";
import { useUpdateReminderAtUnlock } from "./pages/UpdateReminders";
import { RouterProvider, useRouter } from "./app/router";
import { PreferencesProvider } from "./app/settings";
import { Shell } from "./app/Shell";
import { ThemeProvider } from "./app/theme";
import { ToastProvider } from "./app/toast";
import { SiteIconsProvider } from "./app/siteIcons";
import { CoversProvider } from "./app/covers";
import { useVault, VaultProvider } from "./app/vault";
import { readLastScreen } from "./lib/lastScreen";
import { SplashScreen, UnlockPage } from "./pages/Unlock";
import { CardCodeCheckProvider } from "./pages/items/CardSecurityCode";
import { LockProvider } from "./pages/lock/LockProvider";
import { PinsProvider } from "./pages/pins/PinsProvider";

function Gate() {
  const { ready, unlocked } = useVault();
  const { reset, restore } = useRouter();
  // Forget history, scroll positions, and filters whenever the vault closes. On unlock, and when
  // the window opens again from the tray, go back to the page that was open (lib/lastScreen.ts).
  useEffect(() => {
    if (!unlocked) { reset(); return; }
    const last = readLastScreen();
    if (last) restore(last);
  }, [unlocked, reset, restore]);
  // An update reminder, when one is waiting, opens in place of Home right after unlock.
  const homeReady = useUpdateReminderAtUnlock(unlocked);
  if (!ready) return <SplashScreen />;
  if (!unlocked) return <UnlockPage />;
  return homeReady ? <LockProvider><PinsProvider><Shell /><UpdateNotice /></PinsProvider></LockProvider> : null;
}

export default function App() {
  return (
    <ThemeProvider>
      <PreferencesProvider>
        <ToastProvider>
          <ConfirmProvider>
            <VaultProvider>
              <SiteIconsProvider>
                <CoversProvider>
                  <CardCodeCheckProvider>
                    <RouterProvider>
                      <Gate />
                    </RouterProvider>
                  </CardCodeCheckProvider>
                </CoversProvider>
              </SiteIconsProvider>
            </VaultProvider>
          </ConfirmProvider>
        </ToastProvider>
      </PreferencesProvider>
    </ThemeProvider>
  );
}
