import {
  canDeleteDeletionJob,
  type DeletionBatchResult,
  type DeletionJob,
  type DeletionJobStep,
  isOpenDeletionJob,
} from "@mdcz/shared/deletions";
import { formatBytes } from "@mdcz/shared/format";
import { strmReferenceErrors } from "@mdcz/shared/moviePilot";
import {
  Badge,
  Button,
  Checkbox,
  cn,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@mdcz/ui";
import { AlertCircle, CheckCircle2, Circle, Clock3, Loader2, RotateCcw, Trash2 } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { type Messages, useT } from "../i18n";

const date = (value: number) => new Date(value).toLocaleString();
const statusLabel = (job: DeletionJob, text: Messages["deletions"]): string =>
  job.result === "manual_cleanup"
    ? text.manualDone
    : job.status === "ignored" &&
        ["would_remove_records", "would_delete_strm_resource", "would_keep_shared_resource"].includes(job.result ?? "")
      ? text.observed
      : text.status[job.status];

const resultMessage = (value: string, t: Messages): string => {
  const reference = (Object.keys(strmReferenceErrors) as (keyof typeof strmReferenceErrors)[]).find((key) =>
    value.startsWith(`${strmReferenceErrors[key]}\n`),
  );
  return reference
    ? t.scrape.conflict.referenceErrors[reference](value.slice(strmReferenceErrors[reference].length + 1))
    : (t.settings.embyDeletion.results[value as keyof typeof t.settings.embyDeletion.results] ?? value);
};

export function DeletionWorkbenchView({
  jobs,
  selected,
  loading,
  error,
  retrying,
  clearing,
  manualBusy,
  batchBusy,
  batchError,
  actionError,
  onSelect,
  onRetry,
  onManual,
  onBatch,
  onRefresh,
  onClearCompleted,
  onOpenScrape,
  filter,
  onFilterChange,
}: {
  jobs: DeletionJob[];
  selected: DeletionJob | null;
  loading?: boolean;
  error?: string | null;
  retrying?: boolean;
  clearing?: boolean;
  manualBusy?: boolean;
  batchBusy?: boolean;
  batchError?: string | null;
  actionError?: string | null;
  onSelect: (id: string) => void;
  onRetry: (id: string) => void;
  onManual?: (id: string) => Promise<boolean>;
  onBatch: (action: "retry" | "delete", ids: string[]) => Promise<DeletionBatchResult | null>;
  onRefresh: () => void;
  onClearCompleted: () => void;
  onOpenScrape: (id: string) => void;
  filter: "all" | "unfinished" | "completed";
  onFilterChange: (filter: "all" | "unfinished" | "completed") => void;
}) {
  const t = useT();
  const text = t.deletions;
  const selectAllId = useId();
  const [manualId, setManualId] = useState<string | null>(null);
  const [checkedIds, setCheckedIds] = useState(new Set<string>());
  const [deletion, setDeletion] = useState<{ ids: string[]; open: boolean; failed: boolean }>({
    ids: [],
    open: false,
    failed: false,
  });
  useEffect(() => {
    setCheckedIds((current) => {
      const next = new Set(jobs.filter((job) => current.has(job.id)).map((job) => job.id));
      return next.size === current.size ? current : next;
    });
  }, [jobs]);
  const filtered = jobs.filter(
    (job) => filter === "all" || (filter === "unfinished" ? isOpenDeletionJob(job) : !isOpenDeletionJob(job)),
  );
  const checked = filtered.filter((job) => checkedIds.has(job.id));
  const retryIds = checked.filter((job) => job.canRetry).map((job) => job.id);
  const removableIds = checked.filter(canDeleteDeletionJob).map((job) => job.id);
  const busy = batchBusy || clearing || manualBusy || retrying;
  const steps: DeletionJobStep[] = [
    "validating",
    ...(selected?.cloudPlanned ? (["deleting_cloud", "cleaning_source"] as const) : []),
    ...(selected?.source === "emby" ? ["cleaning_records" as const] : []),
    ...(selected?.retryPlanned ? ["retrying" as const] : []),
    "completed",
  ];
  const current = selected ? steps.indexOf(selected.step) : -1;
  return (
    <main className="flex h-full min-h-0 flex-col bg-surface-canvas text-foreground">
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b p-4">
        <div>
          <h1 className="text-lg font-bold">{text.title}</h1>
          <p className="text-xs text-muted-foreground">{text.description}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={onClearCompleted}
            disabled={loading || busy || !jobs.some((job) => !isOpenDeletionJob(job))}
          >
            {clearing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
            {text.clearCompleted}
          </Button>
          <Button variant="outline" size="sm" onClick={onRefresh}>
            {text.refresh}
          </Button>
        </div>
      </header>
      {error ? (
        <p role="alert" className="p-4 text-sm text-destructive">
          {error}
        </p>
      ) : null}
      {batchError ? (
        <p role="alert" className="max-h-40 overflow-auto whitespace-pre-wrap break-all p-4 text-sm text-destructive">
          {batchError}
        </p>
      ) : null}
      <div className="grid min-h-0 flex-1 grid-cols-1 overflow-auto lg:grid-cols-[21rem_minmax(0,1fr)] lg:overflow-hidden">
        <section aria-label={text.title} className="min-h-0 overflow-auto border-b p-3 lg:border-r lg:border-b-0">
          <div className="sticky top-0 z-10 space-y-3 bg-surface-canvas pb-3">
            <div className="flex gap-1">
              {(["all", "unfinished", "completed"] as const).map((value) => (
                <Button
                  size="sm"
                  variant={filter === value ? "secondary" : "ghost"}
                  key={value}
                  disabled={busy}
                  onClick={() => {
                    setCheckedIds(new Set());
                    onFilterChange(value);
                  }}
                >
                  {text[value]}
                </Button>
              ))}
            </div>
            <div className="flex items-center justify-between gap-2 text-xs">
              <label htmlFor={selectAllId} className="flex cursor-pointer items-center gap-2">
                <Checkbox
                  id={selectAllId}
                  aria-label={text.selectAll}
                  checked={checked.length > 0 && (checked.length === filtered.length || "indeterminate")}
                  disabled={loading || busy || !filtered.length}
                  onCheckedChange={(value) => setCheckedIds(new Set(value ? filtered.map((job) => job.id) : []))}
                />
                {text.selectAll}
              </label>
              <span aria-live="polite" className="text-muted-foreground">
                {text.selectedCount(checked.length)}
              </span>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={loading || busy || !retryIds.length}
                onClick={async () => {
                  const result = await onBatch("retry", retryIds);
                  if (result) setCheckedIds(new Set(result.failed.map(({ id }) => id)));
                }}
              >
                {batchBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <RotateCcw className="h-4 w-4" />}
                {text.batchRetry} ({retryIds.length})
              </Button>
              <Button
                variant="outline"
                size="sm"
                className="text-destructive"
                disabled={loading || busy || !removableIds.length}
                onClick={() => setDeletion({ ids: removableIds, open: true, failed: false })}
              >
                <Trash2 className="h-4 w-4" />
                {text.batchDelete} ({removableIds.length})
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">{text.batchHint}</p>
          </div>
          {loading ? (
            <p role="status" className="p-4 text-sm">
              {t.common.loading}
            </p>
          ) : null}
          {!loading && !filtered.length ? <p className="p-4 text-sm text-muted-foreground">{text.empty}</p> : null}
          <ul className="space-y-2">
            {filtered.map((job) => (
              <li key={job.id} className="flex items-start gap-2">
                <Checkbox
                  aria-label={text.selectTask(job.name)}
                  className="mt-4"
                  checked={checkedIds.has(job.id)}
                  disabled={loading || busy}
                  onCheckedChange={(value) =>
                    setCheckedIds((current) => {
                      const next = new Set(current);
                      if (value) next.add(job.id);
                      else next.delete(job.id);
                      return next;
                    })
                  }
                />
                <button
                  type="button"
                  aria-pressed={selected?.id === job.id}
                  onClick={() => onSelect(job.id)}
                  className={cn(
                    "min-w-0 flex-1 rounded-lg border p-3 text-left",
                    selected?.id === job.id && "border-primary bg-primary/5",
                  )}
                >
                  <span className="flex items-center justify-between gap-2">
                    <span className="break-all text-sm font-semibold">{job.name}</span>
                    <Badge variant="outline">{statusLabel(job, text)}</Badge>
                  </span>
                  <span className="mt-2 block text-xs text-muted-foreground">
                    {text.source[job.source]} ·{" "}
                    {job.progress ?? (job.status === "ignored" ? statusLabel(job, text) : text.steps[job.step])}
                  </span>
                  {job.error ? <span className="mt-1 block text-xs text-destructive">{text.failure}</span> : null}
                </button>
              </li>
            ))}
          </ul>
        </section>
        <section className="min-h-0 overflow-auto p-4 md:p-6">
          {!selected ? (
            <div className="flex h-full items-center justify-center gap-2 text-sm text-muted-foreground">
              <Trash2 className="h-5 w-5" />
              {text.select}
            </div>
          ) : (
            <div className="mx-auto max-w-4xl space-y-6">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="break-all text-xl font-bold">{selected.name}</h2>
                  <p className="mt-1 text-sm text-muted-foreground">
                    {selected.libraryName || text.unknownLibrary} · {text.source[selected.source]}
                  </p>
                </div>
                <Badge>{statusLabel(selected, text)}</Badge>
              </div>
              {selected.status === "paused" ? (
                <p className="rounded-lg bg-muted p-3 text-sm">
                  {text.paused}{" "}
                  <a className="underline" href="/settings?section=mediaServer">
                    {text.settings}
                  </a>
                </p>
              ) : null}
              {selected.sharedResource ? (
                <p role="status" className="rounded-lg bg-muted p-3 text-sm">
                  {selected.source === "duplicate" ? text.sharedDuplicate : text.shared}
                </p>
              ) : null}
              {selected.cloudDeleted ? <p className="text-sm text-muted-foreground">{text.cloudAcknowledged}</p> : null}
              {selected.error || actionError ? (
                <div
                  role="alert"
                  className="whitespace-pre-wrap break-all rounded-lg bg-destructive/5 p-4 text-sm text-destructive"
                >
                  {resultMessage(actionError || selected.error || "", t)}
                </div>
              ) : null}
              {selected.result === "manual_cleanup" ? (
                <section className="space-y-2 rounded-lg border p-4">
                  <h3 className="font-semibold">{text.manualDone}</h3>
                  <p className="text-sm text-muted-foreground">{text.manualResult}</p>
                </section>
              ) : selected.progress !== undefined ? (
                <p role="status" className="flex items-center gap-2 text-sm">
                  {selected.status === "running" ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                  {selected.progress}
                </p>
              ) : selected.status === "ignored" ? (
                <section className="space-y-2 rounded-lg border p-4">
                  <h3 className="font-semibold">{text.result}</h3>
                  <p className="whitespace-pre-wrap break-all text-sm text-muted-foreground">
                    {selected.result ? resultMessage(selected.result, t) : statusLabel(selected, text)}
                  </p>
                </section>
              ) : (
                <ol aria-label={text.openWorkbench} className="space-y-3">
                  {steps.map((step, index) => {
                    const skipped =
                      selected.sharedResource &&
                      (step === "deleting_cloud" || (selected.source === "emby" && step === "cleaning_source"));
                    const done = selected.status === "completed" || index < current;
                    const active = index === current && selected.status !== "completed";
                    const Icon =
                      skipped || done
                        ? CheckCircle2
                        : active && selected.error
                          ? AlertCircle
                          : active && selected.status === "running"
                            ? Loader2
                            : active
                              ? Clock3
                              : Circle;
                    return (
                      <li
                        key={step}
                        aria-current={active ? "step" : undefined}
                        className={cn(
                          "flex items-center gap-3 rounded-lg border p-3 text-sm",
                          active && "border-primary",
                          active && selected.error && "border-destructive",
                        )}
                      >
                        <Icon
                          className={cn("h-4 w-4 shrink-0", active && selected.status === "running" && "animate-spin")}
                        />
                        <span className="flex-1">{text.steps[step]}</span>
                        <span className="text-xs text-muted-foreground">
                          {skipped
                            ? text.skippedStep
                            : done
                              ? text.finishedStep
                              : active
                                ? text.currentStep
                                : text.pendingStep}
                        </span>
                      </li>
                    );
                  })}
                </ol>
              )}
              {selected.canRetry ? (
                <Button disabled={retrying || batchBusy} onClick={() => onRetry(selected.id)}>
                  {retrying ? t.common.loading : selected.source === "duplicate" ? text.continue : text.retry}
                </Button>
              ) : null}
              {selected.source === "library" && selected.status === "needs_review" && onManual ? (
                <Button variant="outline" disabled={manualBusy || batchBusy} onClick={() => setManualId(selected.id)}>
                  {text.manualCleanup}
                </Button>
              ) : null}
              {selected.retryRunId ? (
                <div className="space-y-2">
                  <p className="text-sm text-muted-foreground">{text.retrySubmitted}</p>
                  <Button variant="outline" onClick={() => onOpenScrape(selected.retryRunId ?? "")}>
                    {text.openScrape}
                  </Button>
                </div>
              ) : null}
              <section className="space-y-3 rounded-lg border p-4">
                <h3 className="font-semibold">{text.paths}</h3>
                <dl className="space-y-3 break-all text-sm">
                  {selected.linkPath ? (
                    <div>
                      <dt className="text-muted-foreground">{selected.cloudPlanned ? text.link : text.output}</dt>
                      <dd>{selected.linkPath}</dd>
                    </div>
                  ) : null}
                  {selected.sourcePaths.map((source) => (
                    <div key={source}>
                      <dt className="text-muted-foreground">{text.normal}</dt>
                      <dd>{source}</dd>
                    </div>
                  ))}
                  {selected.cloudPath ? (
                    <div>
                      <dt className="text-muted-foreground">{text.cloud}</dt>
                      <dd>
                        {selected.cloudPath}
                        {selected.cloudSize !== null ? ` · ${formatBytes(selected.cloudSize)}` : ""}
                      </dd>
                      <dd className="mt-1 text-xs text-muted-foreground">
                        {text.fileId} · {selected.cloudFileId}
                      </dd>
                    </div>
                  ) : null}
                </dl>
              </section>
              <dl className="flex flex-wrap gap-6 text-xs text-muted-foreground">
                <div>
                  <dt>{text.created}</dt>
                  <dd>{date(selected.createdAt)}</dd>
                </div>
                <div>
                  <dt>{text.attempts}</dt>
                  <dd>{selected.attempts}</dd>
                </div>
                {selected.nextAttemptAt && selected.status === "retrying" ? (
                  <div>
                    <dt>{text.nextAttempt}</dt>
                    <dd>{date(selected.nextAttemptAt)}</dd>
                  </div>
                ) : null}
              </dl>
              {selected.status !== "ignored" &&
              selected.result &&
              selected.result !== "manual_cleanup" &&
              !selected.error ? (
                <p className="whitespace-pre-wrap break-all text-sm text-muted-foreground">
                  {resultMessage(selected.result, t)}
                </p>
              ) : null}
            </div>
          )}
        </section>
      </div>
      <Dialog
        open={deletion.open}
        onOpenChange={(open) => {
          if (!batchBusy) setDeletion((current) => ({ ...current, open }));
        }}
      >
        <DialogContent showCloseButton={!batchBusy}>
          <DialogHeader>
            <DialogTitle>{text.batchDeleteTitle(deletion.ids.length)}</DialogTitle>
            <DialogDescription>{text.batchDeleteDescription}</DialogDescription>
          </DialogHeader>
          <ul className="max-h-48 space-y-1 overflow-auto break-all text-sm">
            {deletion.ids.map((id) => (
              <li key={id}>{jobs.find((job) => job.id === id)?.name ?? id}</li>
            ))}
          </ul>
          {deletion.failed && batchError ? (
            <p role="alert" className="max-h-40 overflow-auto whitespace-pre-wrap break-all text-sm text-destructive">
              {batchError}
            </p>
          ) : null}
          <DialogFooter>
            <Button
              variant="outline"
              disabled={batchBusy}
              onClick={() => setDeletion((current) => ({ ...current, open: false }))}
            >
              {t.common.cancel}
            </Button>
            <Button
              variant="destructive"
              disabled={batchBusy}
              onClick={async () => {
                if (!deletion.ids.length) return;
                setDeletion((current) => ({ ...current, failed: false }));
                const result = await onBatch("delete", deletion.ids);
                if (result) {
                  setCheckedIds(new Set(result.failed.map(({ id }) => id)));
                  setDeletion((current) => ({ ...current, open: false }));
                } else {
                  setDeletion((current) => ({ ...current, failed: true }));
                }
              }}
            >
              {batchBusy ? t.common.loading : text.batchDeleteConfirm}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog
        open={Boolean(manualId && selected?.id === manualId)}
        onOpenChange={(open) => {
          if (!open && !manualBusy) setManualId(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{text.manualTitle}</DialogTitle>
            <DialogDescription>{text.manualDescription}</DialogDescription>
          </DialogHeader>
          <p className="break-all text-sm">{selected?.linkPath}</p>
          <DialogFooter>
            <Button variant="outline" disabled={manualBusy} onClick={() => setManualId(null)}>
              {t.common.cancel}
            </Button>
            <Button
              variant="destructive"
              disabled={manualBusy}
              onClick={async () => {
                if (manualId && onManual && (await onManual(manualId))) setManualId(null);
              }}
            >
              {manualBusy ? t.common.loading : text.manualConfirm}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </main>
  );
}
