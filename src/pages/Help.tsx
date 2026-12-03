import { useEffect, useRef } from "react";
import { ChevronDown } from "lucide-react";
import { Button } from "../components/Button";
import { SettingsGroup } from "../components/Display";
import { useRouter } from "../app/router";
import { revealFromSearch, useSearchTarget } from "../app/searchTarget";
import { helpSections, helpText, helpTopics } from "../lib/help";

/**
 * Help: the questions this app gets, grouped, each with a shortcut to the screen that carries the
 * answer out. Android has the same page (`ui/HelpUi.kt`); the questions and answers are in
 * lib/help.ts. Searching them moved to the search palette (Ctrl+F here, Ctrl+K anywhere), which looks
 * inside the answers too and opens the answer it found on this page.
 */
export function HelpPage() {
  const router = useRouter();
  const page = useRef<HTMLDivElement>(null);
  const { id: question, done } = useSearchTarget("help");

  // An answer the search palette opened: open it and bring it into view.
  useEffect(() => {
    if (!question) return;
    const row = Array.from(page.current?.querySelectorAll<HTMLDetailsElement>("details.help-row") ?? []).find((element) => element.dataset.question === question);
    done();
    if (!row) return;
    row.open = true;
    const summary = row.querySelector<HTMLElement>("summary");
    if (summary) revealFromSearch(summary);
  }, [question, done]);

  return (
    <div className="page page-narrow" ref={page}>
      <p className="toolbar-text">{helpText.intro}</p>
      {helpSections().map((section) => (
        <SettingsGroup key={section} title={section}>
          {helpTopics.filter((topic) => topic.section === section).map((topic) => {
            const { go } = topic;
            return (
              <details key={topic.question} className="help-row" data-question={topic.question}>
                <summary>
                  <span className="help-question">{topic.question}</span>
                  <ChevronDown aria-hidden="true" className="help-chevron" />
                </summary>
                <div className="help-answer">
                  <p>{topic.answer}</p>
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
