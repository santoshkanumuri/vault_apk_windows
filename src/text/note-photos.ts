/** Photos on notes and in any item's Photos section: paste, drop, rotate, crop, and photos placed in a note. */
export const notePhotoText = {
  // Placed in a note (spec: note-photo-block.md)
  photoInNote: "Photo in this note",
  notHereYet: "This photo isn't on this device yet.",
  allPlaced: "Photos in the note show where they're placed.",
  pasteHint: "Paste an image or drop a file here",
  photosInfo: "Up to 20 photos per item, 10 MB each. The cover photo shows first. Paste a screenshot with Ctrl+V or drop an image file here.",
  editorHint: "Paste or drop an image to place it in the note.",
  // Adding
  notAnImage: "Only JPEG, PNG, WebP and GIF images can be added.",
  tooMany: "Each item can hold up to 20 photos.",
  photosNotAdded: (count: number) => count === 1 ? "Note saved, but a photo couldn't be added. Paste it again to add it." : `Note saved, but ${count} photos couldn't be added. Paste them again to add them.`,
  photosAddedWithNote: (count: number) => count === 1 ? "Note saved with its photo" : `Note saved with ${count} photos`,
  // Viewer
  rotate: "Rotate",
  crop: "Crop",
  cropPhoto: "Crop photo",
  cropHint: "Drag the edges or corners. Drag inside to move. Save replaces this vault photo.",
  reset: "Reset",
  saveCrop: "Save crop",
  saving: "Saving…",
  setAsCover: "Set as cover",
  coverPhoto: "Cover photo",
  previousPhoto: "Previous photo",
  nextPhoto: "Next photo",
  photoCount: (index: number, total: number) => `Photo ${index} of ${total}`,
  photoRotated: "Photo rotated",
  photoCropped: "Photo cropped",
  couldntUpdate: "Couldn't update that photo.",
  cropBox: "Crop box",
  // Show it (top-15 #7): the photos full window
  show: "Show",
  showLabel: "Show photos full window",
  showInfo: "Show fills the window with the photos for a desk or a gate. ← and → move between them, Esc closes. It closes by itself after 2 minutes without use.",
  // Deleting a note with photos
  notePhotosGone: (count: number) => count === 1 ? " Its photo is deleted for good." : ` Its ${count} photos are deleted for good.`,
} as const;
