import { useMemo } from "react";
import { ScrollText, Trash2 } from "lucide-react";
import { Button } from "../components/Button";
import { EmptyState } from "../components/Display";
import { Spinner } from "../components/Spinner";
import { StatusIcon } from "../components/Status";
import { useConfirm } from "../app/confirm";
import { useNow, usePolling } from "../app/hooks";
import { useRouteState } from "../app/router";
import { useToast } from "../app/toast";
import { PasskeyRequestsSection } from "./PasskeyRequests";
import { api, type ActivityCategory, type ActivityEvent } from "../lib/api";
import { cx, formatDateTime, relativeTime, toMillis } from "../lib/format";
import { codeText, passwordImportText, strings } from "../strings";
import { p2ScreensText as p2 } from "../text/p2-screens";

const categoryLabels: Record<ActivityCategory, string> = { vault: "Vault", items: "Items", sync: "Sync", pairing: "Pairing", browser: "Browser", security: "Security" };

function isoTime(at: number): string | undefined {
  const ms = toMillis(at);
  return ms && Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
}

export function ActivityList({ events }: { events: ActivityEvent[] }) {
  const now = useNow(30000);
  return (
    <ul className="card list activity-list">
      {events.map((event) => (
        <li key={event.id} className={cx("activity-row", `tone-text-${event.level}`)}>
          <span className={cx("activity-icon", `tone-${event.level}`)}><StatusIcon kind={event.level} size={16} /></span>
          <span className="activity-text">
            <span className="activity-message">{event.message}</span>
            <span className="activity-meta">{categoryLabels[event.category] ?? event.category} · <time dateTime={isoTime(event.at)} title={formatDateTime(event.at)}>{relativeTime(event.at, now)}</time></span>
          </span>
        </li>
      ))}
    </ul>
  );
}

export function ActivityPage() {
  const toast = useToast();
  const confirm = useConfirm();
  const log = usePolling<ActivityEvent[]>(() => api.activityLog(500), 3000);
  const [filter, setFilter] = useRouteState<ActivityCategory | "all">("category", "all");
  const events = useMemo(() => (log.data ?? []).filter((event) => filter === "all" || event.category === filter), [log.data, filter]);
  const counts = useMemo(() => {
    const map = new Map<string, number>();
    for (const event of log.data ?? []) map.set(event.category, (map.get(event.category) ?? 0) + 1);
    return map;
  }, [log.data]);

  const clear = async () => {
    if (!(await confirm({ title: codeText.clearTheActivityLog, message: codeText.thisRemovesTheEventsShownHere, confirmLabel: codeText.clearLog, danger: true }))) return;
    try {
      await api.clearActivityLog();
      toast.success(codeText.activityLogCleared);
      await log.reload();
    } catch (failure) {
      toast.error(failure, codeText.couldnTClearTheActivityLog);
    }
  };

  return (
    <div className="page page-narrow">
      <div className="toolbar">
        <div className="chip-filter" role="radiogroup" aria-label={strings.filterByCategory}>
          {(["all", ...Object.keys(categoryLabels)] as Array<ActivityCategory | "all">).map((key) => (
            <button key={key} type="button" role="radio" aria-checked={filter === key} className={cx("filter-chip", filter === key && "is-selected")} onClick={() => setFilter(key)}>
              {key === "all" ? passwordImportText.filterAll : categoryLabels[key]}
              {key !== "all" && counts.get(key) ? <span className="filter-chip-count">{counts.get(key)}</span> : null}
            </button>
          ))}
        </div>
        <div className="toolbar-group">
          <Button variant="ghost" className="btn-danger-text" icon={Trash2} onClick={() => void clear()} disabled={!log.data?.length}>{strings.clear}</Button>
        </div>
      </div>
      {log.loading && !log.data ? <div className="card card-padded center"><Spinner label={strings.loadingActivity} /></div>
        : log.error && !log.data ? <div className="card"><EmptyState icon={ScrollText} title={strings.activityLogUnavailable} action={<Button onClick={() => void log.reload()}>{strings.tryAgain}</Button>} /></div>
        : events.length === 0 ? <div className="card"><EmptyState icon={ScrollText} title={filter === "all" ? codeText.noActivityYet : codeText.noActivity(categoryLabels[filter as ActivityCategory].toLowerCase())} /></div>
        : <ActivityList events={events} />}
      {/* Why the log can be empty after a restart, and what it never holds: one line under the list. */}
      <p className="detail-meta">{p2.activityFootnote}</p>
      <PasskeyRequestsSection />
    </div>
  );
}
