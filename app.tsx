import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type PointerEvent,
  type CSSProperties,
  type ReactNode,
} from "react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { toast } from "sonner";
import {
  definePluginApp,
  experimental_useSidebarThreadActions,
  experimental_useSidebarThreads,
  useBbContext,
  useBbNavigate,
  useRealtime,
  useRealtimeConnectionState,
  useSettings,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import type {
  PluginHomepageSectionProps,
  PluginSidebarThread,
  PluginThreadHeaderActionProps,
} from "@get-bb/plugin-sdk/app";
import type { rpcContract } from "./server";
import type { PluginRpcResult } from "@get-bb/plugin-sdk";
import { chatStatusFor } from "./lib/chat-status";
import { LastMessageDate, LastMessageDates } from "./components/last-message-date";
import {
  DEFAULT_WORKSPACE_ID,
  WORKSPACES_CHANGED_CHANNEL,
  WORKSPACE_MEMBERSHIPS_CHANGED_CHANNEL,
  stateRevisionSchema,
  workspaceStateChannel,
  workspaceCatalogEventSchema,
  workspaceStateEventSchema,
} from "./lib/workspaces";
import {
  useWorkspaceSelection,
  workspaceSelectionStore,
  type WorkspaceSelection,
} from "./lib/workspace-selection";
import {
  createEmptyTabHistory,
  normalizeTabHistory,
  tabHistoriesEqual,
  TABS_HISTORY_CHANGED_CHANNEL,
  type TabHistoryState,
  type TabHistoryUnavailableReason,
} from "./lib/tab-history";
import {
  normalizeTabsState,
  tabsStatesEqual,
  type TabCandidate,
  type TabEntry,
  type TabMovePosition,
  type TabsState,
} from "./lib/tabs-model";
import {
  subscribeToDesktopBrowserViewFocus,
  subscribeToDesktopCloseWindowRequest,
} from "./lib/desktop-close-request";
import { copyTextToClipboard } from "./lib/clipboard";
import { consumeHorizontalWheel } from "./lib/horizontal-wheel";
import { cycleTab, type TabCycleDirection } from "./lib/tab-cycle";
import { threadLinkUrl } from "./lib/thread-link";
import {
  buildThreadWorkIndex,
  hasNestedThreadWork,
  hasNestedThreadPendingInteraction,
  hasThreadTreePendingInteraction,
  hasThreadTreeWork,
  rootThreadFor,
  sidechatActivitySchema,
  SIDECHAT_ACTIVITY_CHANGED_CHANNEL,
  type SidechatActivity,
  type ThreadWorkIndex,
} from "./lib/thread-work";
import {
  normalizeProjectAlias,
  normalizeProjectName,
  normalizeTabTitle,
  MAX_PROJECT_NAME_LENGTH,
  RenameTabDialog,
  TabActionsContextMenu,
  TextEditDialog,
  type RenameTabTarget,
  type TabProjectActions,
  type TextEditRequest,
} from "./components/tab-actions";
import { PinnedReorderList } from "./components/pinned-reorder-list";
import { PinnedTabsList } from "./components/pinned-tabs-list";
import { NewChatSwitcher } from "./components/new-chat-switcher";
import { LocalizedSettings } from "./components/localized-settings";
import {
  ThreadChildrenMenu,
  type ThreadChildrenMenuHandle,
} from "./components/thread-children-menu";
import { createTabCommands, useTabCommandTarget } from "./lib/tab-commands";
import { childThreadTree, indexThreadChildren } from "./lib/thread-children";
import { useOverlayBounds } from "./lib/use-overlay-bounds";
import { recentProjects } from "./lib/recent-projects";
import {
  defaultTabAppearance,
  readTabAppearance,
  tabAppearanceColor,
  tabAppearanceTitle,
  type AppearanceUpdate,
  type TabAppearance,
} from "./lib/tab-appearance";
import { createFuzzyChatSearch } from "./lib/fuzzy-chat-search";
import { chatMenuTree, type ChatMenuNode } from "./lib/chat-menu-tree";
import { Icon } from "./components/ui/icon";
import { SubthreadBadge } from "./components/subthread-badge";
import {
  WorkspaceSwitcher,
  workspaceErrorMessage,
  switchWorkspaceAndRestore,
} from "./components/workspace-switcher";
import {
  translate,
  resolvePluginLocale,
  usePluginLocale,
  type PluginLocale,
  type LanguageSetting,
  type TranslationKey,
} from "./lib/plugin-locale";
import "./tabs.css";

function candidateForThread(thread: PluginSidebarThread): TabCandidate {
  return {
    threadId: thread.id,
    projectId: thread.projectId,
    title: thread.title?.trim() || thread.titleFallback?.trim() || "Untitled",
    ...(thread.parentThreadId ? { parentThreadId: thread.parentThreadId } : {}),
  };
}

function candidateKey(candidate: TabCandidate | null): string {
  return candidate === null
    ? ""
    : `${candidate.threadId}\u0000${candidate.projectId}\u0000${candidate.title}\u0000${candidate.parentThreadId ?? ""}`;
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function unavailableHistoryLabel(
  reason: TabHistoryUnavailableReason,
  locale: PluginLocale,
): string {
  return translate(locale, reason === "archived" ? "Archived" : "Deleted");
}

function isCloseCurrentTabShortcut(event: KeyboardEvent): boolean {
  return (
    event.ctrlKey &&
    !event.altKey &&
    !event.metaKey &&
    !event.shiftKey &&
    !event.repeat &&
    event.key.toLowerCase() === "w"
  );
}

function isReopenClosedTabShortcut(event: KeyboardEvent): boolean {
  return (
    event.ctrlKey !== event.metaKey &&
    event.shiftKey &&
    !event.altKey &&
    !event.repeat &&
    !event.isComposing &&
    (event.code === "KeyT" || event.key.toLowerCase() === "t")
  );
}

function isCyclePluginTabsShortcut(event: KeyboardEvent): boolean {
  return event.ctrlKey && !event.altKey && !event.metaKey && !event.repeat && event.key === "Tab";
}

function isDialogKeyboardTarget(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    target.closest('[role="dialog"], [role="alertdialog"]') !== null
  );
}

function isBrowserChromeKeyboardTarget(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && target.closest("[data-app-browser]") !== null;
}

const COMPACT_TAB_LAYOUT_MEDIA_QUERY = "(max-width: 767px), (pointer: coarse)";
const LEGACY_RIGHT_TAB_LIST_BUTTON_POSITION = "\u0421\u043f\u0440\u0430\u0432\u0430";

function useCompactTabLayout(): boolean {
  const [isCompact, setIsCompact] = useState(() => {
    if (typeof window.matchMedia !== "function") return false;
    return window.matchMedia(COMPACT_TAB_LAYOUT_MEDIA_QUERY).matches;
  });

  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const mediaQuery = window.matchMedia(COMPACT_TAB_LAYOUT_MEDIA_QUERY);
    const update = () => setIsCompact(mediaQuery.matches);
    update();
    mediaQuery.addEventListener("change", update);
    return () => mediaQuery.removeEventListener("change", update);
  }, []);

  return isCompact;
}

const ACTIVE_WORKFLOW_REVALIDATION_MS = 15_000;
const IDLE_WORKFLOW_REVALIDATION_MS = 30_000;
const HISTORY_MENU_PAGE_SIZE = 8;
const HISTORY_MORE_HOVER_DELAY_MS = 300;
const DOUBLE_SHIFT_INTERVAL_MS = 350;
const MENU_HOVER_DELAY_MS = 300;
const MENU_LEAVE_DELAY_MS = 120;
// A newly created chat can be the first route seen by a freshly mounted overlay.

type WorkspaceScope = Pick<WorkspaceSelection, "workspaceId" | "generation">;

interface TabsListRequest extends WorkspaceScope {
  catalogRevision: number;
  key: string;
  workflowThreadIds: string[];
}

interface ActivitySyncRequest extends WorkspaceScope {
  key: string;
  threads: TabCandidate[];
  reopen: boolean;
}

interface HistoryVisitRequest extends WorkspaceScope {
  candidate: TabCandidate;
  key: string;
}

function canonicalThreadIds(threadIds: Iterable<string>): string[] {
  return [...new Set(threadIds)].sort();
}

function workflowRequestKey(threadIds: readonly string[]): string {
  return threadIds.join("\u0000");
}

function activityRequestKey(threads: readonly TabCandidate[]): string {
  return threads.map(candidateKey).join("\u0001");
}

function historyStartsWithCandidate(history: TabHistoryState, candidate: TabCandidate): boolean {
  const first = history.entries[0];
  return (
    first !== undefined &&
    first.threadId === candidate.threadId &&
    first.projectId === candidate.projectId &&
    first.title === candidate.title &&
    first.parentThreadId === candidate.parentThreadId
  );
}

function stateContainsCandidate(state: TabsState | null, candidate: TabCandidate): boolean {
  return (
    state?.entries.some(
      (entry) =>
        entry.threadId === candidate.threadId &&
        entry.projectId === candidate.projectId &&
        entry.title === candidate.title &&
        entry.parentThreadId === candidate.parentThreadId,
    ) ?? false
  );
}

function documentIsVisible(): boolean {
  return typeof document === "undefined" || document.hidden !== true;
}

