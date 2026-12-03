import { FolderPen, FolderPlus, Search, X } from "lucide-react";
import { IconButton } from "../../components/Button";
import type { VaultGroup } from "../../lib/api";
import type { SortMode } from "../../lib/entries";
import { strings } from "../../strings";
import type { LoginSource } from "../../lib/appLogins";
import { appLoginsText } from "../../text/app-logins";

export function FilterInput({ value, onChange, placeholder }: { value: string; onChange: (value: string) => void; placeholder: string }) {
  return (
    <label className="filter-input">
      <Search aria-hidden="true" />
      <span className="sr-only">{placeholder}</span>
      <input type="search" value={value} placeholder={placeholder} onChange={(event) => onChange(event.target.value)} onKeyDown={(event) => { if (event.key === "Escape" && value) { event.stopPropagation(); onChange(""); } }} spellCheck={false} autoComplete="off" />
      {value && <button type="button" className="filter-clear" aria-label={strings.clearFilter} onClick={() => onChange("")}><X aria-hidden="true" /></button>}
    </label>
  );
}

export function FolderPicker({ folders, value, onChange, onNew, onEdit, allLabel }: { folders: VaultGroup[]; value: string; onChange: (id: string) => void; onNew: () => void; onEdit: () => void; allLabel: string }) {
  return (
    <div className="folder-picker">
      <label className="sr-only" htmlFor="folder-filter">{strings.folder}</label>
      <select id="folder-filter" className="input select select-compact" value={value} onChange={(event) => onChange(event.target.value)}>
        <option value="">{allLabel}</option>
        {folders.map((folder) => <option key={folder.id} value={folder.id}>{folder.name}</option>)}
      </select>
      {value ? <IconButton label={strings.editFolder} icon={FolderPen} onClick={onEdit} variant="secondary" /> : <IconButton label={strings.newFolder} icon={FolderPlus} onClick={onNew} variant="secondary" />}
    </div>
  );
}

/** Passwords: logins saved for websites, for Android apps, or both (lib/appLogins.ts). */
export function LoginSourcePicker({ value, onChange }: { value: LoginSource; onChange: (value: LoginSource) => void }) {
  return (
    <div className="login-source">
      <label className="sr-only" htmlFor="login-source">{appLoginsText.source}</label>
      <select id="login-source" className="input select select-compact" value={value} onChange={(event) => onChange(event.target.value as LoginSource)}>
        <option value="all">{appLoginsText.allLogins}</option>
        <option value="websites">{appLoginsText.websites}</option>
        <option value="apps">{appLoginsText.apps}</option>
      </select>
    </div>
  );
}

export function SortPicker({ value, onChange, withFavorites = true }: { value: SortMode; onChange: (value: SortMode) => void; withFavorites?: boolean }) {
  return (
    <>
      <label className="sr-only" htmlFor="sort-mode">{strings.sort}</label>
      <select id="sort-mode" className="input select select-compact" value={value} onChange={(event) => onChange(event.target.value as SortMode)}>
        <option value="recent">{strings.recentFirst}</option>
        <option value="name">{strings.nameAZ}</option>
        {withFavorites && <option value="favorites">{strings.favoritesFirst}</option>}
      </select>
    </>
  );
}
