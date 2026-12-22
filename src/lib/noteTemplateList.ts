// The built-in note templates (note-templates.json, the same file Android ships), read once.
import file from "./note-templates.json";
import { readTemplates, type NoteTemplate } from "./noteTemplates";

export const noteTemplates: readonly NoteTemplate[] = readTemplates(file);
