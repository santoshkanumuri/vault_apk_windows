import { Plus } from "lucide-react";
import { Button } from "../../components/Button";
import { DropdownChip } from "../../components/DropdownChip";
import type { SortMode } from "../../lib/entries";
import { strings } from "../../strings";
import type { LoginSource } from "../../lib/appLogins";
import { mostUsedText } from "../../text/most-used";
import { appLoginsText } from "../../text/app-logins";

// A list's filters, drawn as chips in the topbar beside its title (app/topbar.tsx). Searching moved
// to the palette: Ctrl+F searches the page you're on, Ctrl+K everything (pages/SearchPalette.tsx).
// The folder filter is in FolderFilter.tsx.

/** Passwords: logins saved for websites, for Android apps, or both (lib/appLogins.ts). */
export function LoginSourcePicker({ value, onChange }: { value: LoginSource; onChange: (value: LoginSource) => void }) {
  return (
    <DropdownChip<LoginSource> label={appLoginsText.source} value={value} onChange={onChange}
      options={[{ value: "all", label: appLoginsText.allLogins }, { value: "websites", label: appLoginsText.websites }, { value: "apps", label: appLoginsText.apps }]} />
  );
}

/** `logins`: Suggested (the default) and Most used come first, as on Android. */
export function SortPicker({ value, onChange, withFavorites = true, logins = false }: { value: SortMode; onChange: (value: SortMode) => void; withFavorites?: boolean; logins?: boolean }) {
  const forLogins = logins ? [{ value: "suggested" as const, label: mostUsedText.suggested }, { value: "mostUsed" as const, label: mostUsedText.mostUsedFirst }] : [];
  return (
    <DropdownChip<SortMode> label={strings.sort} value={value} onChange={onChange}
      options={[...forLogins, { value: "recent", label: strings.recentFirst }, { value: "name", label: strings.nameAZ }, ...(withFavorites ? [{ value: "favorites" as const, label: strings.favoritesFirst }] : [])]} />
  );
}

/** The list's Add button, at the end of the topbar. */
export function AddButton({ label, onClick }: { label: string; onClick: () => void }) {
  return <Button variant="primary" size="sm" icon={Plus} onClick={onClick} className="toolbar-add" title={label} aria-label={label}>{label}</Button>;
}
