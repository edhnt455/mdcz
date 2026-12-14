import type { LibraryHealthIssue, LibrarySummaryResponse } from "@mdcz/shared/serverDtos";
import { Button } from "@mdcz/ui";
import { Download } from "lucide-react";
import { useT } from "../i18n";

export interface LibraryHealthPanelProps {
  summary: LibrarySummaryResponse | undefined;
  pendingCount: number;
  onImport: () => void;
  onViewIssue: (issue: LibraryHealthIssue) => void;
  onViewPending: () => void;
}

export function LibraryHealthPanel({
  summary,
  pendingCount,
  onImport,
  onViewIssue,
  onViewPending,
}: LibraryHealthPanelProps) {
  const t = useT();
  if (!summary) return null;
  const total = summary.resourceTotal ?? summary.total;
  const coverage = t.libraries.health.coverage;
  const issues = (Object.keys(t.library.health.issues) as LibraryHealthIssue[]).filter(
    (issue) => summary.issues[issue] > 0,
  );

  return (
    <div className="mt-4 border-t border-border/40 pt-4">
      <div className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1">
        <span className="text-xs font-bold tracking-wide text-muted-foreground uppercase">
          {t.libraries.health.title}
        </span>
        {summary.total > 0 ? (
          <span className="text-xs text-muted-foreground">{t.libraries.health.movies(summary.total)}</span>
        ) : null}
      </div>
      {total > 0 && (
        <details className="mb-3 text-xs">
          <summary className="cursor-pointer font-medium">{coverage.title}</summary>
          <div className="mt-2 grid grid-cols-2 gap-2 xl:grid-cols-4">
            {(["noNfo", "missingPoster", "missingBackdrop", "missingSynopsis"] as const).map((issue) => {
              if (issue === "missingBackdrop" && summary.includeBackdrop === false) return null;
              const missing = summary.issues[issue];
              const available = total - missing;
              const percentage = (100 * available) / total;
              return (
                <button
                  key={issue}
                  className="flex items-center gap-2 rounded-lg border border-border/50 p-2 text-left enabled:hover:bg-surface-raised"
                  type="button"
                  disabled={!missing}
                  onClick={() => onViewIssue(issue)}
                >
                  <svg
                    aria-hidden="true"
                    className={missing ? "size-8 -rotate-90 text-amber-500" : "size-8 -rotate-90 text-emerald-500"}
                    viewBox="0 0 40 40"
                    strokeWidth="3"
                    fill="none"
                    stroke="currentColor"
                  >
                    <circle cx="20" cy="20" r="17" opacity=".15" />
                    <circle cx="20" cy="20" r="17" pathLength="100" strokeDasharray={`${percentage} 100`} />
                  </svg>
                  <span>
                    {coverage[issue]}{" "}
                    <strong>{missing && percentage > 99.9 ? ">99.9" : Number(percentage.toFixed(1))}%</strong>
                    <span className="block text-muted-foreground">
                      {available} / {total}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        </details>
      )}
      {summary.total === 0 ? (
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-sm text-muted-foreground">{t.libraries.health.notImported}</span>
          <Button onClick={onImport} size="sm" type="button" variant="secondary">
            <Download className="h-3.5 w-3.5" />
            {t.libraries.health.import}
          </Button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          {issues.length === 0 && pendingCount === 0 ? (
            <span className="text-sm text-muted-foreground">{t.libraries.health.allGood}</span>
          ) : null}
          {issues.map((issue) => (
            <Button
              className="h-7 rounded-full px-3 text-xs font-semibold"
              key={issue}
              onClick={() => onViewIssue(issue)}
              size="sm"
              type="button"
              variant="outline"
            >
              {t.library.health.issues[issue]}
              <span className="font-numeric">{summary.issues[issue]}</span>
            </Button>
          ))}
          {pendingCount > 0 ? (
            <Button
              className="h-7 rounded-full px-3 text-xs font-semibold"
              onClick={onViewPending}
              size="sm"
              type="button"
              variant="outline"
            >
              {t.libraries.health.pending(pendingCount)}
            </Button>
          ) : null}
        </div>
      )}
    </div>
  );
}
