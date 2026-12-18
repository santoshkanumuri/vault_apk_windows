/** The (i) button beside a setting (components/InfoButton.tsx). */
export const infoButtonText = {
  /** The button's accessible name. */
  label: (topic: string) => `More info about ${topic}`,
} as const;