function useDocumentVisibility(): boolean {
  const [visible, setVisible] = useState(documentIsVisible);

  useEffect(() => {
    const update = () => setVisible(documentIsVisible());
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, []);

  return visible;
}

function useTabsState(enabled = true) {
  const settings = useSettings();
  const selection = useWorkspaceSelection(settings.values?.enableWorkspaces !== false);
  const selectionStore = workspaceSelectionStore();
  const isCurrentVisit = useCallback(
    (request: WorkspaceScope) => {
      const current = selectionStore.getSnapshot();
      return (
        request.workspaceId === current.workspaceId && request.generation === current.generation
      );
    },
    [selectionStore],
  );
  const visible = useDocumentVisibility();
  const connectionState = useRealtimeConnectionState();
  const [initialLoadFailures, setInitialLoadFailures] = useState(0);
  const rpc = useRpc<typeof rpcContract>();
  const rpcRef = useRef(rpc);
  const enabledRef = useRef(enabled);
  rpcRef.current = rpc;
  enabledRef.current = enabled;
  const [stateSnapshot, setStateSnapshot] = useState<{
    generation: number;
    value: TabsState;
  } | null>(null);
  const state = stateSnapshot?.generation === selection.generation ? stateSnapshot.value : null;
  const stateRef = useRef<TabsState | null>(state);
  stateRef.current = state;
  const [history, setHistory] = useState<TabHistoryState>(createEmptyTabHistory);
  const historyRef = useRef(history);
  historyRef.current = history;
  const [workflowSnapshot, setWorkflowSnapshot] = useState<{
    generation: number;
    value: ReadonlySet<string>;
  } | null>(null);
  const activeWorkflowThreadIds = useMemo(
    () =>
      workflowSnapshot?.generation === selection.generation
        ? workflowSnapshot.value
        : new Set<string>(),
    [selection.generation, workflowSnapshot],
  );
  const [sidechatSnapshot, setSidechatSnapshot] = useState<SidechatActivity | null>(null);
  const activeSidechatSourceThreadIds = useMemo(
    () => new Set(sidechatSnapshot?.sourceThreadIds ?? []),
    [sidechatSnapshot],
  );
  const acceptSidechatActivity = useCallback((next: SidechatActivity | undefined) => {
    if (next === undefined) return;
    setSidechatSnapshot((previous) => {
      const generation = next.generation ?? 0;
      const previousGeneration = previous?.generation ?? 0;
      return previous !== null &&
        (previousGeneration > generation ||
          (previousGeneration === generation && previous.revision >= next.revision))
        ? previous
        : next;
    });
  }, []);
  const [errorSnapshot, setErrorSnapshot] = useState<{
    generation: number;
    value: string | null;
  } | null>(null);
  const error = errorSnapshot?.generation === selection.generation ? errorSnapshot.value : null;
  const setError = useCallback(
    (value: string | null, request: WorkspaceScope) => {
      if (isCurrentVisit(request)) setErrorSnapshot({ generation: request.generation, value });
    },
    [isCurrentVisit],
  );
  const refreshInFlightRef = useRef<Promise<void> | null>(null);
  const refreshInFlightKeyRef = useRef<string | null>(null);
  const queuedRefreshRef = useRef<TabsListRequest | null>(null);
  const lastWorkflowThreadIdsRef = useRef<readonly string[]>([]);
  const activitySyncInFlightRef = useRef<Promise<void> | null>(null);
  const activitySyncInFlightKeyRef = useRef<string | null>(null);
  const queuedActivitySyncRef = useRef<ActivitySyncRequest | null>(null);
  const historyVisitInFlightRef = useRef<Promise<void> | null>(null);
  const historyVisitInFlightKeyRef = useRef<string | null>(null);
  const queuedHistoryVisitRef = useRef<HistoryVisitRequest | null>(null);

  useLayoutEffect(() => {
    // Old requests may finish, but cannot hold the next visit's queues or consume its work.
    refreshInFlightRef.current = null;
    refreshInFlightKeyRef.current = null;
    queuedRefreshRef.current = null;
    activitySyncInFlightRef.current = null;
    activitySyncInFlightKeyRef.current = null;
    queuedActivitySyncRef.current = null;
    lastWorkflowThreadIdsRef.current = [];
    setInitialLoadFailures(0);
  }, [selection.generation]);

  const acceptState = useCallback(
    (next: TabsState, request: WorkspaceScope, stateRevision?: number) => {
      if (
        !isCurrentVisit(request) ||
        request.workspaceId === null ||
        !selectionStore.acceptStateRevision(request.workspaceId, stateRevision)
      )
        return false;
      const normalized = normalizeTabsState(next);
      stateRef.current = normalized;
      setStateSnapshot((previous) =>
        previous?.generation === request.generation && tabsStatesEqual(previous.value, normalized)
          ? previous
          : { generation: request.generation, value: normalized },
      );
      setError(null, request);
      setInitialLoadFailures(0);
      return true;
    },
    [isCurrentVisit, selectionStore, setError],
  );

  const acceptHistory = useCallback((next: TabHistoryState) => {
    const normalized = normalizeTabHistory(next);
    historyRef.current = normalized;
    setHistory((previous) => (tabHistoriesEqual(previous, normalized) ? previous : normalized));
  }, []);

  const acceptWorkflowActivity = useCallback(
    (threadIds: readonly string[] | undefined, request: WorkspaceScope) => {
      if (!isCurrentVisit(request)) return;
      const value = new Set(threadIds ?? []);
      setWorkflowSnapshot((previous) =>
        previous?.generation === request.generation &&
        previous.value.size === value.size &&
        [...previous.value].every((id) => value.has(id))
          ? previous
          : { generation: request.generation, value },
      );
    },
    [isCurrentVisit],
  );

  const refresh = useCallback(
    (workflowThreadIds: readonly string[] = []): Promise<void> => {
      if (!enabledRef.current) return Promise.resolve();
      const canonicalIds = canonicalThreadIds(workflowThreadIds);
      lastWorkflowThreadIdsRef.current = canonicalIds;
      const current = selectionStore.getSnapshot();
      const request: TabsListRequest = {
        workspaceId: current.workspaceId,
        generation: current.generation,
        catalogRevision: current.revision,
        key: JSON.stringify([
          current.workspaceId,
          current.generation,
          workflowRequestKey(canonicalIds),
        ]),
        workflowThreadIds: canonicalIds,
      };
      const inFlight = refreshInFlightRef.current;
      if (inFlight !== null) {
        if (
          refreshInFlightKeyRef.current === request.key ||
          queuedRefreshRef.current?.key === request.key
        ) {
          return inFlight;
        }
        queuedRefreshRef.current = request;
        return inFlight;
      }

      const drain = async () => {
        let next: TabsListRequest | null = request;
        while (next !== null) {
          if (!enabledRef.current || !isCurrentVisit(next)) return;
          refreshInFlightKeyRef.current = next.key;
          try {
            const result: PluginRpcResult<(typeof rpcContract)["tabs_list"]> =
              await rpcRef.current.call("tabs_list", {
                workspaceId: next.workspaceId,
                workflowThreadIds: next.workflowThreadIds,
              });
            if (!isCurrentVisit(next)) return;
            selectionStore.acceptCatalog(
              result.workspaces ??
                (selectionStore.getSnapshot().workspaces.length > 0
                  ? selectionStore.getSnapshot().workspaces
                  : [{ id: DEFAULT_WORKSPACE_ID, name: "Work", defaultName: "Work" }]),
              next.catalogRevision,
              result.stateRevision,
            );
            const currentSelection = selectionStore.getSnapshot();
            if (
              next.workspaceId === null &&
              currentSelection.workspaceId === (result.workspaceId ?? DEFAULT_WORKSPACE_ID)
            ) {
              next = {
                ...next,
                workspaceId: currentSelection.workspaceId,
                generation: currentSelection.generation,
              };
            }
            acceptSidechatActivity(result.sidechatActivity);
            if (acceptState(result.state, next, result.stateRevision)) {
              acceptWorkflowActivity(result.activeWorkflowThreadIds, next);
              if (result.history !== undefined) acceptHistory(result.history);
            } else if (isCurrentVisit(next) && stateRef.current === null) {
              // Another surface already knows a newer snapshot; use the existing cold retry.
              setInitialLoadFailures((count) => count + 1);
            }
          } catch (cause) {
            if (!isCurrentVisit(next)) return;
            if (errorMessage(cause).includes("Workspace no longer exists")) {
              try {
                const catalog = await rpcRef.current.call("tabs_workspaces_list", null);
                if (!isCurrentVisit(next)) return;
                selectionStore.acceptCatalog(
                  catalog.workspaces,
                  next.catalogRevision,
                  catalog.stateRevision,
                );
              } catch {
                /* Preserve the original actionable failure below. */
              }
            }
            setError(errorMessage(cause), next);
            if (isCurrentVisit(next) && stateRef.current === null)
              setInitialLoadFailures((count) => count + 1);
          }
          if (!isCurrentVisit(next)) return;
          const queued = queuedRefreshRef.current;
          queuedRefreshRef.current = null;
          next = queued !== null && queued.key !== next.key ? queued : null;
        }
      };

      const operation = drain();
      refreshInFlightRef.current = operation;
      const clear = () => {
        if (refreshInFlightRef.current !== operation) return;
        refreshInFlightRef.current = null;
        refreshInFlightKeyRef.current = null;
      };
      void operation.then(clear, clear);
      return operation;
    },
    [
      acceptHistory,
      acceptState,
      acceptWorkflowActivity,
      acceptSidechatActivity,
      isCurrentVisit,
      selectionStore,
      setError,
    ],
  );

  useEffect(() => {
    if (!enabled || !visible || connectionState !== "connected") return;
    // Reuse the last probe key so visibility/workflow effects share one request.
    void refresh(lastWorkflowThreadIdsRef.current);
  }, [enabled, visible, connectionState, refresh]);

  useEffect(() => {
    if (enabled && visible && connectionState === "connected" && stateRef.current === null)
      void refresh();
  }, [selection.generation, enabled, visible, connectionState, refresh]);

  // Cold-start RPCs can fail while the host/plugin generation is becoming ready.
  // Retry only until the first snapshot arrives; never poll healthy empty lists.
  useEffect(() => {
    if (
      !enabled ||
      !visible ||
      connectionState !== "connected" ||
      state !== null ||
      initialLoadFailures === 0
    )
      return;
    const delay = Math.min(1000 * 2 ** Math.min(initialLoadFailures - 1, 4), 15000);
    const timer = window.setTimeout(() => void refresh(), delay);
    return () => window.clearTimeout(timer);
  }, [enabled, visible, connectionState, state, initialLoadFailures, refresh]);

  useRealtime(workspaceStateChannel(selection.workspaceId ?? "__pending"), (payload) => {
    const parsed = workspaceStateEventSchema.safeParse(payload);
    if (!enabled || !parsed.success || parsed.data.workspaceId !== selection.workspaceId) return;
    acceptState(parsed.data.state, selection, parsed.data.stateRevision);
  });

  useRealtime(SIDECHAT_ACTIVITY_CHANGED_CHANNEL, (payload) => {
    const parsed = sidechatActivitySchema.safeParse(payload);
    if (parsed.success) acceptSidechatActivity(parsed.data);
  });

  useRealtime(WORKSPACES_CHANGED_CHANNEL, (payload) => {
    const parsed = workspaceCatalogEventSchema.safeParse(payload);
    if (parsed.success)
      selectionStore.acceptCatalog(parsed.data.workspaces, undefined, parsed.data.stateRevision);
  });

  useRealtime(TABS_HISTORY_CHANGED_CHANNEL, (payload) => {
    if (!enabled) return;
    acceptHistory(normalizeTabHistory(payload));
  });

  const syncActivity = useCallback(
    (threads: readonly TabCandidate[], reopen = false): Promise<void> => {
      const candidates = [...threads];
      if (
        candidates.length === 0 ||
        selection.workspaceId === null ||
        !isCurrentVisit({ workspaceId: selection.workspaceId, generation: selection.generation })
      )
        return Promise.resolve();
      const request: ActivitySyncRequest = {
        workspaceId: selection.workspaceId,
        generation: selection.generation,
        key: JSON.stringify([
          selection.workspaceId,
          selection.generation,
          activityRequestKey(candidates),
          reopen,
        ]),
        threads: candidates,
        reopen,
      };
      const inFlight = activitySyncInFlightRef.current;
      if (inFlight !== null) {
        if (
          activitySyncInFlightKeyRef.current === request.key ||
          queuedActivitySyncRef.current?.key === request.key
        ) {
          return inFlight;
        }
        queuedActivitySyncRef.current = request;
        return inFlight;
      }

      const latestCandidate = request.threads.at(-1);
      if (
        latestCandidate !== undefined &&
        stateContainsCandidate(stateRef.current, latestCandidate)
      ) {
        return Promise.resolve();
      }

      const drain = async () => {
        let next: ActivitySyncRequest | null = request;
        while (next !== null) {
          if (!isCurrentVisit(next)) return;
          activitySyncInFlightKeyRef.current = next.key;
          const latest = next.threads.at(-1);
          if (latest === undefined || !stateContainsCandidate(stateRef.current, latest)) {
            try {
              const result = await rpcRef.current.call("tabs_sync_activity", {
                workspaceId: next.workspaceId ?? undefined,
                threads: next.threads,
                reopen: next.reopen,
              });
              acceptState(result.state, next, result.stateRevision);
            } catch (cause) {
              setError(errorMessage(cause), next);
            }
          }
          if (!isCurrentVisit(next)) return;
          const queued = queuedActivitySyncRef.current;
          queuedActivitySyncRef.current = null;
          next = queued !== null && queued.key !== next.key ? queued : null;
        }
      };

      const operation = drain();
      activitySyncInFlightRef.current = operation;
      const clear = () => {
        if (activitySyncInFlightRef.current !== operation) return;
        activitySyncInFlightRef.current = null;
        activitySyncInFlightKeyRef.current = null;
      };
      void operation.then(clear, clear);
      return operation;
    },
    [acceptState, isCurrentVisit, selection.workspaceId, selection.generation, setError],
  );

  const recordHistory = useCallback(
    (candidate: TabCandidate): Promise<void> => {
      if (!enabledRef.current) return Promise.resolve();
      const current = selectionStore.getSnapshot();
      const request: HistoryVisitRequest = {
        workspaceId: current.workspaceId,
        generation: current.generation,
        candidate,
        key: JSON.stringify([current.workspaceId, current.generation, candidateKey(candidate)]),
      };
      const inFlight = historyVisitInFlightRef.current;
      if (inFlight !== null) {
        if (
          historyVisitInFlightKeyRef.current === request.key ||
          queuedHistoryVisitRef.current?.key === request.key
        ) {
          return inFlight;
        }
        queuedHistoryVisitRef.current = request;
        return inFlight;
      }

      if (historyStartsWithCandidate(historyRef.current, request.candidate)) {
        return Promise.resolve();
      }

      const drain = async () => {
        let next: HistoryVisitRequest | null = request;
        while (next !== null) {
          if (!enabledRef.current) {
            queuedHistoryVisitRef.current = null;
            break;
          }
          historyVisitInFlightKeyRef.current = next.key;
          if (!historyStartsWithCandidate(historyRef.current, next.candidate)) {
            try {
              const result = await rpcRef.current.call("tabs_history_visit", next.candidate);
              if (isCurrentVisit(next)) acceptHistory(result.history);
            } catch (cause) {
              setError(errorMessage(cause), next);
            }
          }

          const queued = queuedHistoryVisitRef.current;
          queuedHistoryVisitRef.current = null;
          next = queued !== null && queued.key !== next.key ? queued : null;
        }
      };

      const operation = drain();
      historyVisitInFlightRef.current = operation;
      const clear = () => {
        if (historyVisitInFlightRef.current !== operation) return;
        historyVisitInFlightRef.current = null;
        historyVisitInFlightKeyRef.current = null;
      };
      void operation.then(clear, clear);
      return operation;
    },
    [acceptHistory, isCurrentVisit, selectionStore, setError],
  );

  const mutateState = useCallback(
    async function mutateState<Result extends { state: TabsState; stateRevision?: number }>(
      invoke: (workspaceId: string) => Promise<Result>,
    ): Promise<Result | null> {
      if (selection.workspaceId === null || !isCurrentVisit(selection)) return null;
      try {
        const result = await invoke(selection.workspaceId);
        if (!isCurrentVisit(selection)) return null;
        acceptState(result.state, selection, result.stateRevision);
        return { ...result, state: stateRef.current ?? result.state };
      } catch (cause) {
        setError(errorMessage(cause), selection);
        return null;
      }
    },
    [acceptState, isCurrentVisit, selection, setError],
  );

  const setFavorite = useCallback(
    async (threadId: string, favorite: boolean, candidate?: TabCandidate) => {
      const result = await mutateState((workspaceId) =>
        rpcRef.current.call("tabs_set_favorite", {
          workspaceId,
          threadId,
          favorite,
          ...(candidate ? { candidate } : {}),
        }),
      );
      return result?.state ?? null;
    },
    [mutateState],
  );

  const setPinned = useCallback(
    async (threadId: string, pinned: boolean, candidate?: TabCandidate) => {
      const result = await mutateState((workspaceId) =>
        pinned && candidate !== undefined
          ? rpcRef.current.call("tabs_open", { ...candidate, workspaceId })
          : rpcRef.current.call("tabs_set_pinned", { workspaceId, threadId, pinned }),
      );
      return result?.state ?? null;
    },
    [mutateState],
  );

  const close = useCallback(
    (threadId: string, remember = true) => {
      const index =
        stateRef.current?.entries.findIndex((entry) => entry.threadId === threadId) ?? -1;
      const entry = stateRef.current?.entries[index];
      const sequence = selectionStore.nextCloseSequence();
      return mutateState(async (workspaceId) => {
        const result = await rpcRef.current.call("tabs_close", { workspaceId, threadId });
        if (remember && result.removed && entry !== undefined)
          selectionStore.rememberClosed(workspaceId, entry, index, sequence);
        return result;
      });
    },
    [mutateState, selectionStore],
  );

  const restoreTab = useCallback(
    (entry: TabEntry, index: number, sequence?: number) =>
      mutateState(async (workspaceId) => {
        const result = await rpcRef.current.call("tabs_restore", { workspaceId, entry, index });
        selectionStore.forgetClosed(workspaceId, entry.threadId, sequence);
        return result;
      }),
    [mutateState, selectionStore],
  );

  const move = useCallback(
    async (sourceThreadId: string, targetThreadId: string, position: TabMovePosition) => {
      const result = await mutateState((workspaceId) =>
        rpcRef.current.call("tabs_move", { workspaceId, sourceThreadId, targetThreadId, position }),
      );
      return result?.state ?? null;
    },
    [mutateState],
  );

  const visitIsCurrent = useCallback(
    () => isCurrentVisit({ workspaceId: selection.workspaceId, generation: selection.generation }),
    [isCurrentVisit, selection.workspaceId, selection.generation],
  );

  return {
    activeWorkflowThreadIds,
    activeSidechatSourceThreadIds,
    close,
    restoreTab,
    error,
    history,
    move,
    recordHistory,
    refresh,
    setPinned,
    setFavorite,
    state,
    syncActivity,
    workspaceId: selection.workspaceId,
    workspaceGeneration: selection.generation,
    isCurrentVisit: visitIsCurrent,
  };
}

function useWorkflowRevalidation({
  activeWorkflowThreadIds,
  enabled,
  refresh,
  state,
  workflowThreadIds,
}: {
  activeWorkflowThreadIds: ReadonlySet<string>;
  enabled: boolean;
  refresh: (workflowThreadIds?: readonly string[]) => Promise<void>;
  state: TabsState | null;
  workflowThreadIds: readonly string[];
}): void {
  const visible = useDocumentVisibility();
  const stateReady = state !== null;
  const workflowIdsKey = workflowRequestKey(canonicalThreadIds(workflowThreadIds));
  const stableWorkflowIds = useMemo(
    () => (workflowIdsKey === "" ? [] : workflowIdsKey.split("\u0000")),
    [workflowIdsKey],
  );
  const stateEntryKey = workflowRequestKey(
    canonicalThreadIds(state?.entries.map((entry) => entry.threadId) ?? []),
  );
  const hasAdditionalWorkflowIds = stableWorkflowIds.some(
    (threadId) => !stateEntryKey.split("\u0000").includes(threadId),
  );
  const additionalWorkflowProbeKey = `${stateEntryKey}\u0001${workflowIdsKey}`;
  const lastAdditionalWorkflowProbeKeyRef = useRef<string | null>(null);
  const activeWorkflowKey = workflowRequestKey(canonicalThreadIds(activeWorkflowThreadIds));
  const intervalMs =
    activeWorkflowKey === "" ? IDLE_WORKFLOW_REVALIDATION_MS : ACTIVE_WORKFLOW_REVALIDATION_MS;
  useEffect(() => {
    if (
      !enabled ||
      !stateReady ||
      !visible ||
      !hasAdditionalWorkflowIds ||
      lastAdditionalWorkflowProbeKeyRef.current === additionalWorkflowProbeKey
    ) {
      return;
    }
    lastAdditionalWorkflowProbeKeyRef.current = additionalWorkflowProbeKey;
    void refresh(stableWorkflowIds);
  }, [
    additionalWorkflowProbeKey,
    enabled,
    hasAdditionalWorkflowIds,
    refresh,
    stableWorkflowIds,
    stateReady,
    visible,
  ]);

  useEffect(() => {
    if (!enabled || !stateReady || !visible || stableWorkflowIds.length === 0) {
      return;
    }
    const timer = window.setInterval(() => {
      if (documentIsVisible()) void refresh(stableWorkflowIds);
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [enabled, intervalMs, refresh, stableWorkflowIds, stateReady, visible]);
}

interface InlineRenameTarget extends RenameTabTarget {
  value: string;
}

interface DraggedTab {
  threadId: string;
}

interface TabDropTarget {
  position: TabMovePosition;
  targetThreadId: string;
}

function isNoopPinnedMove(
  entries: readonly TabEntry[],
  sourceThreadId: string,
  targetThreadId: string,
  position: TabMovePosition,
): boolean {
  const pinnedThreadIds = entries.filter((entry) => entry.pinned).map((entry) => entry.threadId);
  const sourceIndex = pinnedThreadIds.indexOf(sourceThreadId);
  const targetIndex = pinnedThreadIds.indexOf(targetThreadId);
  if (sourceIndex === -1 || targetIndex === -1) return true;
  if (sourceIndex === targetIndex) return true;
  return position === "before" ? sourceIndex === targetIndex - 1 : sourceIndex === targetIndex + 1;
}

interface PresentedTab {
  entry: TabEntry;
  hasNestedWork: boolean;
  hasNestedWaiting: boolean;
  isSubthread: boolean;
  isUnread: boolean;
  isWorking: boolean;
  isWaiting: boolean;
  projectName: string;
  title: string;
  unavailableReason: TabHistoryUnavailableReason | null;
}

type SearchTab = Pick<
  PresentedTab,
  "entry" | "title" | "projectName" | "isSubthread" | "unavailableReason"
>;
const EMPTY_SEARCH_CANDIDATES: (TabCandidate & { archived?: boolean; projectName?: string })[] = [];

interface InlineBranch {
  expanded: boolean;
  toggle: () => void;
}

/** Owns the expanded state of one chat-list node when subthreads unfold inside the menu. */
function ChatMenuBranch({
  node,
  render,
}: {
  node: Pick<ChatMenuNode<PresentedTab>, "tab"> & {
    children: readonly ChatMenuNode<PresentedTab>[];
  };
  render: (
    tab: PresentedTab,
    children: readonly ChatMenuNode<PresentedTab>[],
    inline: InlineBranch,
  ) => ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  return render(node.tab, node.children, { expanded, toggle: () => setExpanded((v) => !v) });
}

function buildSearchableTabs(
  state: TabsState,
  projects: readonly { id: string; name: string; isPersonal: boolean }[],
  workIndex: ThreadWorkIndex,
  locale: PluginLocale = "en",
): SearchTab[] {
  const threadsById = workIndex.threadsById;
  const projectsById = new Map(projects.map((project) => [project.id, project]));

  return [...state.entries]
    .sort((left, right) => Number(right.pinned) - Number(left.pinned))
    .map((entry) => {
      const liveThread = threadsById.get(entry.threadId);
      const liveProject = projectsById.get(entry.projectId);
      return {
        entry,
        isSubthread: Boolean(
          liveThread === undefined ? entry.parentThreadId : liveThread.parentThreadId,
        ),
        projectName: liveProject?.isPersonal
          ? translate(locale, "Personal")
          : liveProject?.name || translate(locale, "Project"),
        title:
          liveThread?.title?.trim() ||
          liveThread?.titleFallback?.trim() ||
          (entry.title === "Untitled" ? translate(locale, "Untitled") : entry.title),
        unavailableReason: null,
      };
    });
}

function buildPresentedTabs(
  state: TabsState,
  projects: readonly { id: string; name: string; isPersonal: boolean }[],
  workIndex: ThreadWorkIndex,
  locale: PluginLocale = "en",
): PresentedTab[] {
  return buildSearchableTabs(state, projects, workIndex, locale).map((tab) => {
    const liveThread = workIndex.threadsById.get(tab.entry.threadId);
    return {
      ...tab,
      hasNestedWork: hasNestedThreadWork(tab.entry.threadId, workIndex),
      hasNestedWaiting:
        liveThread !== undefined && hasNestedThreadPendingInteraction(liveThread.id, workIndex),
      isUnread: liveThread?.isUnread ?? false,
      isWorking: hasThreadTreeWork(tab.entry.threadId, workIndex),
      isWaiting:
        liveThread !== undefined && hasThreadTreePendingInteraction(liveThread.id, workIndex),
    };
  });
}

function buildPresentedHistoryTabs(
  history: TabHistoryState,
  projects: readonly { id: string; name: string; isPersonal: boolean }[],
  workIndex: ThreadWorkIndex,
  locale: PluginLocale = "en",
): PresentedTab[] {
  const unavailableByThreadId = new Map(
    history.entries.map((entry) => [entry.threadId, entry.unavailableReason ?? null]),
  );
  return buildPresentedTabs(
    {
      version: 1,
      // Deletion is final, so deleted chats leave the list; archived ones stay as tombstones.
      entries: history.entries
        .filter((entry) => entry.unavailableReason !== "deleted")
        .map((entry) => ({
          threadId: entry.threadId,
          projectId: entry.projectId,
          title: entry.title,
          ...(entry.parentThreadId ? { parentThreadId: entry.parentThreadId } : {}),
          pinned: false,
          openedAt: entry.visitedAt,
        })),
    },
    projects,
    workIndex,
    locale,
  ).map((tab) => ({
    ...tab,
    unavailableReason: unavailableByThreadId.get(tab.entry.threadId) ?? null,
  }));
}

/** The strip neighbour that takes the closed tab's place: the right one, else the left one. */
function fallbackTab(
  before: readonly TabEntry[],
  after: readonly TabEntry[],
  closing: TabEntry,
): TabEntry | null {
  const index = before.findIndex((entry) => entry.threadId === closing.threadId);
  const remaining = after.filter((entry) => entry.threadId !== closing.threadId);
  return remaining[Math.max(index, 0)] ?? remaining.at(-1) ?? null;
}

function belongsToOpenTabTree(
  thread: PluginSidebarThread,
  openTabIds: ReadonlySet<string>,
  sidebarWorkIndex: ThreadWorkIndex,
): boolean {
  let current: PluginSidebarThread | undefined = thread;
  const seen = new Set<string>();
  while (current !== undefined && !seen.has(current.id)) {
    if (openTabIds.has(current.id)) return true;
    seen.add(current.id);
    current =
      current.parentThreadId === null
        ? undefined
        : sidebarWorkIndex.threadsById.get(current.parentThreadId);
  }
  return false;
}

function workflowProbeThreadIds(
  state: TabsState | null,
  threads: readonly PluginSidebarThread[],
  sidebarWorkIndex: ThreadWorkIndex,
): string[] {
  if (state === null) return [];

  const openTabIds = new Set(
    [...state.entries, ...(state.favorites ?? [])].map((entry) => entry.threadId),
  );
  const seenThreadIds = new Set(openTabIds);
  const threadIds = [...openTabIds];
  for (const thread of threads) {
    if (!belongsToOpenTabTree(thread, openTabIds, sidebarWorkIndex)) continue;
    if (seenThreadIds.has(thread.id)) continue;
    seenThreadIds.add(thread.id);
    threadIds.push(thread.id);
  }
  return threadIds.slice(0, 100);
}

function wheelTargetsTabs(event: WheelEvent, elements: readonly (HTMLElement | null)[]): boolean {
  const targets = elements.filter((element): element is HTMLElement => element !== null);
  const path = event.composedPath();
  if (path.length > 0) return targets.some((element) => path.includes(element));
  const target = event.target;
  return target instanceof Node && targets.some((element) => element.contains(target));
}

function ChatTabsOverlay() {
  const context = useBbContext();
  const resolveRpc = useRpc<typeof rpcContract>();
  const resolveRpcRef = useRef(resolveRpc);
  resolveRpcRef.current = resolveRpc;
  const isCompactTabLayout = useCompactTabLayout();
  const settings = useSettings();
  const locale = usePluginLocale(settings.values?.language as LanguageSetting);
  const t = useCallback(
    (key: TranslationKey, variables?: Record<string, string | number>) =>
      translate(locale, key, variables),
    [locale],
  );
  const sidebar = experimental_useSidebarThreads();
  const threadActions = experimental_useSidebarThreadActions();
  const navigate = useBbNavigate();
  const showTabsOnCurrentLayout = isCompactTabLayout
    ? settings.values?.showTabsOnMobile !== false
    : settings.values?.showTabsOnDesktop !== false;
  const showTabListButton = settings.values?.showTabListButton !== false;
  const showTabListPinned = settings.values?.showTabListPinned !== false;
  const showTabListHistory = settings.values?.showTabListHistory !== false;
  const showChatListAsTree = settings.values?.showChatListAsTree !== false;
  const searchArchivedChats = settings.values?.searchArchivedChats === true;
  // A→B→A settings changes must invalidate an older optimistic reply too.
  const appearanceSource = useRef({
    values: settings.values,
    raw: settings.values?.tabAppearance,
    revision: 0,
  });
  if (
    appearanceSource.current.values !== settings.values ||
    appearanceSource.current.raw !== settings.values?.tabAppearance
  ) {
    appearanceSource.current = {
      values: settings.values,
      raw: settings.values?.tabAppearance,
      revision: appearanceSource.current.revision + 1,
    };
  }
  const storedAppearance = useMemo(
    () => readTabAppearance(settings.values?.tabAppearance) ?? defaultTabAppearance(),
    [settings.values?.tabAppearance],
  );
  const [appearanceOverride, setAppearanceOverride] = useState<{
    source: number;
    value: TabAppearance;
  } | null>(null);
  const appearance =
    appearanceOverride !== null && appearanceOverride.source === appearanceSource.current.revision
      ? appearanceOverride.value
      : storedAppearance;
  const [colorSaving, setColorSaving] = useState(false);
  const colorSavingRef = useRef(false);
  const saveAppearance = async (patch: AppearanceUpdate) => {
    const source = appearanceSource.current.revision;
    const result = await resolveRpcRef.current.call("tabs_appearance_update", patch);
    const next = readTabAppearance(result.values.tabAppearance);
    if (next !== null) setAppearanceOverride({ source, value: next });
  };
  const setColor = async (patch: AppearanceUpdate) => {
    if (colorSavingRef.current) return;
    colorSavingRef.current = true;
    setColorSaving(true);
    try {
      await saveAppearance(patch);
    } catch {
      toast.error(t("Could not save settings."));
    } finally {
      colorSavingRef.current = false;
      setColorSaving(false);
    }
  };
  const tabListButtonPosition =
    settings.values?.tabListButtonPosition === "Right" ||
    settings.values?.tabListButtonPosition === LEGACY_RIGHT_TAB_LIST_BUTTON_POSITION
      ? "right"
      : "left";
  const {
    activeWorkflowThreadIds,
    activeSidechatSourceThreadIds,
    close,
    restoreTab,
    error,
    history,
    move,
    recordHistory,
    refresh,
    setPinned,
    setFavorite,
    state,
    syncActivity,
    workspaceId,
    workspaceGeneration,
    isCurrentVisit,
  } = useTabsState(context.threadId !== null && showTabsOnCurrentLayout);
  const stripRef = useRef<HTMLDivElement | null>(null);
  const topScrollbarRef = useRef<HTMLDivElement | null>(null);
  const topScrollbarSpacerRef = useRef<HTMLDivElement | null>(null);
  const tabElementsRef = useRef(new Map<string, HTMLDivElement>());
  const lastRevealedTabRef = useRef<{ element: HTMLDivElement | undefined; width: number } | null>(
    null,
  );
  const [inlineRename, setInlineRename] = useState<InlineRenameTarget | null>(null);
  const [renameDialogTarget, setRenameDialogTarget] = useState<RenameTabTarget | null>(null);
  const [projectDialog, setProjectDialog] = useState<TextEditRequest | null>(null);
  const modalOpen = renameDialogTarget !== null || projectDialog !== null;
  const [hasHorizontalOverflow, setHasHorizontalOverflow] = useState(false);
  const [tabListMenuOpen, setTabListMenuOpen] = useState(false);
  // Phones only: the list menu shows pinned chats with drag handles instead of navigation.
  const [reorderMode, setReorderMode] = useState(false);
  const childMenusRef = useRef(new Map<string, ThreadChildrenMenuHandle>());
  const [tabSearch, setTabSearch] = useState("");
  const [remoteSearch, setRemoteSearch] = useState<{
    query: string;
    candidates: (TabCandidate & { archived?: boolean; projectName?: string })[];
    pending: boolean;
  }>({ query: "", candidates: EMPTY_SEARCH_CANDIDATES, pending: false });
  const [selectedSearchIndex, setSelectedSearchIndex] = useState(-1);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const lastShiftReleaseRef = useRef<number | null>(null);
  const shiftPressRef = useRef({ down: false, clean: false });
  const [historyVisibleCount, setHistoryVisibleCount] = useState(HISTORY_MENU_PAGE_SIZE);
  const [historyMorePending, setHistoryMorePending] = useState(false);
  const [draggedTab, setDraggedTab] = useState<DraggedTab | null>(null);
  const [dropTarget, setDropTarget] = useState<TabDropTarget | null>(null);
  const draggedTabRef = useRef<DraggedTab | null>(null);
  const dropTargetRef = useRef<TabDropTarget | null>(null);
  const embeddedBrowserFocused = useRef(false);
  const inlineRenameSubmitting = useRef(false);
  const inlineRenameCancelled = useRef(false);
  const historyMoreTimerRef = useRef<number | null>(null);
  const listHoverOpenTimerRef = useRef<number | null>(null);
  const listHoverCloseTimerRef = useRef<number | null>(null);
  const listOpenedByHoverRef = useRef(false);

  const clearListHoverTimers = useCallback(() => {
    if (listHoverOpenTimerRef.current !== null) window.clearTimeout(listHoverOpenTimerRef.current);
    if (listHoverCloseTimerRef.current !== null)
      window.clearTimeout(listHoverCloseTimerRef.current);
    listHoverOpenTimerRef.current = null;
    listHoverCloseTimerRef.current = null;
  }, []);

  const enterTabListMenu = (pointerType: string) => {
    if (pointerType !== "mouse") return;
    if (listHoverCloseTimerRef.current !== null)
      window.clearTimeout(listHoverCloseTimerRef.current);
    listHoverCloseTimerRef.current = null;
    if (tabListMenuOpen || listHoverOpenTimerRef.current !== null) return;
    listHoverOpenTimerRef.current = window.setTimeout(() => {
      listHoverOpenTimerRef.current = null;
      listOpenedByHoverRef.current = true;
      setTabListMenuOpen(true);
    }, MENU_HOVER_DELAY_MS);
  };

  const leaveTabListMenu = (pointerType: string) => {
    if (pointerType !== "mouse") return;
    if (listHoverOpenTimerRef.current !== null) window.clearTimeout(listHoverOpenTimerRef.current);
    listHoverOpenTimerRef.current = null;
    if (!tabListMenuOpen || !listOpenedByHoverRef.current) return;
    listHoverCloseTimerRef.current = window.setTimeout(() => {
      listHoverCloseTimerRef.current = null;
      if (listOpenedByHoverRef.current) setTabListMenuOpen(false);
    }, MENU_LEAVE_DELAY_MS);
  };

  useEffect(() => clearListHoverTimers, [clearListHoverTimers]);

  const renameTab = useCallback(
    async (entry: TabEntry, title: string) => {
      const normalizedTitle = normalizeTabTitle(title);
      if (normalizedTitle === null) {
        throw new Error(t("Enter a title between 1 and 300 characters."));
      }
      await threadActions.rename(entry.threadId, normalizedTitle);
      await syncActivity([
        {
          threadId: entry.threadId,
          projectId: entry.projectId,
          title: normalizedTitle,
        },
      ]);
    },
    [syncActivity, threadActions, t],
  );

  const beginInlineRename = useCallback((entry: TabEntry, title: string) => {
    inlineRenameCancelled.current = false;
    setInlineRename({ entry, title, value: title });
  }, []);

  const cancelInlineRename = useCallback(() => {
    if (inlineRenameSubmitting.current) return;
    inlineRenameCancelled.current = true;
    setInlineRename(null);
  }, []);

  const commitInlineRename = useCallback(async () => {
    const target = inlineRename;
    if (target === null || inlineRenameSubmitting.current || inlineRenameCancelled.current) {
      return;
    }

    inlineRenameSubmitting.current = true;
    setInlineRename(null);
    try {
      const normalizedTitle = normalizeTabTitle(target.value);
      if (normalizedTitle === null) {
        toast.error(t("Enter a chat title between 1 and 300 characters."));
        return;
      }
      if (normalizedTitle !== target.title) {
        await renameTab(target.entry, normalizedTitle);
      }
    } catch (cause) {
      toast.error(t("Could not rename the chat: {error}", { error: errorMessage(cause) }));
    } finally {
      inlineRenameSubmitting.current = false;
    }
  }, [inlineRename, renameTab, t]);

  const copyThreadLink = useCallback(
    async (entry: TabEntry) => {
      const copied = await copyTextToClipboard(threadLinkUrl(entry, context.threadId));
      if (copied) {
        toast.success(t("Chat link copied"));
      } else {
        toast.error(t("Could not copy the chat link"));
      }
    },
    [context.threadId, t],
  );

  const markTabUnread = useCallback(
    async (entry: TabEntry) => {
      try {
        await threadActions.setRead(entry.threadId, false);
      } catch (cause) {
        toast.error(
          t("Could not mark the chat as unread: {error}", { error: errorMessage(cause) }),
        );
      }
    },
    [threadActions, t],
  );

  const archiveTab = useCallback(
    (entry: TabEntry) => {
      try {
        threadActions.archive(entry.threadId);
        void close(entry.threadId, false);
      } catch (cause) {
        toast.error(t("Could not archive the chat: {error}", { error: errorMessage(cause) }));
      }
    },
    [close, threadActions, t],
  );

  const clearTabDrag = useCallback(() => {
    draggedTabRef.current = null;
    dropTargetRef.current = null;
    setDraggedTab(null);
    setDropTarget(null);
  }, []);

  const scrollStripDuringDrag = useCallback((clientX: number) => {
    const strip = stripRef.current;
    if (strip === null) return;
    const rect = strip.getBoundingClientRect();
    const edgeSize = 48;
    const maxStep = 20;
    let delta = 0;
    if (clientX < rect.left + edgeSize) {
      delta = -Math.min(1, (rect.left + edgeSize - clientX) / edgeSize) * maxStep;
    } else if (clientX > rect.right - edgeSize) {
      delta = Math.min(1, (clientX - (rect.right - edgeSize)) / edgeSize) * maxStep;
    }
    if (delta !== 0) strip.scrollLeft += delta;
  }, []);

  const handleTabDragStart = useCallback((event: DragEvent<HTMLDivElement>, entry: TabEntry) => {
    const target = event.target;
    if (!entry.pinned || (target instanceof Element && target.closest(".bb-chat-tab-action"))) {
      event.preventDefault();
      return;
    }
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", entry.threadId);
    const next: DraggedTab = { threadId: entry.threadId };
    draggedTabRef.current = next;
    setDraggedTab(next);
    dropTargetRef.current = null;
    setDropTarget(null);
  }, []);

  const dropTargetForTab = useCallback(
    (entry: TabEntry, clientX: number, element: HTMLDivElement): TabDropTarget => {
      const rect = element.getBoundingClientRect();
      if (clientX < rect.left + rect.width / 2 || state === null) {
        return { targetThreadId: entry.threadId, position: "before" };
      }
      const pinned = state.entries.filter((tab) => tab.pinned);
      const index = pinned.findIndex((tab) => tab.threadId === entry.threadId);
      const next = pinned[index + 1];
      return next === undefined
        ? { targetThreadId: entry.threadId, position: "after" }
        : { targetThreadId: next.threadId, position: "before" };
    },
    [state],
  );

  const handleDropSlotDragOver = useCallback(
    (event: DragEvent<HTMLDivElement>, targetThreadId: string, position: TabMovePosition) => {
      const source = draggedTabRef.current;
      if (
        source === null ||
        state === null ||
        isNoopPinnedMove(state.entries, source.threadId, targetThreadId, position)
      ) {
        dropTargetRef.current = null;
        setDropTarget(null);
        return;
      }
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      const nextTarget: TabDropTarget = { position, targetThreadId };
      dropTargetRef.current = nextTarget;
      setDropTarget((previous) =>
        previous?.targetThreadId === nextTarget.targetThreadId &&
        previous.position === nextTarget.position
          ? previous
          : nextTarget,
      );
      scrollStripDuringDrag(event.clientX);
    },
    [scrollStripDuringDrag, state],
  );

  const commitTabDrop = useCallback(
    (event: DragEvent<HTMLDivElement>, target: TabDropTarget | null) => {
      const source = draggedTabRef.current;
      if (
        source === null ||
        target === null ||
        state === null ||
        isNoopPinnedMove(state.entries, source.threadId, target.targetThreadId, target.position)
      ) {
        clearTabDrag();
        return;
      }
      event.preventDefault();
      clearTabDrag();
      void move(source.threadId, target.targetThreadId, target.position);
    },
    [clearTabDrag, move, state],
  );

  const handleStripWheel = useCallback((event: WheelEvent) => {
    if (event.ctrlKey || event.metaKey) return;
    const strip = stripRef.current;
    if (strip === null || !wheelTargetsTabs(event, [strip, topScrollbarRef.current])) {
      return;
    }

    if (!consumeHorizontalWheel(strip, event)) return;
    if (event.cancelable) event.preventDefault();
    event.stopPropagation();
  }, []);

  useEffect(() => {
    window.addEventListener("wheel", handleStripWheel, {
      capture: true,
      passive: false,
    });
    return () => window.removeEventListener("wheel", handleStripWheel, true);
  }, [handleStripWheel]);

  const sidebarWorkIndex = useMemo(() => buildThreadWorkIndex(sidebar.threads), [sidebar.threads]);
  const workIndex = useMemo(
    () =>
      buildThreadWorkIndex(sidebar.threads, activeWorkflowThreadIds, activeSidechatSourceThreadIds),
    [activeWorkflowThreadIds, activeSidechatSourceThreadIds, sidebar.threads],
  );

  const childrenByParent = useMemo(() => indexThreadChildren(sidebar.threads), [sidebar.threads]);

  const sidebarCurrent = useMemo(
    () =>
      context.threadId === null
        ? null
        : (sidebar.threads.find((thread) => thread.id === context.threadId) ?? null),
    [context.threadId, sidebar.threads],
  );
  const [resolvedCurrent, setResolvedCurrent] = useState<{
    threadId: string;
    candidate: TabCandidate | null;
    createdAt: number | null;
  } | null>(null);
  const hasSidebarCurrent = sidebarCurrent !== null;
  useEffect(() => {
    if (context.threadId === null || sidebar.status !== "ready" || hasSidebarCurrent) return;
    const threadId = context.threadId;
    let cancelled = false;
    let retryTimer: number | null = null;
    const resolve = () => {
      void resolveRpcRef.current.call("tabs_resolve_current", { threadId }).then(
        ({ candidate, createdAt }) => {
          if (!cancelled) setResolvedCurrent({ threadId, candidate, createdAt: createdAt ?? null });
        },
        () => {
          // Transient SDK failures must neither create a fake chat nor leave
          // the viewed thread without a tab for the rest of this route visit.
          if (!cancelled) retryTimer = window.setTimeout(resolve, 5_000);
        },
      );
    };
    resolve();
    return () => {
      cancelled = true;
      if (retryTimer !== null) window.clearTimeout(retryTimer);
    };
  }, [context.threadId, sidebar.status, hasSidebarCurrent]);
  const currentCandidate = useMemo(() => {
    if (sidebar.status !== "ready" || context.threadId === null) return null;
    if (sidebarCurrent !== null) return candidateForThread(sidebarCurrent);
    return resolvedCurrent?.threadId === context.threadId ? resolvedCurrent.candidate : null;
  }, [context.threadId, sidebar.status, sidebarCurrent, resolvedCurrent]);
  const currentHistoryId = currentCandidate?.threadId ?? null;
  // History follows navigation, not title/activity changes within the same chat.
  const currentHistoryCandidateRef = useRef(currentCandidate);
  currentHistoryCandidateRef.current = currentCandidate;
  useEffect(() => {
    const candidate = currentHistoryCandidateRef.current;
    if (!showTabsOnCurrentLayout || candidate === null) return;
    void recordHistory(candidate);
  }, [currentHistoryId, recordHistory, showTabsOnCurrentLayout]);

  const workingHistory = useMemo(() => {
    const roots = new Map<string, { candidate: TabCandidate; updatedAt: number }>();
    if (sidebar.status !== "ready") return roots;
    for (const thread of sidebar.threads) {
      if (!workIndex.directlyWorkingThreadIds.has(thread.id)) continue;
      const candidate = candidateForThread(rootThreadFor(thread, workIndex));
      const previous = roots.get(candidate.threadId);
      if (previous === undefined || previous.updatedAt < thread.updatedAt) {
        roots.set(candidate.threadId, { candidate, updatedAt: thread.updatedAt });
      }
    }
    return roots;
  }, [sidebar.status, sidebar.threads, workIndex]);
  const lastRecordedActivityKeys = useRef(new Map<string, string>());
  const lastActivityVisitAt = useRef(new Map<string, number>());
  const hasCurrentThread = context.threadId !== null;
  useEffect(() => {
    if (!showTabsOnCurrentLayout || !hasCurrentThread) return;
    const previous = lastRecordedActivityKeys.current;
    const lastVisitAt = lastActivityVisitAt.current;
    for (const id of previous.keys()) {
      if (!workingHistory.has(id)) {
        previous.delete(id);
        lastVisitAt.delete(id);
      }
    }
    const now = Date.now();
    const updates = [...workingHistory.values()]
      .filter(({ candidate, updatedAt }) => {
        const key = `${candidateKey(candidate)}\u0000${updatedAt}`;
        const previousKey = previous.get(candidate.threadId);
        if (previousKey === key) return false;
        // Runtime timestamps can change many times a second. A running chat
        // needs recent placement, not one history write per sidebar update.
        if (previousKey !== undefined && now - (lastVisitAt.get(candidate.threadId) ?? 0) < 5_000)
          return false;
        previous.set(candidate.threadId, key);
        lastVisitAt.set(candidate.threadId, now);
        return true;
      })
      .sort((a, b) => a.updatedAt - b.updatedAt);
    void (async () => {
      for (const { candidate } of updates) await recordHistory(candidate);
    })();
  }, [hasCurrentThread, recordHistory, showTabsOnCurrentLayout, workingHistory]);

  useLayoutEffect(() => {
    workspaceSelectionStore().observeRoute(context.threadId);
  }, [context.threadId]);
  useLayoutEffect(() => {
    const store = workspaceSelectionStore();
    if (
      workspaceId !== null &&
      context.threadId !== null &&
      !store.isParkedRoute(context.threadId) &&
      state?.entries.some((entry) => entry.threadId === context.threadId)
    )
      store.rememberActive(workspaceId, context.threadId);
  }, [workspaceId, workspaceGeneration, context.threadId, state]);

  const lastRouteThreadId = useRef(context.threadId);
  const pendingOpenedThreadId = useRef<string | null>(null);
  const initialThreadId = useRef(context.threadId);
  const initialRouteHandled = useRef(false);
  const previousWorkspace = useRef({ workspaceId, generation: workspaceGeneration });
  useLayoutEffect(() => {
    if (
      previousWorkspace.current.workspaceId !== null &&
      previousWorkspace.current.generation !== workspaceGeneration
    ) {
      // Park the previous route until restoration opens this set's own target.
      initialRouteHandled.current = true;
      pendingOpenedThreadId.current = null;
      clearTabDrag();
      setInlineRename(null);
      setRenameDialogTarget(null);
      setTabListMenuOpen(false);
    }
    previousWorkspace.current = { workspaceId, generation: workspaceGeneration };
  }, [workspaceId, workspaceGeneration, clearTabDrag]);
  useEffect(() => {
    if (context.threadId !== lastRouteThreadId.current) {
      lastRouteThreadId.current = context.threadId;
      pendingOpenedThreadId.current = context.threadId;
    }
    if (!showTabsOnCurrentLayout || state === null || currentCandidate === null) return;

    const explicitNavigation = pendingOpenedThreadId.current === currentCandidate.threadId;
    const firstRoute =
      !initialRouteHandled.current && initialThreadId.current === currentCandidate.threadId;
    if (!explicitNavigation && !firstRoute) return;
    pendingOpenedThreadId.current = null;
    initialRouteHandled.current = true;

    if (stateContainsCandidate(state, currentCandidate)) return;
    if (explicitNavigation) {
      void syncActivity([currentCandidate], true);
      return;
    }

    // A workspace switch parks the route; reload must not turn it into a new membership.
    if (
      workspaceSelectionStore().isParkedRoute(currentCandidate.threadId) &&
      !state.entries.some((entry) => entry.threadId === currentCandidate.threadId)
    )
      return;

    // The overlay may mount directly on the viewed chat after provisioning or
    // reload. Client/server clocks and chat age cannot identify an explicit close:
    // only the persisted server closed-ID guard can, so keep reopen=false here.
    void syncActivity([currentCandidate]);
  }, [context.threadId, currentCandidate, showTabsOnCurrentLayout, state, syncActivity]);

  const tabs = useMemo(
    () => (state === null ? [] : buildPresentedTabs(state, sidebar.projects, workIndex, locale)),
    [sidebar.projects, state, workIndex, locale],
  );
  const renamableProjectNames = useMemo(
    () =>
      new Map(
        sidebar.projects
          .filter((project) => !project.isPersonal)
          .map((project) => [project.id, project.name]),
      ),
    [sidebar.projects],
  );
  const projectActions = (projectId: string): TabProjectActions => ({
    projectId,
    name: renamableProjectNames.get(projectId),
    onRename: (id, name) =>
      setProjectDialog({
        title: t("Rename project"),
        description: t("The new name will be shown everywhere in BB, including the sidebar."),
        label: t("New project name"),
        value: name,
        maxLength: MAX_PROJECT_NAME_LENGTH,
        invalid: t("Enter a name between 1 and 200 characters."),
        failed: t("Could not rename the project."),
        normalize: normalizeProjectName,
        submit: async (next) => {
          await resolveRpcRef.current.call("tabs_project_rename", { projectId: id, name: next });
        },
      }),
    onEditAlias: (id) =>
      setProjectDialog({
        title: t("Project alias"),
        description: t(
          "Aliases and colors apply to every workspace. Chat titles and project names in BB stay unchanged.",
        ),
        label: t("Project alias"),
        value: appearance.projects[id]?.alias ?? "",
        maxLength: 32,
        invalid: t("Enter at most 32 characters, without control characters."),
        failed: t("Could not save settings."),
        normalize: normalizeProjectAlias,
        submit: (alias) => saveAppearance({ kind: "project", projectId: id, alias }),
      }),
    onSetColor: (id, color) => void setColor({ kind: "project", projectId: id, color }),
  });
  const workspaceProjectIds = useMemo(
    () => new Set(state?.entries.map((entry) => entry.projectId) ?? []),
    [state?.entries],
  );
  const newChatProjects = useMemo(
    () => recentProjects(sidebar.projects, sidebar.threads, undefined, workspaceProjectIds),
    [sidebar.projects, sidebar.threads, workspaceProjectIds],
  );
  const includeWorkspacePins =
    settings.values?.enableWorkspaces !== false &&
    showTabListButton &&
    showTabListHistory &&
    showTabsOnCurrentLayout &&
    context.threadId !== null &&
    workspaceSelectionStore().getSnapshot().workspaces.length > 1;
  const [workspacePins, setWorkspacePins] = useState<TabEntry[]>([]);
  const [pinsRevision, setPinsRevision] = useState(0);
  const pinsRevisionRef = useRef(0);
  const pinsConnection = useRealtimeConnectionState();
  useEffect(() => {
    if (!includeWorkspacePins || pinsConnection !== "connected") return;
    let cancelled = false;
    const load = async (retry = true): Promise<void> => {
      try {
        const result = await resolveRpcRef.current.call("tabs_pinned_list", null);
        if (cancelled) return;
        if (result.stateRevision < pinsRevisionRef.current) {
          if (retry) await load(false);
          return;
        }
        pinsRevisionRef.current = result.stateRevision;
        setWorkspacePins(result.entries);
      } catch (cause) {
        if (!cancelled) toast.error(workspaceErrorMessage(locale, cause));
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [includeWorkspacePins, pinsConnection, pinsRevision, locale]);
  useRealtime(WORKSPACE_MEMBERSHIPS_CHANGED_CHANNEL, (payload) => {
    const parsed = stateRevisionSchema.safeParse(payload);
    if (
      !parsed.success ||
      !Number.isSafeInteger(parsed.data) ||
      parsed.data <= pinsRevisionRef.current
    )
      return;
    pinsRevisionRef.current = parsed.data;
    if (includeWorkspacePins) setPinsRevision(parsed.data);
  });
  const pinnedMenuTabs = useMemo(() => tabs.filter((tab) => tab.entry.pinned), [tabs]);
  const historyMenuTabs = useMemo(() => {
    const pinnedIds = new Set(pinnedMenuTabs.map((tab) => tab.entry.threadId));
    const presented = buildPresentedHistoryTabs(
      history,
      sidebar.projects,
      workIndex,
      locale,
    ).filter((tab) => !showTabListPinned || !pinnedIds.has(tab.entry.threadId));
    const knownIds = new Set(presented.map((tab) => tab.entry.threadId));
    const preview = tabs.find((tab) => !tab.entry.pinned);
    if (
      preview !== undefined &&
      !pinnedIds.has(preview.entry.threadId) &&
      !knownIds.has(preview.entry.threadId)
    ) {
      presented.unshift(preview);
      knownIds.add(preview.entry.threadId);
    }
    if (includeWorkspacePins) {
      const otherPins = buildPresentedTabs(
        { version: 1, entries: workspacePins.map((entry) => ({ ...entry, pinned: false })) },
        sidebar.projects,
        workIndex,
        locale,
      );
      for (const tab of otherPins) {
        if (pinnedIds.has(tab.entry.threadId) || knownIds.has(tab.entry.threadId)) continue;
        knownIds.add(tab.entry.threadId);
        presented.push(tab);
      }
    }
    return presented;
  }, [
    history,
    pinnedMenuTabs,
    showTabListPinned,
    sidebar.projects,
    tabs,
    workIndex,
    locale,
    includeWorkspacePins,
    workspacePins,
  ]);
  const menuPinnedTabs = useMemo(
    () => (showTabListPinned ? pinnedMenuTabs : []),
    [showTabListPinned, pinnedMenuTabs],
  );
  const menuHistoryTabs = useMemo(
    () => (showTabListHistory ? historyMenuTabs : []),
    [showTabListHistory, historyMenuTabs],
  );
  const searchableTabs = useMemo(() => {
    const seen = new Set<string>();
    return [...menuPinnedTabs, ...menuHistoryTabs].filter((tab) => {
      if (
        (tab.unavailableReason === "archived" && !searchArchivedChats) ||
        seen.has(tab.entry.threadId)
      )
        return false;
      seen.add(tab.entry.threadId);
      return true;
    });
  }, [menuPinnedTabs, menuHistoryTabs, searchArchivedChats]);
  const searchActive = tabSearch.trim().length > 0;
  useEffect(() => {
    if (!tabListMenuOpen || !searchActive) return;
    let cancelled = false;
    const query = tabSearch.trim().slice(0, 300);
    setRemoteSearch({ query, candidates: EMPTY_SEARCH_CANDIDATES, pending: true });
    const timer = window.setTimeout(() => {
      void resolveRpcRef.current
        .call("tabs_search", { query, includeArchived: searchArchivedChats })
        .then(({ candidates }) => {
          if (!cancelled)
            setRemoteSearch({
              query,
              candidates: candidates.length ? candidates : EMPTY_SEARCH_CANDIDATES,
              pending: false,
            });
        })
        .catch(() => {
          // Keep immediate local results if an older server or a request is unavailable.
          if (!cancelled)
            setRemoteSearch({ query, candidates: EMPTY_SEARCH_CANDIDATES, pending: false });
        });
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [tabListMenuOpen, searchActive, tabSearch, searchArchivedChats]);
  const searchPending =
    searchActive && remoteSearch.query === tabSearch.trim().slice(0, 300) && remoteSearch.pending;
  const currentRemoteCandidates =
    remoteSearch.query === tabSearch.trim().slice(0, 300)
      ? remoteSearch.candidates
      : EMPTY_SEARCH_CANDIDATES;
  const searchCandidates = useMemo(() => {
    if (!tabListMenuOpen) return [];
    const excluded = new Set(
      history.entries
        .filter(
          (entry) =>
            entry.unavailableReason === "deleted" ||
            (entry.unavailableReason === "archived" && !searchArchivedChats),
        )
        .map((entry) => entry.threadId),
    );
    for (const thread of sidebar.threads)
      if (thread.isArchived && !searchArchivedChats) excluded.add(thread.id);
    const sidebarCandidates = sidebar.threads
      .filter((thread) => !thread.isArchived || searchArchivedChats)
      .map((thread) => ({
        threadId: thread.id,
        projectId: thread.projectId,
        title:
          thread.title?.trim() || thread.titleFallback?.trim() || translate(locale, "Untitled"),
        archived: thread.isArchived,
        ...(thread.parentThreadId ? { parentThreadId: thread.parentThreadId } : {}),
      }));
    const remoteCandidates = currentRemoteCandidates.filter(
      (candidate) => !candidate.archived || searchArchivedChats,
    );
    const remoteProjectNames = new Map(
      remoteCandidates
        .filter((candidate) => candidate.projectName !== undefined)
        .map((candidate) => [candidate.projectId, candidate.projectName!]),
    );
    const knownProjectIds = new Set(sidebar.projects.map((project) => project.id));
    const mergedCandidates = [...sidebarCandidates, ...remoteCandidates];
    const archivedIds = new Set(
      mergedCandidates
        .filter((candidate) => candidate.archived)
        .map((candidate) => candidate.threadId),
    );
    const additional = buildSearchableTabs(
      {
        version: 1,
        entries: mergedCandidates.map((candidate) => ({
          ...candidate,
          pinned: false,
          openedAt: 0,
        })),
      },
      sidebar.projects,
      workIndex,
      locale,
    ).map((tab) => ({
      ...tab,
      unavailableReason: archivedIds.has(tab.entry.threadId)
        ? ("archived" as const)
        : tab.unavailableReason,
    }));
    const seen = new Set<string>();
    const candidates = [...searchableTabs, ...additional].filter((tab) => {
      if (excluded.has(tab.entry.threadId) || seen.has(tab.entry.threadId)) return false;
      seen.add(tab.entry.threadId);
      return true;
    });
    const subthreadIds = new Set(
      mergedCandidates
        .filter((candidate) => candidate.parentThreadId !== undefined)
        .map((candidate) => candidate.threadId),
    );
    return candidates.map((tab) => ({
      ...tab,
      // The server knows projects outside the currently loaded sidebar too.
      isSubthread: tab.isSubthread || subthreadIds.has(tab.entry.threadId),
      projectName: knownProjectIds.has(tab.entry.projectId)
        ? tab.projectName
        : (remoteProjectNames.get(tab.entry.projectId) ?? tab.projectName),
    }));
  }, [
    searchableTabs,
    tabListMenuOpen,
    currentRemoteCandidates,
    sidebar.threads,
    sidebar.projects,
    workIndex,
    locale,
    history.entries,
    searchArchivedChats,
  ]);
  const searchIndex = useMemo(() => createFuzzyChatSearch(searchCandidates), [searchCandidates]);
  const searchResults = useMemo(() => {
    if (!tabListMenuOpen || !searchActive) return [];
    const matches = searchIndex(tabSearch);
    const presented = new Map(
      buildPresentedTabs(
        { version: 1, entries: matches.map((tab) => tab.entry) },
        sidebar.projects,
        workIndex,
        locale,
      ).map((tab) => [tab.entry.threadId, tab]),
    );
    return matches.map((tab) => ({ ...presented.get(tab.entry.threadId)!, ...tab }));
  }, [tabListMenuOpen, searchActive, searchIndex, tabSearch, sidebar.projects, workIndex, locale]);
  const menuTree = useMemo(() => {
    if (!tabListMenuOpen || !showChatListAsTree) return { pinned: [], history: [] };
    const menuTabs: PresentedTab[] = [...menuPinnedTabs, ...menuHistoryTabs].map((tab) => ({
      ...tab,
      entry: {
        ...tab.entry,
        parentThreadId: workIndex.threadsById.has(tab.entry.threadId)
          ? (workIndex.threadsById.get(tab.entry.threadId)!.parentThreadId ?? undefined)
          : tab.entry.parentThreadId,
      },
    }));
    const knownTabs = buildPresentedTabs(
      {
        version: 1,
        entries: sidebar.threads
          .filter((thread) => !thread.isArchived)
          .map((thread) => ({
            threadId: thread.id,
            projectId: thread.projectId,
            title: thread.title?.trim() || thread.titleFallback?.trim() || t("Untitled"),
            ...(thread.parentThreadId ? { parentThreadId: thread.parentThreadId } : {}),
            pinned: false,
            openedAt: 0,
          })),
      },
      sidebar.projects,
      workIndex,
      locale,
    );
    const roots = chatMenuTree(menuTabs, knownTabs);
    const pinnedIds = new Set(menuPinnedTabs.map((tab) => tab.entry.threadId));
    const containsPin = (node: ChatMenuNode<PresentedTab>): boolean => {
      const pending = [node];
      while (pending.length > 0) {
        const current = pending.pop()!;
        if (pinnedIds.has(current.tab.entry.threadId)) return true;
        for (const child of current.children) pending.push(child);
      }
      return false;
    };
    const pinned: ChatMenuNode<PresentedTab>[] = [];
    const history: ChatMenuNode<PresentedTab>[] = [];
    for (const node of roots) (containsPin(node) ? pinned : history).push(node);
    return { pinned, history };
  }, [
    tabListMenuOpen,
    showChatListAsTree,
    menuPinnedTabs,
    menuHistoryTabs,
    sidebar.threads,
    sidebar.projects,
    workIndex,
    locale,
    t,
  ]);
  const displayedPinnedTabs = showChatListAsTree
    ? menuTree.pinned.map(({ tab }) => tab)
    : menuPinnedTabs;
  const displayedHistoryTabs = showChatListAsTree
    ? menuTree.history.map(({ tab }) => tab)
    : menuHistoryTabs;
  const visibleHistoryMenuTabs = displayedHistoryTabs.slice(0, historyVisibleCount);
  const hasMoreHistory = visibleHistoryMenuTabs.length < displayedHistoryTabs.length;
  const navigableMenuTabs = (
    searchActive ? searchResults : [...displayedPinnedTabs, ...visibleHistoryMenuTabs]
  ).filter((tab) => tab.unavailableReason === null);
  const menuNavigationIndex = new Map(
    navigableMenuTabs.map((tab, index) => [tab.entry.threadId, index]),
  );
  const tabListMenuHasNavigation =
    showTabListButton && menuPinnedTabs.length + menuHistoryTabs.length > 1;

  useEffect(() => {
    setHistoryVisibleCount((current) =>
      Math.min(Math.max(HISTORY_MENU_PAGE_SIZE, current), displayedHistoryTabs.length),
    );
  }, [displayedHistoryTabs.length]);

  const loadMoreHistory = useCallback(() => {
    setHistoryVisibleCount((current) =>
      Math.min(current + HISTORY_MENU_PAGE_SIZE, displayedHistoryTabs.length),
    );
  }, [displayedHistoryTabs.length]);

  const clearHistoryMoreTimer = useCallback(() => {
    if (historyMoreTimerRef.current !== null) {
      window.clearTimeout(historyMoreTimerRef.current);
      historyMoreTimerRef.current = null;
    }
    setHistoryMorePending(false);
  }, []);

  const scheduleHistoryMore = useCallback(() => {
    clearHistoryMoreTimer();
    setHistoryMorePending(true);
    historyMoreTimerRef.current = window.setTimeout(() => {
      historyMoreTimerRef.current = null;
      setHistoryMorePending(false);
      loadMoreHistory();
    }, HISTORY_MORE_HOVER_DELAY_MS);
  }, [clearHistoryMoreTimer, loadMoreHistory]);

  useEffect(() => clearHistoryMoreTimer, [clearHistoryMoreTimer]);
  useEffect(() => {
    if (!tabListMenuOpen) {
      setTabSearch("");
      setSelectedSearchIndex(-1);
      return;
    }
    const timer = window.setTimeout(() => searchInputRef.current?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, [tabListMenuOpen]);
  useEffect(() => {
    const strip = stripRef.current;
    const topScrollbar = topScrollbarRef.current;
    const spacer = topScrollbarSpacerRef.current;
    if (strip === null || topScrollbar === null || spacer === null) return;

    let frame: number | null = null;
    const syncMetrics = () => {
      if (frame !== null) return;
      frame = window.requestAnimationFrame(() => {
        frame = null;
        const scrollWidth = strip.scrollWidth;
        const clientWidth = strip.clientWidth;
        const scrollbarLeft = topScrollbar.scrollLeft;
        const scrollbarWidth = topScrollbar.clientWidth;
        let revealActiveTab = false;
        const activeTab = tabElementsRef.current.get(context.threadId ?? "");
        const previous = lastRevealedTabRef.current;
        lastRevealedTabRef.current = { element: activeTab, width: clientWidth };
        if (
          activeTab !== undefined &&
          clientWidth > 0 &&
          (previous?.element !== activeTab || previous.width !== clientWidth)
        ) {
          const viewport = strip.getBoundingClientRect();
          const active = activeTab.getBoundingClientRect();
          revealActiveTab = active.left < viewport.left || active.right > viewport.right;
        }
        const nextHasHorizontalOverflow = scrollWidth > clientWidth;
        const width = `${Math.max(scrollWidth, clientWidth) + Math.max(0, scrollbarWidth - clientWidth)}px`;
        setHasHorizontalOverflow((previous) =>
          previous === nextHasHorizontalOverflow ? previous : nextHasHorizontalOverflow,
        );
        if (spacer.style.width !== width) spacer.style.width = width;
        // Compact snapping needs the active tab's start, not a neighbouring snap point.
        if (revealActiveTab && typeof activeTab?.scrollIntoView === "function")
          activeTab.scrollIntoView({
            block: "nearest",
            inline: isCompactTabLayout ? "start" : "nearest",
          });
        if (scrollbarLeft !== strip.scrollLeft) topScrollbar.scrollLeft = strip.scrollLeft;
      });
    };
    const syncFromStrip = () => {
      if (topScrollbar.scrollLeft !== strip.scrollLeft) {
        topScrollbar.scrollLeft = strip.scrollLeft;
      }
    };
    const syncFromTopScrollbar = () => {
      if (strip.scrollLeft !== topScrollbar.scrollLeft) {
        strip.scrollLeft = topScrollbar.scrollLeft;
      }
    };

    strip.addEventListener("scroll", syncFromStrip, { passive: true });
    topScrollbar.addEventListener("scroll", syncFromTopScrollbar, {
      passive: true,
    });
    syncMetrics();

    const resizeObserver =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(syncMetrics);
    resizeObserver?.observe(strip);
    resizeObserver?.observe(topScrollbar);
    window.addEventListener("resize", syncMetrics);

    return () => {
      strip.removeEventListener("scroll", syncFromStrip);
      topScrollbar.removeEventListener("scroll", syncFromTopScrollbar);
      window.removeEventListener("resize", syncMetrics);
      resizeObserver?.disconnect();
      if (frame !== null) window.cancelAnimationFrame(frame);
    };
  }, [context.threadId, error, isCompactTabLayout, tabs]);

  const shouldDock =
    showTabsOnCurrentLayout &&
    context.threadId !== null &&
    (tabs.length > 0 || workspaceId !== null || error !== null);
  const overlayBoundsRef = useOverlayBounds(shouldDock);
  useEffect(() => {
    if (!shouldDock || !tabListMenuHasNavigation) {
      clearListHoverTimers();
      setTabListMenuOpen(false);
      clearHistoryMoreTimer();
      return;
    }
    if (!tabListMenuOpen || !showTabListHistory) clearHistoryMoreTimer();
  }, [
    clearHistoryMoreTimer,
    clearListHoverTimers,
    shouldDock,
    showTabListHistory,
    tabListMenuHasNavigation,
    tabListMenuOpen,
  ]);

  const workflowThreadIds = useMemo(
    () => workflowProbeThreadIds(state, sidebar.threads, sidebarWorkIndex),
    [sidebar.threads, sidebarWorkIndex, state],
  );

  useWorkflowRevalidation({
    activeWorkflowThreadIds,
    enabled: shouldDock,
    refresh,
    state,
    workflowThreadIds,
  });

  const rowCount = 1;

  const openThread = useCallback(
    (candidate: TabCandidate) => {
      const parentThreadId = sidebar.threads.find(
        (thread) => thread.id === candidate.threadId,
      )?.parentThreadId;
      if (parentThreadId) candidate = { ...candidate, parentThreadId };
      void recordHistory(candidate);
      // Selecting the current chat from History is still an explicit open,
      // even if the host does not change the route for a same-thread action.
      if (candidate.threadId === context.threadId && !stateContainsCandidate(state, candidate)) {
        void syncActivity([candidate], true);
      }
      // toThread, not threadActions.open: hidden threads (side-chat forks) are absent from the sidebar store.
      navigate.toThread(candidate.threadId);
    },
    [context.threadId, recordHistory, state, syncActivity, navigate, sidebar.threads],
  );

  const closeTab = useCallback(
    async (entry: TabEntry) => {
      const before = state?.entries ?? [];
      const result = await close(entry.threadId);
      if (result === null || context.threadId !== entry.threadId) return;
      const fallback = fallbackTab(before, result.state.entries, entry);
      if (fallback !== null) {
        openThread({
          threadId: fallback.threadId,
          projectId: fallback.projectId,
          title: fallback.title,
        });
      } else {
        threadActions.openNewThread({ focusPrompt: true });
      }
    },
    [close, context.threadId, openThread, state?.entries, threadActions],
  );

  const cycleTabsByKeyboard = useCallback(
    (direction: TabCycleDirection): boolean => {
      if (inlineRename !== null || modalOpen || draggedTab !== null) {
        return false;
      }
      const target = cycleTab(
        tabs.map((tab) => tab.entry),
        context.threadId,
        direction,
      );
      if (target === null) return false;

      const targetElement = tabElementsRef.current.get(target.threadId);
      if (typeof targetElement?.scrollIntoView === "function") {
        targetElement.scrollIntoView({ block: "nearest", inline: "nearest" });
      }
      openThread({
        threadId: target.threadId,
        projectId: target.projectId,
        title: target.title,
      });
      return true;
    },
    [context.threadId, draggedTab, inlineRename, modalOpen, openThread, tabs],
  );

  const currentEntry =
    !shouldDock || state === null
      ? null
      : (state.entries.find((entry) => entry.threadId === context.threadId) ?? null);
  const currentEntryRef = useRef<TabEntry | null>(null);
  const closingCurrentTab = useRef(false);
  currentEntryRef.current = currentEntry;
  useLayoutEffect(() => {
    closingCurrentTab.current = false;
  }, [workspaceGeneration]);

  const closeCurrentTab = useCallback(async () => {
    if (currentEntry === null || closingCurrentTab.current) return;
    closingCurrentTab.current = true;
    try {
      await closeTab(currentEntry);
    } finally {
      if (isCurrentVisit()) closingCurrentTab.current = false;
    }
  }, [closeTab, currentEntry, isCurrentVisit]);
  const closeCurrentTabRef = useRef(closeCurrentTab);
  closeCurrentTabRef.current = closeCurrentTab;

  useEffect(() => {
    const syncEmbeddedBrowserFocus = (event: Event) => {
      embeddedBrowserFocused.current = isBrowserChromeKeyboardTarget(event.target);
    };
    const unsubscribe = subscribeToDesktopBrowserViewFocus(() => {
      embeddedBrowserFocused.current = true;
    });
    window.addEventListener("pointerdown", syncEmbeddedBrowserFocus, true);
    window.addEventListener("focusin", syncEmbeddedBrowserFocus, true);
    return () => {
      window.removeEventListener("pointerdown", syncEmbeddedBrowserFocus, true);
      window.removeEventListener("focusin", syncEmbeddedBrowserFocus, true);
      unsubscribe?.();
    };
  }, []);

  useEffect(() => {
    const unsubscribe = subscribeToDesktopCloseWindowRequest(() => {
      if (embeddedBrowserFocused.current) return false;
      if (isDialogKeyboardTarget(document.activeElement)) return true;
      if (currentEntryRef.current === null) return false;
      void closeCurrentTabRef.current();
      return true;
    });
    return unsubscribe ?? undefined;
  }, []);

  const reopeningTab = useRef(false);
  const reopenClosedTab = useCallback(async () => {
    const store = workspaceSelectionStore();
    const visit = store.getSnapshot();
    if (visit.workspaceId === null || reopeningTab.current) return;
    const routeRevision = store.getRouteRevision();
    const routeUrl = window.location.href;
    const current = () =>
      isCurrentVisit() &&
      store.getRouteRevision() === routeRevision &&
      window.location.href === routeUrl;
    reopeningTab.current = true;
    try {
      let closed = store.lastClosed(visit.workspaceId);
      while (closed !== null && current()) {
        const threadId = closed.entry.threadId;
        const result = await restoreTab(closed.entry, closed.index, closed.sequence);
        if (!current()) return;
        if (result === null) {
          toast.error(t("Could not update the chat."));
          return;
        }
        if (result.status === "restored") {
          if (result.state.entries.some((entry) => entry.threadId === threadId)) {
            store.rememberActive(visit.workspaceId, threadId);
            store.unparkRoute(threadId);
            navigate.toThread(threadId);
          }
          return;
        }
        closed = store.lastClosed(visit.workspaceId);
      }
    } catch (cause) {
      if (current())
        toast.error(t("Could not update the chat.") + " " + workspaceErrorMessage(locale, cause));
    } finally {
      reopeningTab.current = false;
    }
  }, [isCurrentVisit, locale, restoreTab, t, navigate]);

  useLayoutEffect(() => {
    const resetShiftGesture = () => {
      lastShiftReleaseRef.current = null;
      shiftPressRef.current = { down: false, clean: false };
    };
    const invalidShiftEvent = (event: KeyboardEvent) =>
      event.repeat ||
      event.isComposing ||
      event.keyCode === 229 ||
      event.ctrlKey ||
      event.altKey ||
      event.metaKey ||
      event.defaultPrevented;
    const onKeyDown = (event: KeyboardEvent) => {
      const press = shiftPressRef.current;
      if (event.key === "Shift" && !invalidShiftEvent(event)) {
        press.clean = !press.down;
        press.down = true;
        if (!press.clean) lastShiftReleaseRef.current = null;
      } else {
        press.clean = false;
        lastShiftReleaseRef.current = null;
      }
      if (event.defaultPrevented || isDialogKeyboardTarget(event.target)) return;

      if (isReopenClosedTabShortcut(event)) {
        const store = workspaceSelectionStore();
        const selected = store.getSnapshot().workspaceId;
        if (
          !showTabsOnCurrentLayout ||
          embeddedBrowserFocused.current ||
          isBrowserChromeKeyboardTarget(event.target) ||
          inlineRename !== null ||
          modalOpen ||
          draggedTab !== null ||
          selected === null ||
          store.lastClosed(selected) === null ||
          reopeningTab.current
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        void reopenClosedTab();
        return;
      }

      if (isCyclePluginTabsShortcut(event)) {
        const direction: TabCycleDirection = event.shiftKey ? "previous" : "next";
        if (!cycleTabsByKeyboard(direction)) return;
        event.preventDefault();
        event.stopPropagation();
        return;
      }

      if (!isCloseCurrentTabShortcut(event)) {
        return;
      }

      if (embeddedBrowserFocused.current || isBrowserChromeKeyboardTarget(event.target)) {
        return;
      }

      if (currentEntry === null || closingCurrentTab.current) {
        return;
      }

      event.preventDefault();
      event.stopPropagation();
      void closeCurrentTab();
    };

    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key !== "Shift" || invalidShiftEvent(event)) {
        resetShiftGesture();
        return;
      }
      const clean = shiftPressRef.current.down && shiftPressRef.current.clean;
      shiftPressRef.current = { down: false, clean: false };
      if (
        !clean ||
        !shouldDock ||
        !tabListMenuHasNavigation ||
        embeddedBrowserFocused.current ||
        inlineRename !== null ||
        modalOpen ||
        isBrowserChromeKeyboardTarget(event.target) ||
        isDialogKeyboardTarget(event.target)
      ) {
        lastShiftReleaseRef.current = null;
        return;
      }
      const now = Date.now();
      if (
        lastShiftReleaseRef.current !== null &&
        now - lastShiftReleaseRef.current <= DOUBLE_SHIFT_INTERVAL_MS
      ) {
        lastShiftReleaseRef.current = null;
        event.preventDefault();
        event.stopPropagation();
        clearListHoverTimers();
        listOpenedByHoverRef.current = false;
        setTabListMenuOpen(true);
        searchInputRef.current?.focus();
      } else {
        lastShiftReleaseRef.current = now;
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("pointerdown", resetShiftGesture, true);
    window.addEventListener("blur", resetShiftGesture);
    window.addEventListener("compositionstart", resetShiftGesture, true);
    window.addEventListener("compositionend", resetShiftGesture, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("pointerdown", resetShiftGesture, true);
      window.removeEventListener("blur", resetShiftGesture);
      window.removeEventListener("compositionstart", resetShiftGesture, true);
      window.removeEventListener("compositionend", resetShiftGesture, true);
    };
  }, [
    closeCurrentTab,
    currentEntry,
    cycleTabsByKeyboard,
    reopenClosedTab,
    showTabsOnCurrentLayout,
    draggedTab,
    shouldDock,
    tabListMenuHasNavigation,
    inlineRename,
    modalOpen,
    clearListHoverTimers,
  ]);

  const commandParentId =
    sidebarCurrent !== null
      ? sidebarCurrent.parentThreadId
      : (currentEntry?.parentThreadId ?? null);
  const pinnedCommandTabs = tabs.filter((tab) => tab.entry.pinned);
  const pinnedCommandIndex = pinnedCommandTabs.findIndex(
    (tab) => tab.entry.threadId === currentEntry?.threadId,
  );
  const commandMoveTarget = {
    "move-left": pinnedCommandTabs[pinnedCommandIndex - 1]?.entry,
    "move-right":
      pinnedCommandIndex < 0 ? undefined : pinnedCommandTabs[pinnedCommandIndex + 1]?.entry,
  };
  useTabCommandTarget({
    threadId: context.threadId,
    isAvailable(action) {
      if (
        !showTabsOnCurrentLayout ||
        !isCurrentVisit() ||
        embeddedBrowserFocused.current ||
        inlineRename !== null ||
        modalOpen ||
        draggedTab !== null
      )
        return false;
      if (action.kind === "restore") {
        const selected = workspaceSelectionStore().getSnapshot().workspaceId;
        return (
          selected !== null &&
          !reopeningTab.current &&
          workspaceSelectionStore().lastClosed(selected) !== null
        );
      }
      if (action.kind === "next-workspace")
        return (
          settings.values?.enableWorkspaces !== false &&
          workspaceSelectionStore().getSnapshot().workspaces.length > 1
        );
      if (!shouldDock) return false;
      if (action.kind === "list") return tabListMenuHasNavigation;
      if (action.kind === "select") return tabs[action.index] !== undefined;
      if (action.kind === "last") return tabs.length > 0;
      if (currentEntry === null) return false;
      if (action.kind === "parent") return commandParentId !== null;
      if (action.kind === "children")
        return (childrenByParent.get(currentEntry.threadId)?.length ?? 0) > 0;
      if (action.kind === "move-left" || action.kind === "move-right")
        return currentEntry.pinned && commandMoveTarget[action.kind] !== undefined;
      if (action.kind === "next" || action.kind === "previous" || action.kind === "close-others")
        return tabs.length > 1;
      return true;
    },
    async run(action) {
      switch (action.kind) {
        case "select":
        case "last": {
          const tab = action.kind === "select" ? tabs[action.index] : tabs.at(-1);
          if (tab)
            openThread({
              threadId: tab.entry.threadId,
              projectId: tab.entry.projectId,
              title: tab.title,
            });
          return;
        }
        case "next-workspace": {
          const store = workspaceSelectionStore();
          const selection = store.getSnapshot();
          const index = selection.workspaces.findIndex(
            (workspace) => workspace.id === selection.workspaceId,
          );
          const next = selection.workspaces[(index + 1) % selection.workspaces.length];
          if (next)
            await switchWorkspaceAndRestore({
              workspaceId: next.id,
              currentThreadId: context.threadId,
              rpc: resolveRpcRef.current,
              threadActions,
              navigate,
              locale,
            });
          return;
        }
        case "restore":
          await reopenClosedTab();
          return;
        case "list":
          clearListHoverTimers();
          listOpenedByHoverRef.current = false;
          setTabListMenuOpen(true);
          searchInputRef.current?.focus();
          return;
        case "parent":
          if (commandParentId !== null) navigate.toThread(commandParentId);
          return;
        case "children":
          if (context.threadId !== null) childMenusRef.current.get(context.threadId)?.open();
          return;
        case "next":
          cycleTabsByKeyboard("next");
          return;
        case "previous":
          cycleTabsByKeyboard("previous");
          return;
      }
      if (currentEntry === null) return;
      switch (action.kind) {
        case "toggle-pin":
          await setPinned(currentEntry.threadId, !currentEntry.pinned);
          return;
        case "toggle-favorite":
          await setFavorite(
            currentEntry.threadId,
            !state?.favorites?.some((entry) => entry.threadId === currentEntry.threadId),
          );
          return;
        case "copy-link":
          await copyThreadLink(currentEntry);
          return;
        case "rename":
          setRenameDialogTarget({
            entry: currentEntry,
            title:
              tabs.find((tab) => tab.entry.threadId === currentEntry.threadId)?.title ??
              currentEntry.title,
          });
          return;
        case "move-left":
        case "move-right": {
          const target = commandMoveTarget[action.kind];
          if (target)
            await move(
              currentEntry.threadId,
              target.threadId,
              action.kind === "move-left" ? "before" : "after",
            );
          return;
        }
        case "close-others":
          for (const { entry } of tabs) {
            if (!isCurrentVisit()) return;
            if (entry.threadId !== currentEntry.threadId && (await close(entry.threadId)) === null)
              return;
          }
          return;
      }
    },
  });

  const lastPinnedThreadId = useMemo(
    () =>
      tabs.reduce<string | null>(
        (last, tab) => (tab.entry.pinned ? tab.entry.threadId : last),
        null,
      ),
    [tabs],
  );

  const renderDropSlot = (targetThreadId: string, position: TabMovePosition) => {
    if (
      draggedTab !== null &&
      (state === null ||
        isNoopPinnedMove(state.entries, draggedTab.threadId, targetThreadId, position))
    ) {
      return null;
    }
    const active =
      dropTarget?.targetThreadId === targetThreadId && dropTarget.position === position;
    return (
      <div
        className="bb-chat-tab-drop-slot"
        data-active={active ? "true" : "false"}
        data-drop-position={position}
        data-drop-target={targetThreadId}
        aria-hidden="true"
        onDragOver={(event) => handleDropSlotDragOver(event, targetThreadId, position)}
        onDrop={(event) => commitTabDrop(event, { targetThreadId, position })}
      >
        <span className="bb-chat-tab-drop-slot-hit" aria-hidden="true" />
      </div>
    );
  };

  const preserveChatSearchFocus = (event: PointerEvent<HTMLElement>) => {
    if (document.activeElement === searchInputRef.current) event.preventDefault();
  };

  const renderTabListMenuItem = (
    tab: PresentedTab,
    children: readonly ChatMenuNode<PresentedTab>[] = [],
    branch?: InlineBranch,
  ): ReactNode => {
    // Flyout submenus do not fit beside a full-width phone menu; unfold them in place instead.
    const inline = isCompactTabLayout && children.length > 0 ? branch : undefined;
    const searchIndex = menuNavigationIndex.get(tab.entry.threadId) ?? -1;
    const unavailableReason = tab.unavailableReason;
    const unavailableLabel =
      unavailableReason === null ? null : unavailableHistoryLabel(unavailableReason, locale);
    const active = unavailableReason === null && tab.entry.threadId === context.threadId;
    const status = chatStatusFor(tab, locale);
    const choose = () => {
      setTabListMenuOpen(false);
      openThread({
        threadId: tab.entry.threadId,
        projectId: tab.entry.projectId,
        title: tab.title,
      });
    };
    const MenuItem =
      children.length > 0 && inline === undefined ? DropdownMenu.SubTrigger : DropdownMenu.Item;
    const item = (
      <MenuItem
        key={tab.entry.threadId}
        id={searchIndex < 0 ? undefined : `bb-chat-tabs-search-result-${searchIndex}`}
        data-selected={searchIndex >= 0 && searchIndex === selectedSearchIndex ? "true" : undefined}
        className="bb-chat-tabs-list-menu-item"
        disabled={unavailableReason !== null && children.length === 0}
        aria-current={active ? "page" : undefined}
        aria-expanded={inline?.expanded}
        aria-label={
          unavailableLabel === null
            ? undefined
            : `${tab.title}. ${t("Project: {project}", { project: tab.projectName })}. ${unavailableLabel}. ${t("Chat unavailable.")}`
        }
        data-active={active ? "true" : "false"}
        data-thread-id={tab.entry.threadId}
        data-unavailable={unavailableReason ?? undefined}
        onPointerMove={children.length > 0 ? undefined : preserveChatSearchFocus}
        onPointerLeave={children.length > 0 ? undefined : preserveChatSearchFocus}
        onSelect={
          inline !== undefined
            ? (event) => event.preventDefault()
            : unavailableReason === null && children.length === 0
              ? choose
              : undefined
        }
        onClick={
          children.length > 0
            ? (event) => {
                if (
                  event.target instanceof Element &&
                  event.target.closest(".bb-chat-tabs-child-expand")
                ) {
                  inline?.toggle();
                  return;
                }
                event.preventDefault();
                if (unavailableReason === null) choose();
              }
            : undefined
        }
        onKeyDown={
          children.length > 0
            ? (event) => {
                if (
                  inline !== undefined &&
                  (event.key === "ArrowRight" || event.key === "ArrowLeft")
                ) {
                  event.preventDefault();
                  if (inline.expanded === (event.key === "ArrowLeft")) inline.toggle();
                } else if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  if (unavailableReason === null) choose();
                }
              }
            : undefined
        }
      >
        <span className="bb-chat-tabs-list-menu-copy">
          <span
            className="bb-chat-tabs-list-menu-title"
            data-unavailable={unavailableReason ?? undefined}
            title={unavailableLabel === null ? tab.title : `${unavailableLabel}: ${tab.title}`}
          >
            {tab.title}
          </span>
          <span className="bb-chat-tabs-list-menu-meta">
            {tab.isSubthread ? <SubthreadBadge locale={locale} /> : null}
            <span className="bb-chat-tabs-list-menu-project" title={tab.projectName}>
              {tab.projectName}
            </span>
            <LastMessageDate threadId={tab.entry.threadId} locale={locale} />
            {unavailableLabel !== null ? (
              <span className="bb-chat-tabs-list-menu-unavailable-label" title={unavailableLabel}>
                {unavailableLabel}
              </span>
            ) : status !== null ? (
              <span
                className="bb-chat-tabs-list-menu-status"
                data-status={status.kind}
                title={status.text}
              >
                <span className="bb-chat-tabs-list-menu-status-dot" aria-hidden />
                {status.text}
              </span>
            ) : null}
          </span>
        </span>
        {active ? <Icon name="Check" className="bb-chat-tabs-list-menu-check" aria-hidden /> : null}
        {children.length > 0 ? (
          <span
            className="bb-chat-tabs-child-expand"
            aria-hidden
            title={t("Subthreads of “{title}”", { title: tab.title })}
          >
            <Icon
              name={inline === undefined ? "ChevronRight" : "ChevronDown"}
              className="bb-chat-tabs-child-chevron"
            />
          </span>
        ) : null}
      </MenuItem>
    );
    if (inline !== undefined)
      return (
        <Fragment key={tab.entry.threadId}>
          {item}
          {inline.expanded ? (
            <DropdownMenu.Group
              className="bb-chat-tabs-inline-submenu"
              aria-label={t("Subthreads of “{title}”", { title: tab.title })}
            >
              {children.map((node) => (
                <ChatMenuBranch
                  key={node.tab.entry.threadId}
                  node={node}
                  render={renderTabListMenuItem}
                />
              ))}
            </DropdownMenu.Group>
          ) : null}
        </Fragment>
      );
    return children.length === 0 ? (
      item
    ) : (
      <DropdownMenu.Sub key={tab.entry.threadId}>
        {item}
        <DropdownMenu.Portal>
          <DropdownMenu.SubContent
            lang={locale}
            className="bb-chat-tabs-list-menu"
            aria-label={t("Subthreads of “{title}”", { title: tab.title })}
            aria-labelledby={undefined}
            sideOffset={4}
            collisionPadding={8}
            onPointerEnter={(event) => enterTabListMenu(event.pointerType)}
            onPointerLeave={(event) => leaveTabListMenu(event.pointerType)}
          >
            {children.map((node) => (
              <ChatMenuBranch
                key={node.tab.entry.threadId}
                node={node}
                render={renderTabListMenuItem}
              />
            ))}
          </DropdownMenu.SubContent>
        </DropdownMenu.Portal>
      </DropdownMenu.Sub>
    );
  };
  const renderMenuTab = (tab: PresentedTab) => {
    const node = showChatListAsTree
      ? [...menuTree.pinned, ...menuTree.history].find(
          (node) => node.tab.entry.threadId === tab.entry.threadId,
        )
      : undefined;
    return (
      <ChatMenuBranch
        key={tab.entry.threadId}
        node={{ tab, children: node?.children ?? [] }}
        render={renderTabListMenuItem}
      />
    );
  };

  const tabListSwitcher = tabListMenuHasNavigation ? (
    <div className="bb-chat-tabs-list-switcher" data-position={tabListButtonPosition}>
      <LastMessageDates open={tabListMenuOpen}>
        <DropdownMenu.Root
          dir={locale === "ar" ? "rtl" : "ltr"}
          modal={false}
          open={tabListMenuOpen}
          onOpenChange={(open) => {
            if (open) listOpenedByHoverRef.current = false;
            setTabListMenuOpen(open);
            if (!open) {
              setReorderMode(false);
              clearListHoverTimers();
              clearHistoryMoreTimer();
            }
          }}
        >
          <DropdownMenu.Trigger asChild>
            <button
              type="button"
              className="bb-chat-tabs-list-trigger"
              aria-label={t("Open chat list")}
              title={t("Open tab list")}
              onPointerDown={(event) => {
                if (event.button !== 0 || event.ctrlKey) return;
                // The first click latches a hover-open menu instead of toggling it closed.
                if (tabListMenuOpen && listOpenedByHoverRef.current) event.preventDefault();
                listOpenedByHoverRef.current = false;
                clearListHoverTimers();
              }}
              onPointerEnter={(event) => enterTabListMenu(event.pointerType)}
              onPointerLeave={(event) => leaveTabListMenu(event.pointerType)}
              onPointerCancel={clearListHoverTimers}
            >
              <Icon name="ListView" className="bb-chat-tabs-list-icon" aria-hidden />
            </button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content
              lang={locale}
              id="bb-chat-tabs-menu-content"
              className="bb-chat-tabs-list-menu"
              aria-label={t("Open chat list")}
              side="bottom"
              align={tabListButtonPosition === "right" ? "end" : "start"}
              sideOffset={6}
              collisionPadding={8}
              onInteractOutside={(event) => {
                // Trigger clicks are handled by its own toggle/latch logic, not dismissal.
                if (
                  event.target instanceof Element &&
                  event.target.closest(".bb-chat-tabs-list-trigger")
                ) {
                  event.preventDefault();
                }
              }}
              onCloseAutoFocus={(event) => {
                if (listOpenedByHoverRef.current) event.preventDefault();
              }}
              onPointerDown={() => {
                listOpenedByHoverRef.current = false;
                clearListHoverTimers();
              }}
              onPointerEnter={(event) => enterTabListMenu(event.pointerType)}
              onPointerLeave={(event) => leaveTabListMenu(event.pointerType)}
            >
              {reorderMode ? (
                <DropdownMenu.Group className="bb-chat-tabs-list-menu-group">
                  <DropdownMenu.Label className="bb-chat-tabs-list-menu-group-label bb-chat-tabs-reorder-header">
                    {t("Pinned")}
                    <button
                      type="button"
                      className="bb-chat-tabs-reorder-done"
                      onClick={() => {
                        setReorderMode(false);
                        setTabListMenuOpen(false);
                      }}
                    >
                      {t("Done")}
                    </button>
                  </DropdownMenu.Label>
                  <PinnedReorderList
                    locale={locale}
                    tabs={pinnedMenuTabs.map((tab) => ({
                      threadId: tab.entry.threadId,
                      title: tab.title,
                      projectName: tab.projectName,
                    }))}
                    onMove={move}
                  />
                </DropdownMenu.Group>
              ) : (
                <>
                  <div className="bb-chat-tabs-list-menu-search">
                    <Icon
                      name="Search"
                      className="bb-chat-tabs-list-menu-search-icon"
                      aria-hidden
                    />
                    <input
                      ref={searchInputRef}
                      type="search"
                      className="bb-chat-tabs-list-menu-search-input"
                      aria-label={t("Search chats by title or project")}
                      aria-controls="bb-chat-tabs-menu-content"
                      aria-activedescendant={
                        selectedSearchIndex >= 0 && selectedSearchIndex < navigableMenuTabs.length
                          ? `bb-chat-tabs-search-result-${selectedSearchIndex}`
                          : undefined
                      }
                      placeholder={t("Search chats or projects...")}
                      value={tabSearch}
                      onChange={(event) => {
                        setTabSearch(event.target.value);
                        setSelectedSearchIndex(-1);
                      }}
                      onKeyDown={(event) => {
                        if (event.key === "Escape" || event.nativeEvent.isComposing) return;
                        event.stopPropagation();
                        if (
                          event.key === (locale === "ar" ? "ArrowLeft" : "ArrowRight") &&
                          !searchActive &&
                          showChatListAsTree
                        ) {
                          event.preventDefault();
                          const index = selectedSearchIndex < 0 ? 0 : selectedSearchIndex;
                          document.getElementById(`bb-chat-tabs-search-result-${index}`)?.focus();
                          return;
                        }
                        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                          event.preventDefault();
                          setSelectedSearchIndex((current) =>
                            navigableMenuTabs.length === 0
                              ? -1
                              : current < 0
                                ? event.key === "ArrowDown"
                                  ? 0
                                  : navigableMenuTabs.length - 1
                                : event.key === "ArrowDown"
                                  ? (current + 1) % navigableMenuTabs.length
                                  : (current - 1 + navigableMenuTabs.length) %
                                    navigableMenuTabs.length,
                          );
                        } else if (event.key === "Enter" && navigableMenuTabs.length > 0) {
                          event.preventDefault();
                          const result =
                            navigableMenuTabs[selectedSearchIndex] ?? navigableMenuTabs[0];
                          if (result !== undefined) {
                            setTabListMenuOpen(false);
                            openThread({
                              threadId: result.entry.threadId,
                              projectId: result.entry.projectId,
                              title: result.title,
                            });
                          }
                        }
                      }}
                    />
                  </div>
                  {searchActive ? (
                    <DropdownMenu.Group
                      id="bb-chat-tabs-search-results"
                      className="bb-chat-tabs-list-menu-search-results"
                      aria-label={t("Search results")}
                      aria-busy={searchPending}
                    >
                      {searchResults.length > 0 ? (
                        searchResults.map((tab) => renderTabListMenuItem(tab))
                      ) : (
                        <span className="bb-chat-tabs-list-menu-search-empty">
                          {t(searchPending ? "Search chats..." : "No matching chats")}
                        </span>
                      )}
                    </DropdownMenu.Group>
                  ) : null}
                  {!searchActive && displayedPinnedTabs.length > 0 ? (
                    <DropdownMenu.Group className="bb-chat-tabs-list-menu-group">
                      <DropdownMenu.Label className="bb-chat-tabs-list-menu-group-label">
                        {t("Pinned")}
                      </DropdownMenu.Label>
                      {displayedPinnedTabs.map(renderMenuTab)}
                    </DropdownMenu.Group>
                  ) : null}
                  {!searchActive && visibleHistoryMenuTabs.length > 0 ? (
                    <DropdownMenu.Group className="bb-chat-tabs-list-menu-group">
                      <DropdownMenu.Label className="bb-chat-tabs-list-menu-group-label">
                        {t("History")}
                      </DropdownMenu.Label>
                      {visibleHistoryMenuTabs.map((tab, index) => (
                        <Fragment key={tab.entry.threadId}>
                          {index > 0 && index % HISTORY_MENU_PAGE_SIZE === 0 ? (
                            <DropdownMenu.Separator
                              className="bb-chat-tabs-list-menu-history-page-separator"
                              aria-label={t("Next history page")}
                            />
                          ) : null}
                          {renderMenuTab(tab)}
                        </Fragment>
                      ))}
                    </DropdownMenu.Group>
                  ) : null}
                  {!searchActive && hasMoreHistory ? (
                    <DropdownMenu.Item
                      className="bb-chat-tabs-list-menu-more"
                      data-pending={historyMorePending ? "true" : "false"}
                      aria-label={t("Show {count} more history chats", {
                        count: Math.min(
                          HISTORY_MENU_PAGE_SIZE,
                          displayedHistoryTabs.length - visibleHistoryMenuTabs.length,
                        ),
                      })}
                      onPointerEnter={(event) => {
                        if (event.pointerType === "mouse") scheduleHistoryMore();
                      }}
                      onPointerMove={preserveChatSearchFocus}
                      onPointerLeave={(event) => {
                        preserveChatSearchFocus(event);
                        clearHistoryMoreTimer();
                      }}
                      onPointerCancel={clearHistoryMoreTimer}
                      onSelect={(event) => {
                        event.preventDefault();
                        clearHistoryMoreTimer();
                        loadMoreHistory();
                      }}
                    >
                      <span>{t("More")}</span>
                      <span className="bb-chat-tabs-list-menu-more-count">
                        {displayedHistoryTabs.length - visibleHistoryMenuTabs.length}
                      </span>
                    </DropdownMenu.Item>
                  ) : null}
                </>
              )}
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      </LastMessageDates>
    </div>
  ) : null;

  return (
    <aside
      id="bb-chat-tabs-overlay"
      ref={overlayBoundsRef}
      lang={locale}
      data-docked={shouldDock ? "true" : "false"}
      data-row-count={String(rowCount)}
      data-scrollable={hasHorizontalOverflow ? "true" : "false"}
      aria-hidden={!shouldDock}
    >
      <div
        className="bb-chat-tabs-shell"
        data-scrollable={hasHorizontalOverflow ? "true" : "false"}
      >
        <div
          ref={topScrollbarRef}
          className="bb-chat-tabs-top-scrollbar"
          aria-hidden={!hasHorizontalOverflow}
          aria-label={t("Horizontal tab scroll")}
          tabIndex={hasHorizontalOverflow ? 0 : -1}
        >
          <div
            ref={topScrollbarSpacerRef}
            className="bb-chat-tabs-top-scrollbar-spacer"
            aria-hidden
          />
        </div>
        <div className="bb-chat-tabs-content-row">
          {tabListButtonPosition === "left" ? tabListSwitcher : null}
          <div
            ref={stripRef}
            className="bb-chat-tabs-strip"
            data-dragging={draggedTab === null ? "false" : "true"}
            aria-label={t("Open chats")}
            onDragOver={(event) => {
              if (draggedTabRef.current === null || dropTargetRef.current === null) return;
              event.preventDefault();
              event.dataTransfer.dropEffect = "move";
            }}
            onDrop={(event) => commitTabDrop(event, dropTargetRef.current)}
            onDragLeave={(event) => {
              const next = event.relatedTarget;
              if (next instanceof Node && event.currentTarget.contains(next)) return;
              const rect = event.currentTarget.getBoundingClientRect();
              if (
                next === null &&
                event.clientX >= rect.left &&
                event.clientX <= rect.right &&
                event.clientY >= rect.top &&
                event.clientY <= rect.bottom
              )
                return;
              dropTargetRef.current = null;
              setDropTarget(null);
            }}
          >
            {tabs.map(
              ({
                entry,
                hasNestedWork,
                hasNestedWaiting,
                isSubthread,
                isUnread,
                isWorking,
                isWaiting,
                projectName,
                title,
              }) => {
                const childTree = childThreadTree(entry.threadId, childrenByParent, workIndex);
                const active = entry.threadId === context.threadId;
                const displayTitle = tabAppearanceTitle(appearance, entry.projectId, title);
                const tabColor = tabAppearanceColor(appearance, entry.threadId, entry.projectId);
                const preview = !entry.pinned;
                const editing = inlineRename?.entry.threadId === entry.threadId;
                const draggable = entry.pinned && !editing && !isCompactTabLayout;
                const dragging = draggedTab?.threadId === entry.threadId;
                const nestedOnly =
                  hasNestedWork && !workIndex.directlyWorkingThreadIds.has(entry.threadId);
                const workLabel = nestedOnly ? t("nested work is running") : t("work is running");
                const waitingLabel = hasNestedWaiting
                  ? t("A nested chat needs your input.")
                  : t("Waiting for your input.");
                const tabHint = [
                  t("Project: {project}", { project: projectName }),
                  t("Chat: {title}", { title }),
                  isWaiting ? waitingLabel : hasNestedWork ? t("Nested work is running.") : "",
                  isUnread ? t("There are unread messages.") : "",
                  t("Click to open the chat."),
                  entry.pinned ? t("Drag to change the order.") : "",
                  preview ? t("Double-click to pin this tab.") : "",
                  t("Middle-click to close this tab."),
                ]
                  .filter(Boolean)
                  .join("\n");
                return (
                  <Fragment key={entry.threadId}>
                    {entry.pinned ? renderDropSlot(entry.threadId, "before") : null}
                    <TabActionsContextMenu
                      locale={locale}
                      entry={entry}
                      isPinned={entry.pinned}
                      appearance={appearance}
                      colorSaving={colorSaving}
                      onSetColor={(threadId, color) =>
                        void setColor({ kind: "tab", threadId, color })
                      }
                      project={projectActions(entry.projectId)}
                      inlineSubmenus={isCompactTabLayout}
                      isFavorite={
                        state?.favorites?.some((tab) => tab.threadId === entry.threadId) ?? false
                      }
                      onSetFavorite={(target, favorite) =>
                        void setFavorite(target.threadId, favorite)
                      }
                      title={title}
                      onArchive={archiveTab}
                      onClose={(target) => void closeTab(target)}
                      onOpenSubthreads={
                        !isCompactTabLayout || childTree.children.length === 0
                          ? undefined
                          : () => childMenusRef.current.get(entry.threadId)?.open()
                      }
                      onCopyLink={(target) => void copyThreadLink(target)}
                      onMarkUnread={(target) => void markTabUnread(target)}
                      onRename={setRenameDialogTarget}
                      onSetPinned={(target, pinned) => void setPinned(target.threadId, pinned)}
                      onReorder={
                        isCompactTabLayout &&
                        entry.pinned &&
                        tabListMenuHasNavigation &&
                        pinnedMenuTabs.length >= 2
                          ? () => {
                              setReorderMode(true);
                              setTabListMenuOpen(true);
                            }
                          : undefined
                      }
                    >
                      <div
                        ref={(element) => {
                          if (element === null) {
                            tabElementsRef.current.delete(entry.threadId);
                          } else {
                            tabElementsRef.current.set(entry.threadId, element);
                          }
                        }}
                        className="bb-chat-tab"
                        data-colored={tabColor === undefined ? undefined : "true"}
                        style={
                          tabColor === undefined
                            ? undefined
                            : ({ "--bb-chat-tab-color": tabColor } as CSSProperties)
                        }
                        data-active={active ? "true" : "false"}
                        data-dragging={dragging ? "true" : "false"}
                        data-draggable={draggable ? "true" : "false"}
                        data-editing={editing ? "true" : "false"}
                        data-nested-work={hasNestedWork ? "true" : "false"}
                        data-waiting={isWaiting ? "true" : "false"}
                        data-preview={preview ? "true" : "false"}
                        data-unread={isUnread ? "true" : "false"}
                        draggable={draggable}
                        onClick={(event) => {
                          // Gaps around the buttons are tinted on hover too; treat them as the tab.
                          if (event.target === event.currentTarget)
                            event.currentTarget
                              .querySelector<HTMLButtonElement>(".bb-chat-tab-select")
                              ?.click();
                        }}
                        onDragEnd={clearTabDrag}
                        onDragStart={(event) => handleTabDragStart(event, entry)}
                        onDragOver={
                          entry.pinned
                            ? (event) => {
                                const target = dropTargetForTab(
                                  entry,
                                  event.clientX,
                                  event.currentTarget,
                                );
                                handleDropSlotDragOver(
                                  event,
                                  target.targetThreadId,
                                  target.position,
                                );
                              }
                            : undefined
                        }
                        onDrop={
                          entry.pinned
                            ? (event) => {
                                const target = dropTargetForTab(
                                  entry,
                                  event.clientX,
                                  event.currentTarget,
                                );
                                commitTabDrop(event, target);
                              }
                            : undefined
                        }
                      >
                        {editing ? (
                          <input
                            autoFocus
                            className="bb-chat-tab-inline-rename"
                            aria-label={t("Rename tab “{title}”", { title })}
                            maxLength={300}
                            value={inlineRename?.value ?? title}
                            onBlur={() => void commitInlineRename()}
                            onChange={(event) => {
                              const value = event.target.value;
                              setInlineRename((current) =>
                                current?.entry.threadId === entry.threadId
                                  ? { ...current, value }
                                  : current,
                              );
                            }}
                            onClick={(event) => event.stopPropagation()}
                            onKeyDown={(event) => {
                              if (event.key === "Enter") {
                                event.preventDefault();
                                void commitInlineRename();
                              } else if (event.key === "Escape") {
                                event.preventDefault();
                                cancelInlineRename();
                              }
                              event.stopPropagation();
                            }}
                          />
                        ) : (
                          <button
                            type="button"
                            className="bb-chat-tab-select"
                            aria-current={active ? "page" : undefined}
                            aria-description={`${t("Click opens the chat.")} ${t("Project: {project}", { project: projectName })}. ${t(
                              preview ? "Preview tab." : "Pinned tab. Drag it to change the order.",
                            )} ${t("Middle-click closes this tab.")}`}
                            aria-label={`${displayTitle}${
                              isWaiting ? `, ${waitingLabel}` : isWorking ? `, ${workLabel}` : ""
                            }${isUnread ? `, ${t("unread messages")}` : ""}`}
                            title={tabHint}
                            onMouseDown={(event) => {
                              if (event.button === 1) event.preventDefault();
                            }}
                            onAuxClick={(event) => {
                              if (event.button !== 1) return;
                              event.preventDefault();
                              event.stopPropagation();
                              void closeTab(entry);
                            }}
                            onClick={(event) => {
                              // A touch long-press opens the tab menu and then clicks; keep the route.
                              if (
                                event.currentTarget
                                  .closest(".bb-chat-tab")
                                  ?.getAttribute("data-state") === "open"
                              )
                                return;
                              openThread({
                                threadId: entry.threadId,
                                projectId: entry.projectId,
                                title,
                              });
                            }}
                            onDoubleClick={() => {
                              if (preview) void setPinned(entry.threadId, true);
                            }}
                          >
                            {isWaiting ? (
                              <span
                                className="bb-chat-tab-waiting"
                                title={waitingLabel}
                                aria-hidden
                              >
                                ?
                              </span>
                            ) : isWorking ? (
                              <span
                                className="bb-chat-tab-working"
                                data-nested-only={nestedOnly ? "true" : "false"}
                                aria-hidden
                              />
                            ) : null}
                            {isSubthread ? <SubthreadBadge locale={locale} /> : null}
                            <span className="bb-chat-tab-copy">
                              <span
                                className="bb-chat-tab-title"
                                onDoubleClick={(event) => {
                                  if (!entry.pinned) return;
                                  event.preventDefault();
                                  event.stopPropagation();
                                  beginInlineRename(entry, title);
                                }}
                              >
                                {displayTitle}
                              </span>
                            </span>
                            {isUnread ? <span className="bb-chat-tab-unread" aria-hidden /> : null}
                          </button>
                        )}
                        {!editing ? (
                          <ThreadChildrenMenu
                            controllerRef={(handle) => {
                              if (handle === null) childMenusRef.current.delete(entry.threadId);
                              else childMenusRef.current.set(entry.threadId, handle);
                            }}
                            anchorOnly={isCompactTabLayout}
                            title={title}
                            locale={locale}
                            currentThreadId={context.threadId}
                            inlineSubmenus={isCompactTabLayout}
                            children={childTree.children}
                            workingCount={childTree.workingCount}
                            hasUnread={childTree.hasUnread}
                            onOpen={(candidate) => {
                              // Explicitly create/reopen this child's preview before navigation;
                              // background children never create tabs by themselves.
                              void syncActivity([candidate], true).then(() => {
                                if (isCurrentVisit()) openThread(candidate);
                              });
                            }}
                          />
                        ) : null}
                        <button
                          type="button"
                          className="bb-chat-tab-action"
                          aria-label={t("Close tab “{title}”", { title })}
                          title={t("Close tab")}
                          onClick={(event) => {
                            event.stopPropagation();
                            void closeTab(entry);
                          }}
                        >
                          <Icon name="X" className="size-3.5" aria-hidden />
                        </button>
                      </div>
                    </TabActionsContextMenu>
                    {entry.pinned && entry.threadId === lastPinnedThreadId
                      ? renderDropSlot(entry.threadId, "after")
                      : null}
                  </Fragment>
                );
              },
            )}
            {error === null ? null : (
              <span
                className="bb-chat-tabs-error"
                role="status"
                title={workspaceErrorMessage(locale, error)}
              >
                {t("Tabs unavailable")}
              </span>
            )}
          </div>
          <NewChatSwitcher
            projects={newChatProjects}
            preferredProjectIds={workspaceProjectIds}
            appearance={appearance}
            locale={locale}
            openNewThread={threadActions.openNewThread}
          />
          {tabListButtonPosition === "right" ? tabListSwitcher : null}
        </div>
      </div>
      <RenameTabDialog
        locale={locale}
        target={renameDialogTarget}
        onClose={() => setRenameDialogTarget(null)}
        onRename={renameTab}
      />
      <TextEditDialog
        locale={locale}
        request={projectDialog}
        onClose={() => setProjectDialog(null)}
      />
    </aside>
  );
}

function PinnedTabsHomepageSection(props: PluginHomepageSectionProps & { favorites?: boolean }) {
  const settings = useSettings();
  const selection = useWorkspaceSelection(settings.values?.enableWorkspaces !== false);
  // Bootstrap resolves generation 0 to 1 without ending the first homepage visit.
  const visitKey =
    selection.workspaceId === null && selection.generation === 0 ? 1 : selection.generation;
  return <WorkspaceHomepageVisit key={visitKey} {...props} />;
}

function WorkspaceHomepageVisit({
  favorites = false,
}: PluginHomepageSectionProps & { favorites?: boolean }) {
  const settings = useSettings();
  const locale = usePluginLocale(settings.values?.language as LanguageSetting);
  const sidebar = experimental_useSidebarThreads();
  const navigate = useBbNavigate();
  const showPinnedTabsList = favorites || settings.values?.showPinnedTabsList !== false;
  const {
    activeWorkflowThreadIds,
    activeSidechatSourceThreadIds,
    refresh,
    state,
    history,
    syncActivity,
    setPinned,
    setFavorite,
    isCurrentVisit,
    error,
  } = useTabsState(showPinnedTabsList);
  // Keep only removals made on this visit; remount drops them from the homepage.
  const [deferredRemovals, setDeferredRemovals] = useState<{ entry: TabEntry; index: number }[]>(
    [],
  );
  const [removalFailed, setRemovalFailed] = useState(false);
  const [pendingThreadIds, setPendingThreadIds] = useState<ReadonlySet<string>>(new Set());
  const sidebarWorkIndex = useMemo(() => buildThreadWorkIndex(sidebar.threads), [sidebar.threads]);
  const workIndex = useMemo(
    () =>
      buildThreadWorkIndex(sidebar.threads, activeWorkflowThreadIds, activeSidechatSourceThreadIds),
    [activeWorkflowThreadIds, activeSidechatSourceThreadIds, sidebar.threads],
  );
  const tabs = useMemo(() => {
    if (state === null) return [];
    const entries = [
      ...(favorites ? (state.favorites ?? []) : state.entries.filter((entry) => entry.pinned)),
    ];
    for (const { entry, index } of [...deferredRemovals].sort((a, b) => a.index - b.index)) {
      const existingIndex = entries.findIndex((tab) => tab.threadId === entry.threadId);
      const retained = existingIndex === -1 ? entry : entries.splice(existingIndex, 1)[0]!;
      entries.splice(index, 0, retained);
    }
    const unavailableIds = new Set([
      ...sidebar.threads.filter((thread) => thread.isArchived).map((thread) => thread.id),
      ...(history?.entries ?? [])
        .filter((entry) => entry.unavailableReason !== undefined)
        .map((entry) => entry.threadId),
    ]);
    return buildPresentedTabs(
      {
        version: 1,
        entries: entries
          .filter((entry) => !unavailableIds.has(entry.threadId))
          .map((entry) => ({ ...entry, pinned: true })),
      },
      sidebar.projects,
      workIndex,
      locale,
    );
  }, [
    sidebar.projects,
    sidebar.threads,
    state,
    workIndex,
    locale,
    favorites,
    deferredRemovals,
    history,
  ]);
  const pinnedTabs = useMemo(
    () =>
      tabs
        .filter((tab) => tab.entry.pinned)
        .map(({ entry, isUnread, isWorking, isWaiting, isSubthread, projectName, title }) => ({
          isSubthread,
          isUnread,
          isWorking,
          isWaiting,
          projectName,
          threadId: entry.threadId,
          title,
        })),
    [tabs],
  );
  const workflowThreadIds = useMemo(
    () => workflowProbeThreadIds(state, sidebar.threads, sidebarWorkIndex),
    [sidebar.threads, sidebarWorkIndex, state],
  );

  useWorkflowRevalidation({
    activeWorkflowThreadIds,
    enabled: showPinnedTabsList && pinnedTabs.length > 0,
    refresh,
    state,
    workflowThreadIds,
  });

  return (
    <>
      {showPinnedTabsList && (removalFailed || error !== null) ? (
        <p role="alert" className="bb-chat-tabs-error">
          {removalFailed
            ? translate(locale, "Could not update the chat.")
            : workspaceErrorMessage(locale, error)}
        </p>
      ) : null}
      <PinnedTabsList
        locale={locale}
        visible={showPinnedTabsList}
        loading={state === null}
        heading={favorites ? "Favorites" : "Tabs"}
        headerActions={
          settings.values?.enableWorkspaces !== false &&
          (!favorites || settings.values?.showPinnedTabsList === false) ? (
            <WorkspaceSwitcher locale={locale} currentThreadId={null} />
          ) : null
        }
        emptyMessage={
          favorites
            ? "No favorite chats yet. Open a tab menu and choose “Add to favorites”."
            : "No tabs yet. Open a chat and choose “Pin”."
        }
        tabs={pinnedTabs}
        removeLabel={favorites ? "Remove from favorites" : "Unpin"}
        removedThreadIds={
          new Set(
            tabs
              .filter(
                (tab) =>
                  !(
                    favorites ? state?.favorites : state?.entries.filter((entry) => entry.pinned)
                  )?.some((entry) => entry.threadId === tab.entry.threadId),
              )
              .map((tab) => tab.entry.threadId),
          )
        }
        pendingThreadIds={pendingThreadIds}
        onRemoveThread={(threadId) => {
          const index = tabs.findIndex((tab) => tab.entry.threadId === threadId);
          const tab = tabs[index];
          if (tab === undefined || pendingThreadIds.has(threadId)) return;
          const retained = deferredRemovals.some(({ entry }) => entry.threadId === threadId);
          const saved =
            (favorites ? state?.favorites : state?.entries.filter((entry) => entry.pinned))?.some(
              (entry) => entry.threadId === threadId,
            ) ?? false;
          const candidate = {
            threadId,
            projectId: tab.entry.projectId,
            title: tab.title,
            ...(tab.entry.parentThreadId ? { parentThreadId: tab.entry.parentThreadId } : {}),
          };
          setRemovalFailed(false);
          setPendingThreadIds((current) => new Set([...current, threadId]));
          if (!retained)
            setDeferredRemovals((current) => [...current, { entry: tab.entry, index }]);
          void (
            favorites
              ? setFavorite(threadId, !saved, candidate)
              : setPinned(threadId, !saved, candidate)
          ).then((next) => {
            if (next === null) {
              if (!retained)
                setDeferredRemovals((current) =>
                  current.filter(({ entry }) => entry.threadId !== threadId),
                );
              setRemovalFailed(true);
            }
            setPendingThreadIds((current) => new Set([...current].filter((id) => id !== threadId)));
          });
        }}
        onOpenThread={(threadId) => {
          const tab = pinnedTabs.find((tab) => tab.threadId === threadId);
          const entry = tabs.find((tab) => tab.entry.threadId === threadId)?.entry;
          if (favorites && entry !== undefined && tab !== undefined) {
            void syncActivity(
              [
                {
                  threadId,
                  projectId: entry.projectId,
                  title: tab.title,
                  ...(entry.parentThreadId ? { parentThreadId: entry.parentThreadId } : {}),
                },
              ],
              true,
            ).then(() => {
              if (isCurrentVisit()) navigate.toThread(threadId);
            });
          } else {
            navigate.toThread(threadId);
          }
        }}
      />
    </>
  );
}

function WorkspaceHeaderAction({ threadId, isCompactViewport }: PluginThreadHeaderActionProps) {
  const settings = useSettings();
  const enabled = settings.values?.enableWorkspaces !== false;
  const locale = usePluginLocale(settings.values?.language as LanguageSetting);
  const selection = useWorkspaceSelection(enabled);
  const store = workspaceSelectionStore();
  const rpc = useRpc<typeof rpcContract>();
  const connection = useRealtimeConnectionState();
  const stripEnabled = isCompactViewport
    ? settings.values?.showTabsOnMobile !== false
    : settings.values?.showTabsOnDesktop !== false;
  useEffect(() => {
    if (
      !enabled ||
      connection !== "connected" ||
      (stripEnabled && store.getSnapshot().workspaces.length > 0)
    )
      return;
    let mounted = true;
    const revision = store.getSnapshot().revision;
    void rpc.call("tabs_workspaces_list", null).then(
      (result) => {
        if (mounted) store.acceptCatalog(result.workspaces, revision, result.stateRevision);
      },
      (cause: unknown) => {
        if (mounted) toast.error(workspaceErrorMessage(locale, cause));
      },
    );
    return () => {
      mounted = false;
    };
  }, [enabled, stripEnabled, rpc, store, connection, locale]);
  return enabled ? (
    <WorkspaceSwitcher
      key={selection.generation}
      locale={locale}
      currentThreadId={threadId}
      compact={isCompactViewport}
    />
  ) : null;
}

function FavoriteTabsHomepageSection(props: PluginHomepageSectionProps) {
  return <PinnedTabsHomepageSection {...props} favorites />;
}

export default definePluginApp((app) => {
  const commandLocale = resolvePluginLocale(
    undefined,
    document.documentElement.lang,
    navigator.language,
  );
  for (const command of createTabCommands(commandLocale)) app.commands.register(command);
  app.slots.experimental_threadHeaderAction({
    id: "workspace",
    title: "Workspace",
    component: WorkspaceHeaderAction,
  });
  app.slots.settingsSection({ id: "localized-settings", component: LocalizedSettings });
  app.slots.homepageSection({
    id: "pinned-tabs",
    title: "Tabs",
    component: PinnedTabsHomepageSection,
  });
  app.slots.homepageSection({
    id: "favorite-tabs",
    title: "Favorites",
    component: FavoriteTabsHomepageSection,
  });
  app.slots.experimental_appOverlay({
    id: "chat-tabs",
    component: ChatTabsOverlay,
  });
});
