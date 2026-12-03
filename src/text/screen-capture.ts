/** "Allow screenshots of Nuvori" in Settings under Security (screen_capture.rs). */
export const screenCaptureText = {
  title: "Allow screenshots of Nuvori",
  hidden: "Off. Screenshots, screen sharing and Windows Recall see Nuvori's windows as blank, so they can't capture what you show.",
  allowed: "On. Screenshots, screen sharing and Windows Recall can see everything Nuvori shows, including revealed passwords and cards.",
  thisRunOnly: "On until Nuvori closes, because it was started with --allow-screencapture. Nothing was saved, so the next start hides Nuvori again.",
  confirmTitle: "Allow screenshots of Nuvori?",
  confirmMessage: "Screenshots, screen recordings, screen sharing in apps like Teams or Zoom, and Windows Recall will be able to capture passwords, card details and codes you show in Nuvori. Turn this off again when you're done.",
  confirmLabel: "Allow screenshots",
  allowedToast: "Screenshots of Nuvori allowed",
  hiddenToast: "Nuvori is hidden from screenshots again",
  couldntChange: "Couldn't change the screenshot setting.",
} as const;
