// On-screen text for "On your devices" under an item (src/lib/itemDevices.ts). The same words as Android
// strings_on_your_devices.xml. Kept out of src/strings.ts to keep merges simple.

export const onYourDevicesText = {
  changedHere: (when: string) => `Changed here ${when}`,
  changedOn: (name: string, when: string) => `Changed on ${name} ${when}`,
  changedElsewhere: (when: string) => `Changed on another device ${when}`,
  allDevices: "on all your devices",
  on: (names: string) => `on ${names}`,
  notYet: (names: string, count: number) => count === 1 ? `${names} hasn't got it yet` : `${names} haven't got it yet`,
  notChecked: (names: string) => `not checked yet on ${names}`,
  two: (first: string, second: string) => `${first} and ${second}`,
  devices: (count: number) => count === 1 ? "1 device" : `${count} devices`,
  unnamed: "Paired device",
  justNow: "just now",
  minutesAgo: (minutes: number) => `${minutes} min ago`,
  hoursAgo: (hours: number) => `${hours} h ago`,
  onDate: (date: string) => `on ${date}`,
  infoTitle: "On your devices",
  info: "Each of your devices reports the changes it has applied when it syncs over Wi-Fi or Google Drive. This line compares those reports with this item's latest change.\n\nA device that hasn't reported yet reads \"not checked yet\". Removed devices and the watch aren't counted. Devices & sync shows each device.",
} as const;
