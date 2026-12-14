import { toErrorMessage } from "@mdcz/shared/error";
import type { FileCheckInput } from "@mdcz/shared/serverDtos";
import { Button } from "@mdcz/ui";
import { prepareMaintenanceSetup } from "@mdcz/views/adapters";
import { useT } from "@mdcz/views/i18n";
import { LibrariesView } from "@mdcz/views/libraries";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { api } from "../client";
import { pendingListQueryOptions } from "../hooks/pendingQueries";
import { queryKeys } from "../lib/queryKeys";

export function LibrariesPage() {
  const t = useT();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const librariesQ = useQuery({ queryKey: queryKeys.libraries.all, queryFn: () => api.libraries.list(), retry: false });
  const libraries = librariesQ.data?.libraries ?? [];
  const summaryQs = useQueries({
    queries: libraries.map((library) => ({
      queryKey: queryKeys.library.summary(library.id),
      queryFn: () => api.library.summary({ libraryId: library.id }),
      retry: false,
    })),
  });
  const pendingQ = useQuery(pendingListQueryOptions());
  const integrationsQ = useQuery({
    queryKey: queryKeys.integrations.status,
    queryFn: () => api.integrations.status(),
    refetchInterval: 30_000,
    retry: false,
  });
  const pendingCounts: Record<string, number> = {};
  for (const item of pendingQ.data?.items ?? [])
    if (item.libraryId) pendingCounts[item.libraryId] = (pendingCounts[item.libraryId] ?? 0) + 1;
  const refresh = async () => await queryClient.invalidateQueries({ queryKey: queryKeys.libraries.all });

  return (
    <LibrariesView
      libraries={libraries}
      fileChecks={(library) => <FileChecks key={library.id} libraryId={library.id} revision={library.updatedAt} />}
      summaries={Object.fromEntries(libraries.map((library, index) => [library.id, summaryQs[index]?.data]))}
      pendingCounts={pendingCounts}
      cloudDriveEvents={integrationsQ.data?.cloudDrive.libraries}
      onImport={(library) => {
        prepareMaintenanceSetup({ scanDir: library.sourcePath, libraryId: library.id, presetId: "import_local" });
        void navigate({ to: "/workbench", search: { intent: "maintenance" } });
      }}
      onViewIssue={(library, issue) =>
        void navigate({ to: "/library", search: { libraryId: library.id, issues: { [issue]: true } } })
      }
      onViewPending={() => void navigate({ to: "/pending" })}
      loading={librariesQ.isLoading}
      errorMessage={librariesQ.error ? toErrorMessage(librariesQ.error) : null}
      showAutomation
      onCreate={async (settings) => {
        const created = await api.libraries.create(settings);
        toast.success(t.libraries.saved);
        await refresh();
        return created;
      }}
      onUpdate={async (id, settings) => {
        await api.libraries.update({ id, settings });
        toast.success(t.libraries.saved);
        await refresh();
      }}
      onDelete={async (id) => {
        try {
          await api.libraries.delete({ id });
          toast.success(t.libraries.deleted);
          await refresh();
        } catch (error) {
          toast.error(toErrorMessage(error));
        }
      }}
      onPreviewNaming={async (settings) => (await api.libraries.previewNaming(settings)).items}
      loadDirectorySuggestions={async (path) => {
        const result = await api.serverPaths.suggest({ path, intent: "workbench-output" });
        return {
          accessible: result.accessible,
          error: result.error,
          entries: result.entries.map((entry) => ({ label: entry.label, path: entry.path })),
        };
      }}
      probeStubs={async (sourcePath) => (await api.libraries.probeStubs({ sourcePath })).hasStubs}
    />
  );
}

export const Route = createFileRoute("/libraries")({
  component: LibrariesPage,
});

function FileChecks({ libraryId, revision }: { libraryId: string; revision: string }) {
  const t = useT().libraries.health;
  const client = useQueryClient();
  const queryKey = ["file-check", libraryId, revision];
  const status = useQuery({
    queryKey,
    queryFn: () => api.library.checkFiles({ libraryId, action: "status" }),
    retry: false,
    refetchInterval: (q) => (q.state.data?.running ? 750 : false),
  });
  const command = useMutation({
    mutationFn: (input: Omit<FileCheckInput, "libraryId">) => api.library.checkFiles({ libraryId, ...input }),
    onSuccess: (data) => client.setQueryData(queryKey, data),
  });
  const { running, checked, total, report, error } = status.data ?? {};
  const busy = status.isPending || command.isPending;
  return (
    <section className="mt-3 space-y-2 text-sm">
      <div className="flex flex-wrap items-center gap-3">
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => command.mutate({ action: running ? "cancel" : "start" })}
        >
          {running ? t.cancel : t.check}
        </Button>
        {running && (
          <span role="status">
            {t.checked} {checked} / {total}
          </span>
        )}
        {report && (
          <span className="text-xs text-muted-foreground">
            {t.last} {new Date(report.completedAt).toLocaleString()} · {t.checked} {report.checked}
          </span>
        )}
      </div>
      {(error || status.error || command.error) && (
        <p role="alert" className="text-destructive">
          {error || toErrorMessage(status.error ?? command.error)}
        </p>
      )}
      {report &&
        (!report.issues.length ? (
          <p>{t.healthy}</p>
        ) : (
          <ul className="max-h-64 overflow-auto divide-y">
            {report.issues.map(({ path, kind, assetId }, index) => (
              <li key={assetId ?? path + index} className="flex items-center gap-3 py-2">
                <span className="shrink-0">{t[kind]}</span>
                <span className="break-all text-xs">{path}</span>
                {assetId && (
                  <Button
                    className="ml-auto"
                    size="sm"
                    variant="outline"
                    disabled={busy || running}
                    onClick={() => command.mutate({ action: "rebuild", assetId })}
                  >
                    {t.rebuild}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        ))}
    </section>
  );
}
