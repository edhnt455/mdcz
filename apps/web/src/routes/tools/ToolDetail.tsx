import { toErrorMessage } from "@mdcz/shared/error";
import type { PersonSyncJobDto, PersonSyncStartInput, PersonSyncStateDto } from "@mdcz/shared/serverDtos";
import type { ToolId } from "@mdcz/shared/toolCatalog";
import type {
  AmazonPosterLookupResult,
  AmazonPosterScanItem,
  BatchTranslateApplyResultItem,
  BatchTranslateScanItem,
  MediaServerConnectionCheckResult,
  SubtitleMatchResult,
} from "@mdcz/shared/toolTypes";
import { useT } from "@mdcz/views/i18n";
import { useToolNavigationStore } from "@mdcz/views/state/toolNavigationStore";
import {
  AmazonPosterWorkspaceDetail,
  BatchNfoTranslatorWorkspaceDetail,
  CrawlerTesterDetail,
  PersonMediaLibraryDetail,
  type PersonServer,
  type PersonSyncMode,
  SingleFileScraperDetail,
  SubtitleMatcherDetail,
  SymlinkManagerDetail,
  ToolDetailShell,
} from "@mdcz/views/tools";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { api, getLibraryAssetSrc, subscribeTaskNotifications } from "../../client";
import { queryKeys } from "../../lib/queryKeys";
import { AppLink, ErrorBanner } from "../../routeCommon";
import { toRunState } from "../toolsController";
import { NameMappings } from "./NameMappings";

const isRemoteImageCandidate = (value: string): boolean => /^(?:https?:\/\/|data:|blob:)/iu.test(value.trim());

const normalizePath = (value: string): string => value.trim().replace(/\\/gu, "/").replace(/\/+$/u, "");

const resolveToolImageCandidates = (candidates: string[], roots: Array<{ hostPath: string; id: string }>): string[] => {
  const normalizedRoots = roots
    .map((root) => ({ ...root, hostPath: normalizePath(root.hostPath) }))
    .filter((root) => root.id.trim().length > 0 && root.hostPath.length > 0)
    .sort((left, right) => right.hostPath.length - left.hostPath.length);

  return candidates
    .map((candidate) => {
      const trimmed = candidate.trim();
      if (!trimmed) {
        return "";
      }
      if (isRemoteImageCandidate(trimmed)) {
        return trimmed;
      }

      const normalizedCandidate = normalizePath(trimmed);
      const root = normalizedRoots.find(
        (candidateRoot) =>
          normalizedCandidate === candidateRoot.hostPath ||
          normalizedCandidate.startsWith(`${candidateRoot.hostPath}/`),
      );
      if (!root) {
        return "";
      }

      const relativePath = normalizedCandidate.slice(root.hostPath.length).replace(/^\/+/u, "");
      return getLibraryAssetSrc({ rootId: root.id, path: relativePath });
    })
    .filter((value, index, values) => value.length > 0 && values.indexOf(value) === index);
};

const suggestDirectory = async (path: string) => await api.serverPaths.suggest({ path, intent: "workbench-scan" });

