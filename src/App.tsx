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
import { useVault, VaultProvider } from "./app/vault";
import { SplashScreen, UnlockPage } from "./pages/Unlock";
import { CardCodeCheckProvider } from "./pages/items/CardSecurityCode";

function Gate() {
  const { ready, unlocked } = useVault();
  const { reset } = useRouter();
  // Forget history, scroll positions, and filters whenever the vault closes.
  useEffect(() => { if (!unlocked) reset(); }, [unlocked, reset]);
  // An update reminder, when one is waiting, opens in place of Home right after unlock.
  const homeReady = useUpdateReminderAtUnlock(unlocked);
  if (!ready) return <SplashScreen />;
  if (!unlocked) return <UnlockPage />;
  return homeReady ? <><Shell /><UpdateNotice /></> : null;
}

export default function App() {
  return (
    <ThemeProvider>
      <PreferencesProvider>
        <ToastProvider>
          <ConfirmProvider>
            <VaultProvider>
              <SiteIconsProvider>
                <CardCodeCheckProvider>
                  <RouterProvider>
                    <Gate />
                  </RouterProvider>
                </CardCodeCheckProvider>
              </SiteIconsProvider>
            </VaultProvider>
          </ConfirmProvider>
        </ToastProvider>
      </PreferencesProvider>
    </ThemeProvider>
  );
}
