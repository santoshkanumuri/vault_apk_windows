import { ExternalLink } from "lucide-react";
import { Button } from "../../components/Button";
import { StatusBanner } from "../../components/Status";
import { useToast } from "../../app/toast";
import { call, type PairingStatus } from "../../lib/api";
import { suggestsHotspot } from "../../lib/pairingNetwork";
import { pairingNetworkText as words } from "../../text/pairing-network";

/**
 * Under a pairing that failed because the phone never answered: some Wi-Fi networks keep devices
 * apart, and the phone's hotspot gets around that. The button opens Windows' Wi-Fi settings through
 * the backend's fixed list of settings pages (`windows_settings_uri` in lib.rs).
 */
export function PairingNetworkHint({ status }: { status: PairingStatus }) {
  const toast = useToast();
  if (!suggestsHotspot(status)) return null;

  const openWifiSettings = async () => {
    try {
      await call<void>("open_windows_settings", { page: "wifi" });
    } catch (failure) {
      toast.error(failure, words.couldntOpen);
    }
  };

  return (
    <StatusBanner kind="info" title={words.title}
      action={<Button size="sm" icon={ExternalLink} onClick={() => void openWifiSettings()}>{words.openWifiSettings}</Button>}>
      <p>{words.body}</p>
      <p className="muted small">{words.mobileData}</p>
    </StatusBanner>
  );
}