export const ToolDetail = ({ toolId }: { toolId: ToolId }) => {
  const t = useT();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [singleFileRootId, setSingleFileRootId] = useState("");
  const [amazonDialogOpen, setAmazonDialogOpen] = useState(false);
  const [amazonItems, setAmazonItems] = useState<AmazonPosterScanItem[]>([]);
  const personServer = useToolNavigationStore((state) => state.personServer);
  const setPersonServer = useToolNavigationStore((state) => state.selectPersonServer);
  const [jellyfinInfoMode, setJellyfinInfoMode] = useState<PersonSyncMode>("missing");
  const [jellyfinPhotoMode, setJellyfinPhotoMode] = useState<PersonSyncMode>("missing");
  const [embyInfoMode, setEmbyInfoMode] = useState<PersonSyncMode>("missing");
  const [embyPhotoMode, setEmbyPhotoMode] = useState<PersonSyncMode>("missing");
  const [jellyfinCheckResult, setJellyfinCheckResult] = useState<MediaServerConnectionCheckResult | null>(null);
  const [embyCheckResult, setEmbyCheckResult] = useState<MediaServerConnectionCheckResult | null>(null);
  const rootsQ = useQuery({ queryKey: queryKeys.mediaRoots.list, queryFn: () => api.mediaRoots.list(), retry: false });
  const librariesQ = useQuery({ queryKey: queryKeys.libraries.all, queryFn: () => api.libraries.list(), retry: false });
  const browserQ = useQuery({
    queryKey: queryKeys.browser.list(singleFileRootId),
    queryFn: () => api.browser.list({ rootId: singleFileRootId, relativePath: "" }),
    enabled: Boolean(singleFileRootId),
    retry: false,
  });
  const executeM = useMutation({
    mutationFn: (input: Parameters<typeof api.tools.execute>[0]) => api.tools.execute(input),
    onSuccess: async (_response, input) => {
      if (input.toolId === "single-file-scraper") {
        await queryClient.invalidateQueries({ queryKey: queryKeys.scrape.history() });
      }
    },
  });
  const personSyncQ = useQuery({
    queryKey: queryKeys.personSync,
    queryFn: () => api.tools.personSyncStatus(),
    refetchInterval: 2000,
    enabled: toolId === "media-library-tools",
    retry: false,
  });
  useEffect(() => {
    if (toolId !== "media-library-tools") return;
    return subscribeTaskNotifications({
      onNotification: (event) => {
        if (event.kind === "person-sync")
          queryClient.setQueryData<PersonSyncStateDto>(queryKeys.personSync, (current) =>
            current ? { ...current, job: event.job } : current,
          );
        // Sync events have no replay, so every (re)connect rereads the job.
        else if (event.kind === "invalidate" && event.resources.includes("ready"))
          void queryClient.invalidateQueries({ queryKey: queryKeys.personSync });
      },
    });
  }, [queryClient, toolId]);
  const startPersonSyncM = useMutation({
    mutationFn: (input: PersonSyncStartInput) => api.tools.startPersonSync(input),
    // The stream may already have delivered a newer state of the same job.
    onSuccess: (job) =>
      queryClient.setQueryData(queryKeys.personSync, (current: PersonSyncStateDto | undefined) =>
        current ? { ...current, job: current.job?.id === job.id ? current.job : job } : current,
      ),
  });
  const personSync = personSyncQ.data?.job ?? null;
  const runningSync = personSync?.status === "running" ? personSync : null;
  // The server picker is locked while a sync runs, so a page reloaded mid-sync opens on that sync's server and,
  // until the user picks one, stays there to show its outcome.
  const activeServer = runningSync?.server ?? personServer ?? personSync?.server ?? "emby";
  const syncRunning = (server: PersonServer, kind: PersonSyncJobDto["kind"]) =>
    runningSync?.server === server && runningSync.kind === kind;
  const syncProgress = (server: PersonServer) =>
    runningSync?.server === server && runningSync.total > 0 ? (runningSync.current / runningSync.total) * 100 : 0;
  const state = toRunState(executeM);
  const roots = rootsQ.data?.roots ?? [];
  const browserEntries = browserQ.data?.entries ?? [];
  const lookupAmazonPoster = useCallback(async (item: AmazonPosterScanItem): Promise<AmazonPosterLookupResult> => {
    const response = await api.tools.execute({
      toolId: "amazon-poster",
      action: "lookup",
      nfoPath: item.nfoPath,
      title: item.title,
    });
    return response.data as AmazonPosterLookupResult;
  }, []);
  const resolveAmazonPosterImageCandidates = useCallback(
    async (candidates: string[]) => resolveToolImageCandidates(candidates, roots),
    [roots],
  );

  return (
    <ToolDetailShell toolId={toolId}>
      {toolId === "single-file-scraper" && (
        <>
          {rootsQ.error && <ErrorBanner>{toErrorMessage(rootsQ.error)}</ErrorBanner>}
          <SingleFileScraperDetail
            browserEntries={browserEntries}
            roots={roots}
            libraries={librariesQ.data?.libraries ?? []}
            state={state}
            workbenchLink={
              <AppLink className="text-sm font-medium underline-offset-4 hover:underline" to="/workbench">
                {t.web.openWorkbench}
              </AppLink>
            }
            onRootChange={setSingleFileRootId}
            onRun={(input) => void executeM.mutate({ toolId, ...input })}
          />
        </>
      )}
      {toolId === "crawler-tester" && (
        <CrawlerTesterDetail state={state} onRun={(input) => void executeM.mutate({ toolId, ...input })} />
      )}
      {toolId === "symlink-manager" && (
        <SymlinkManagerDetail state={state} onRun={(input) => void executeM.mutate({ toolId, ...input })} />
      )}
      {toolId === "name-mappings" && <NameMappings />}
      {toolId === "subtitle-matcher" && (
        <SubtitleMatcherDetail
          loadDirectorySuggestions={suggestDirectory}
          onMatch={async (input) => (await api.tools.execute({ toolId, ...input })).data as SubtitleMatchResult}
        />
      )}
      {toolId === "batch-nfo-translator" && (
        <>
          {librariesQ.error && <ErrorBanner>{toErrorMessage(librariesQ.error)}</ErrorBanner>}
          {librariesQ.isPending && <p role="status">{t.common.loading}</p>}
          {librariesQ.data && (
            <BatchNfoTranslatorWorkspaceDetail
              libraries={librariesQ.data.libraries}
              onApply={async (items, batchSize, mode) => {
                const response = await executeM.mutateAsync({ toolId, action: "apply", mode, batchSize, items });
                const data = response.data as { results?: BatchTranslateApplyResultItem[] } | undefined;
                return data?.results ?? [];
              }}
              onScan={async (directory, mode) => {
                const response = await executeM.mutateAsync({ toolId, action: "scan", mode, directory });
                const data = response.data as { items?: BatchTranslateScanItem[] } | undefined;
                return data?.items ?? [];
              }}
            />
          )}
        </>
      )}
      {toolId === "media-library-tools" && (
        <>
          <PersonMediaLibraryDetail
            activeServer={activeServer}
            syncState={personSyncQ.data}
            settingsDisabled={startPersonSyncM.isPending}
            jellyfin={{
              checkPending: executeM.isPending && executeM.variables?.toolId === "media-library-tools",
              checkResult: jellyfinCheckResult,
              infoMode: jellyfinInfoMode,
              photoMode: jellyfinPhotoMode,
              infoSyncRunning: syncRunning("jellyfin", "info"),
              photoSyncRunning: syncRunning("jellyfin", "photo"),
              progress: syncProgress("jellyfin"),
              infoText: jellyfinInfoMode === "missing" ? t.web.jellyfinInfoMissing : t.web.jellyfinInfoAll,
              photoText: jellyfinPhotoMode === "missing" ? t.web.jellyfinPhotoMissing : t.web.jellyfinPhotoAll,
            }}
            emby={{
              checkPending: executeM.isPending && executeM.variables?.toolId === "media-library-tools",
              checkResult: embyCheckResult,
              infoMode: embyInfoMode,
              photoMode: embyPhotoMode,
              infoSyncRunning: syncRunning("emby", "info"),
              photoSyncRunning: syncRunning("emby", "photo"),
              progress: syncProgress("emby"),
              infoText: embyInfoMode === "missing" ? t.web.embyInfoMissing : t.web.embyInfoAll,
              photoText: embyPhotoMode === "missing" ? t.web.embyPhotoMissing : t.web.embyPhotoAll,
              photoNotice: t.web.photoAdminNotice,
            }}
            onCheck={async (server) => {
              const response = await executeM.mutateAsync({ toolId, server });
              const result = response.data as MediaServerConnectionCheckResult;
              if (server === "jellyfin") setJellyfinCheckResult(result);
              else setEmbyCheckResult(result);
            }}
            onInfoModeChange={(server, mode) => {
              if (server === "jellyfin") setJellyfinInfoMode(mode);
              else setEmbyInfoMode(mode);
            }}
            onPhotoModeChange={(server, mode) => {
              if (server === "jellyfin") setJellyfinPhotoMode(mode);
              else setEmbyPhotoMode(mode);
            }}
            onOpenSettings={() => void navigate({ to: "/settings", search: { section: "mediaServer" } })}
            onServerChange={setPersonServer}
            onSyncInfo={(server) =>
              startPersonSyncM.mutate({
                server,
                kind: "info",
                mode: server === "jellyfin" ? jellyfinInfoMode : embyInfoMode,
              })
            }
            onSyncPhoto={(server) =>
              startPersonSyncM.mutate({
                server,
                kind: "photo",
                mode: server === "jellyfin" ? jellyfinPhotoMode : embyPhotoMode,
              })
            }
          />
          {startPersonSyncM.error && <ErrorBanner>{toErrorMessage(startPersonSyncM.error)}</ErrorBanner>}
        </>
      )}
      {toolId === "amazon-poster" && (
        <AmazonPosterWorkspaceDetail
          dialogOpen={amazonDialogOpen}
          items={amazonItems}
          scanning={executeM.isPending}
          onApply={async (items) => {
            await executeM.mutateAsync({ toolId, action: "apply", items });
            setAmazonDialogOpen(false);
          }}
          onDialogOpenChange={setAmazonDialogOpen}
          onLookup={lookupAmazonPoster}
          resolveImageCandidates={resolveAmazonPosterImageCandidates}
          onScan={async (rootDir) => {
            const response = await executeM.mutateAsync({ toolId, action: "scan", rootDir });
            const data = response.data as { items?: AmazonPosterScanItem[] } | undefined;
            setAmazonItems(data?.items ?? []);
            setAmazonDialogOpen(true);
          }}
        />
      )}
    </ToolDetailShell>
  );
};
