import { ConfirmProvider } from "./app/confirm";
import { useEffect } from "react";
import { UpdateNotice } from "./pages/UpdateCheck";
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
  if (!ready) return <SplashScreen />;
  return unlocked ? <><Shell /><UpdateNotice /></> : <UnlockPage />;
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
