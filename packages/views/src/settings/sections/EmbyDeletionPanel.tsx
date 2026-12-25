import type { EmbyDeletionSettings, EmbyDeletionStatus } from "@mdcz/shared/embyDeletion";
import type { ServerApiContract } from "@mdcz/shared/serverApi";
import {
  Button,
  Checkbox,
  copyText,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@mdcz/ui";
import { useEffect, useId, useState } from "react";
import { confirmDialog } from "../../common/ConfirmDialog";
import { useT } from "../../i18n";

export function EmbyDeletionPanel({ service }: { service: ServerApiContract["embyDeletion"] & { origin: string } }) {
  const text = useT().settings.embyDeletion;
  const id = useId();
  const mp = text.moviePilot;
  const [expanded, setExpanded] = useState(false);
  const [limit, setLimit] = useState(20);
  const [status, setStatus] = useState<EmbyDeletionStatus | null>(null);
  const [draft, setDraft] = useState<EmbyDeletionSettings>({ mode: "off", serverId: "", libraryIds: [] });
  const [recheck, setRecheck] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [moviePilot, setMoviePilot] = useState({ baseUrl: "", rootPath: "/Media/AV", token: "" });
  useEffect(() => {
    let closed = false;
    const load = async (initial = false) => {
      try {
        const result = await service.status();
        if (closed) return;
        setStatus(result);
        if (initial) {
          setDraft(result.settings);
          if (result.moviePilot)
            setMoviePilot({ baseUrl: result.moviePilot.baseUrl, rootPath: result.moviePilot.rootPath, token: "" });
        }
        if (initial) setError(null);
      } catch (cause) {
        if (!closed) setError(cause instanceof Error ? cause.message : String(cause));
      }
    };
    void load(true);
    const timer = setInterval(() => void load(), 5_000);
    return () => {
      closed = true;
      clearInterval(timer);
    };
  }, [service]);

  const info = status?.associations;
  const inlineResult = info?.unbound.find((row) => row.fileId === recheck);
  const run = async (action: () => Promise<void>) => {
    setRecheck(null);
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      await action();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4 rounded-xl border border-border/60 p-4">
      <div>
        <div className="text-sm font-medium">{text.title}</div>
        <p className="mt-1 text-xs text-muted-foreground">{text.description}</p>
      </div>
      {error && !inlineResult ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      {message ? (
        <p role="status" className="text-sm text-muted-foreground">
          {message}
        </p>
      ) : null}
      {!status ? (
        <p className="text-sm text-muted-foreground">{text.loading}</p>
      ) : (
        <>
          <fieldset disabled={busy} className="space-y-3 rounded-lg border border-border/60 p-3">
            <legend className="px-1 text-sm font-medium">{text.moviePilot.title}</legend>
            <p className="text-xs text-muted-foreground">{text.moviePilot.description}</p>
            <div className="grid gap-3 sm:grid-cols-2">
              {(["baseUrl", "rootPath", "token"] as const).map((field) => (
                <div key={field} className="space-y-1">
                  <label htmlFor={`${id}-mp-${field}`} className="text-sm">
                    {text.moviePilot[field]}
                  </label>
                  <Input
                    id={`${id}-mp-${field}`}
                    type={field === "token" ? "password" : "text"}
                    autoComplete={field === "token" ? "new-password" : "off"}
                    value={moviePilot[field]}
                    onChange={(event) => setMoviePilot({ ...moviePilot, [field]: event.target.value })}
                  />
                </div>
              ))}
            </div>
            <p className="text-xs text-muted-foreground">{text.moviePilot.tokenHint}</p>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busy || !moviePilot.baseUrl}
                onClick={() =>
                  void run(async () => {
                    setStatus(
                      await service.configureMoviePilot({
                        baseUrl: moviePilot.baseUrl,
                        rootPath: moviePilot.rootPath,
                        storage: "u115",
                        ...(moviePilot.token ? { token: moviePilot.token } : {}),
                      }),
                    );
                    setMoviePilot({ ...moviePilot, token: "" });
                    setMessage(text.moviePilot.saved);
                  })
                }
              >
                {text.moviePilot.save}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busy || !status.moviePilot}
                onClick={() =>
                  void run(async () => {
                    await service.testMoviePilot();
                    setMessage(text.moviePilot.connected);
                  })
                }
              >
                {text.moviePilot.test}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busy || !status.moviePilot || !status.settings.libraryIds.length}
                onClick={() =>
                  void run(async () => {
                    const result = await service.bindSources();
                    setStatus(await service.status());
                    setMessage(text.moviePilot.bound(result.verified, result.unverified));
                  })
                }
              >
                {text.moviePilot.bind}
              </Button>
            </div>
            {info && (
              <div className="space-y-2 text-xs text-muted-foreground">
                <div className="flex flex-wrap items-center gap-3">
                  <span>{mp.counts(info.verified, info.blocked)}</span>
                  <button
                    type="button"
                    className="cursor-pointer font-medium text-primary underline underline-offset-4"
                    aria-expanded={expanded}
                    aria-controls={`${id}-unbound`}
                    onClick={() => setExpanded(!expanded)}
                  >
                    {mp.unbound(info.unbound.length)}
                  </button>
                </div>
                <div className="flex flex-wrap gap-x-3 gap-y-1">
                  <span>
                    {info.running
                      ? mp.running
                      : info.paused
                        ? mp.paused
                        : status.settings.mode === "off" || !status.moviePilot
                          ? mp.off
                          : mp.idle}
                  </span>
                  {info.lastAttemptAt && (
                    <span>
                      {mp.last} {new Date(info.lastAttemptAt).toLocaleString()}
                    </span>
                  )}
                  {info.retryAt && (
                    <span>
                      {mp.retry} {new Date(info.retryAt).toLocaleString()}
                    </span>
                  )}
                </div>
                {info.error && <p className="break-all text-destructive">{info.error}</p>}
                <div id={`${id}-unbound`} hidden={!expanded} className="divide-y divide-border">
                  {expanded && !info.unbound.length && <p>{mp.empty}</p>}
                  {expanded &&
                    info.unbound.slice(0, limit).map((row) => {
                      const target = { fileId: row.fileId, version: row.version };
                      return (
                        <div key={row.fileId} className="flex flex-wrap items-center justify-between gap-2 py-3">
                          <div className="min-w-0 flex-1 basis-64 space-y-1 break-all">
                            <p className="font-medium text-foreground">{row.number || row.linkPath.split("/").pop()}</p>
                            {inlineResult === row ? (
                              <p
                                role={error ? "alert" : "status"}
                                className={error ? "text-destructive" : "text-foreground"}
                              >
                                {error || (busy ? mp.checking : `${mp.stillUnbound} · ${mp.reasons[row.reason]}`)}
                              </p>
                            ) : (
                              <p>{mp.reasons[row.reason]}</p>
                            )}
                            <p>Link · {row.linkPath}</p>
                            {row.sourcePath && <p>Normal · {row.sourcePath}</p>}
                          </div>
                          <div className="flex flex-wrap gap-2">
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={busy || !status.moviePilot || info.running}
                              onClick={() =>
                                void run(async () => {
                                  setRecheck(row.fileId);
                                  try {
                                    const result = await service.recheckSource(target);
                                    if (result.verified) setMessage(mp.bound(result.verified, result.unverified));
                                  } finally {
                                    setStatus(await service.status());
                                  }
                                })
                              }
                            >
                              {busy && inlineResult === row ? mp.checking : mp.recheck}
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="destructive"
                              disabled={busy || !row.sourcePath || info.running}
                              onClick={() =>
                                void run(async () => {
                                  if (
                                    !(await confirmDialog({
                                      title: mp.confirm,
                                      description: [
                                        mp.warning,
                                        "",
                                        `Link · ${row.linkPath}`,
                                        `Normal · ${row.sourcePath}`,
                                      ].join("\n"),
                                      confirmLabel: mp.remove,
                                      destructive: true,
                                    }))
                                  )
                                    return;
                                  await service.deleteLocalSource(target);
                                  setMessage(mp.removed);
                                  setStatus(await service.status());
                                })
                              }
                            >
                              {mp.remove}
                            </Button>
                          </div>
                        </div>
                      );
                    })}
                  {expanded && limit < info.unbound.length && (
                    <Button type="button" size="sm" variant="outline" onClick={() => setLimit(limit + 20)}>
                      {mp.more}
                    </Button>
                  )}
                </div>
              </div>
            )}
          </fieldset>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  const { token } = await service.rotateSecret();
                  setUrl(`${service.origin}/api/webhooks/emby/${token}`);
                  setStatus(await service.status());
                })
              }
            >
              {status.configured ? text.rotate : text.generate}
            </Button>
            <span className="text-xs text-muted-foreground">{text.secretHint}</span>
          </div>
          {url ? (
            <div className="space-y-2">
              <Input aria-label={text.address} readOnly value={url} />
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() =>
                  void run(async () => {
                    await copyText(url);
                    setMessage(text.copied);
                  })
                }
              >
                {text.copy}
              </Button>
            </div>
          ) : null}
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <label htmlFor={`${id}-server`} className="text-sm">
                {text.serverId}
              </label>
              <Input
                id={`${id}-server`}
                value={draft.serverId}
                disabled={busy}
                onChange={(event) => setDraft({ ...draft, serverId: event.target.value })}
              />
            </div>
            <div className="space-y-1">
              <label htmlFor={`${id}-mode`} className="text-sm">
                {text.mode}
              </label>
              <Select
                disabled={busy}
                value={draft.mode}
                onValueChange={(mode: EmbyDeletionSettings["mode"]) => setDraft({ ...draft, mode })}
              >
                <SelectTrigger id={`${id}-mode`}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {(["off", "observe", "delete"] as const).map((mode) => (
                    <SelectItem key={mode} value={mode}>
                      {text.modes[mode]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <fieldset disabled={busy} className="space-y-2">
            <legend className="mb-2 text-sm">{text.libraries}</legend>
            {!status.libraries.length ? (
              <p className="text-xs text-muted-foreground">{text.noLibraries}</p>
            ) : (
              status.libraries.map((library) => (
                <label key={library.id} htmlFor={`${id}-${library.id}`} className="flex items-center gap-2 text-sm">
                  <Checkbox
                    id={`${id}-${library.id}`}
                    checked={draft.libraryIds.includes(library.id)}
                    onCheckedChange={(checked) =>
                      setDraft({
                        ...draft,
                        libraryIds: checked
                          ? [...new Set([...draft.libraryIds, library.id])]
                          : draft.libraryIds.filter((value) => value !== library.id),
                      })
                    }
                  />
                  <span>
                    {library.name}
                    <span className="ml-2 break-all text-xs text-muted-foreground">{library.outputPath}</span>
                  </span>
                </label>
              ))
            )}
          </fieldset>
          <p className="text-xs text-muted-foreground">{text.scopeHint}</p>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  const result = await service.configure(draft);
                  setStatus(result);
                  setDraft(result.settings);
                  setMessage(text.saved);
                })
              }
            >
              {text.save}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy || status.settings.mode === "off"}
              onClick={() =>
                void run(async () => {
                  const result = await service.reconcile();
                  setMessage(text.queued(result.queued));
                  setStatus(await service.status());
                })
              }
            >
              {text.reconcile}
            </Button>
          </div>
          <a href="/workbench?intent=deletion" className="inline-flex text-sm text-primary underline">
            {text.openDeletionTasks}
          </a>
        </>
      )}
    </div>
  );
}
