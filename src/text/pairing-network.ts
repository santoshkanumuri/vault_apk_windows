// The words under a pairing that failed because the phone never answered (lib/pairingNetwork.ts,
// pages/sync/PairingNetworkHint.tsx). Android's pairing screen says the same about guest networks
// and routers that keep devices apart (AndroidPairing.kt).
export const pairingNetworkText = {
  title: "Some Wi-Fi networks keep devices apart",
  body: "Guest, hotel and many office networks block devices from reaching each other, even on the same Wi-Fi. Turn on your phone's hotspot and connect this PC to it. Then create a new QR on your phone and pair again.",
  mobileData: "While this PC is on the hotspot, it uses your phone's mobile data. Switch back to your usual Wi-Fi after pairing.",
  openWifiSettings: "Open Wi-Fi settings",
  couldntOpen: "Couldn't open Windows Wi-Fi settings.",
} as const;
