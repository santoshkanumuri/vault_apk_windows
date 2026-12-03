import { useEffect, useMemo, useRef } from "react";
import { ChevronDown, CircleHelp } from "lucide-react";
import { Button } from "../components/Button";
import { EmptyState, Highlighted, SettingsGroup } from "../components/Display";
import { FilterInput } from "./items/Toolbar";
import { useRouteState, useRouter } from "../app/router";
import { revealFromSearch, useSearchTarget } from "../app/searchTarget";
import { helpSections, helpText, searchHelp } from "../lib/help";
import { highlight, tokenize } from "../lib/text";

/**
 * Help: the questions this app gets, grouped, searchable, each with a shortcut to the screen that
 * carries the answer out. Android has the same page (`ui/HelpUi.kt`); the questions and answers are
 * in lib/help.ts. A search looks inside the answers too, so a word someone half-remembers ("Hello",
 * "KeePass", "auto-type") finds the question it belongs to, and matches are marked.
 */
export function HelpPage() {
  const router = useRouter();
  const [query, setQuery] = useRouteState<string>("query", "");
  const words = useMemo(() => tokenize(query), [query]);
  const found = useMemo(() => searchHelp(query), [query]);
  const sections = useMemo(() => helpSections(found), [found]);
  const searching = words.length > 0;
  const page = useRef<HTMLDivElement>(null);
  const { id: question, done } = useSearchTarget("help");

  // An answer the search palette opened: show it even when this page's own search hides it, open it
  // and bring it into view.
  useEffect(() => {
    if (!question) return;
    const row = Array.from(page.current?.querySelectorAll<HTMLDetailsElement>("details.help-row") ?? []).find((element) => element.dataset.question === question);
    if (!row && query) { setQuery(""); return; }
    done();
    if (!row) return;
    row.open = true;
    const summary = row.querySelector<HTMLElement>("summary");
    if (summary) revealFromSearch(summary);
  }, [question, query, setQuery, done]);

  return (
    <div className="page page-narrow" ref={page}>
      <div className="toolbar">
        <FilterInput value={query} onChange={setQuery} placeholder={helpText.searchPlaceholder} />
        <span className="toolbar-text">
          {!searching ? helpText.intro : found.length === 1 ? helpText.oneAnswer : helpText.someAnswers(found.length)}
        </span>
      </div>
      {found.length === 0 ? <EmptyState icon={CircleHelp} title={helpText.noAnswers} body={helpText.noAnswersBody} /> : sections.map((section) => (
        <SettingsGroup key={section} title={section}>
          {found.filter((topic) => topic.section === section).map((topic) => {
            const { go } = topic;
            return (
              <details key={topic.question} className="help-row" data-question={topic.question} open={searching && found.length <= 3}>
                <summary>
                  <span className="help-question"><Highlighted segments={highlight(topic.question, words)} /></span>
                  <ChevronDown aria-hidden="true" className="help-chevron" />
                </summary>
                <div className="help-answer">
                  <p><Highlighted segments={highlight(topic.answer, words)} /></p>
                  {go && <Button size="sm" onClick={() => void router.navigate(go.route)}>{go.label}</Button>}
                </div>
              </details>
            );
          })}
        </SettingsGroup>
      ))}
    </div>
  );
}
