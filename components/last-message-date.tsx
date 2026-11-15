import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useRealtime, useRealtimeConnectionState, useRpc } from "@get-bb/plugin-sdk/app";
import type { rpcContract } from "../server";
import type { PluginLocale } from "../lib/plugin-locale";

type Result = { timestamp: number | null; error?: string };
const Context = createContext<{
  open: boolean;
  dates: ReadonlyMap<string, Result>;
  observe: (element: HTMLElement, threadId: string) => () => void;
} | null>(null);

/** One observer and two reads at a time for the open menu, including its portals. */
export function LastMessageDates({ open, children }: { open: boolean; children: ReactNode }) {
  const rpc = useRpc<typeof rpcContract>();
  const connection = useRealtimeConnectionState();
  const cache = useRef(new Map<string, Result>());
  const dirty = useRef(new Set<string>());
  const revisions = useRef(new Map<string, number>());
  const pending = useRef(new Set<string>());
  const elements = useRef(new Map<HTMLElement, string>());
  const visible = useRef(new Map<HTMLElement, string>());
  const observer = useRef<IntersectionObserver | null>(null);
  const pump = useRef(() => {});
  const mounted = useRef(false);
  const isOpen = useRef(open);
  const notificationPending = useRef(false);
  const [, refresh] = useState(0);
  const notify = useCallback(() => {
    if (!mounted.current || !isOpen.current || notificationPending.current) return;
    notificationPending.current = true;
    queueMicrotask(() => {
      notificationPending.current = false;
      if (mounted.current && isOpen.current) refresh((value) => value + 1);
    });
  }, []);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (!open) return;
    let timer: ReturnType<typeof setTimeout>;
    const scheduleMidnight = () => {
      const now = new Date(Date.now());
      const midnight = new Date(now);
      midnight.setHours(24, 0, 0, 0);
      timer = setTimeout(() => {
        notify();
        scheduleMidnight();
      }, midnight.getTime() - now.getTime());
    };
    scheduleMidnight();
    return () => clearTimeout(timer);
  }, [open, notify]);
  useRealtime("tabs-last-message-changed", (payload) => {
    if (
      typeof payload !== "object" ||
      payload === null ||
      !("threadId" in payload) ||
      typeof payload.threadId !== "string"
    )
      return;
    const id = payload.threadId;
    if (!cache.current.has(id) && !pending.current.has(id)) return;
    dirty.current.add(id);
    if (pending.current.has(id)) revisions.current.set(id, (revisions.current.get(id) ?? 0) + 1);
    pump.current();
  });
  useEffect(() => {
    for (const id of new Set([...cache.current.keys(), ...pending.current])) {
      dirty.current.add(id);
      if (pending.current.has(id)) revisions.current.set(id, (revisions.current.get(id) ?? 0) + 1);
    }
    pump.current();
  }, [connection]);
  useEffect(() => {
    isOpen.current = open;
    if (!open || typeof IntersectionObserver === "undefined") return;
    for (const [id, result] of cache.current) {
      if (result.error) dirty.current.add(id);
    }
    const visibleElements = visible.current;
    const current = new IntersectionObserver((entries) => {
      let changed = false;
      for (const entry of entries) {
        const target = entry.target as HTMLElement;
        const id = elements.current.get(target);
        if (id === undefined) continue;
        if (entry.isIntersecting && !visibleElements.has(target)) {
          visibleElements.set(target, id);
          changed = true;
        } else if (!entry.isIntersecting) visibleElements.delete(target);
      }
      if (changed) pump.current();
    });
    observer.current = current;
    for (const element of elements.current.keys()) current.observe(element);
    return () => {
      current.disconnect();
      observer.current = null;
      visibleElements.clear();
    };
  }, [open]);
  const observe = useCallback((element: HTMLElement, threadId: string) => {
    elements.current.set(element, threadId);
    observer.current?.observe(element);
    return () => {
      observer.current?.unobserve(element);
      elements.current.delete(element);
      visible.current.delete(element);
    };
  }, []);
  useEffect(() => {
    pump.current = () => {
      if (!open || !mounted.current) return;
      for (const threadId of new Set(visible.current.values())) {
        if (pending.current.size >= 2) break;
        if (
          pending.current.has(threadId) ||
          (cache.current.has(threadId) && !dirty.current.has(threadId))
        )
          continue;
        pending.current.add(threadId);
        dirty.current.delete(threadId);
        const revision = revisions.current.get(threadId) ?? 0;
        const save = (result: Result) => {
          if (!mounted.current || revision !== (revisions.current.get(threadId) ?? 0)) return;
          const previous = cache.current.get(threadId);
          if (
            previous &&
            previous.timestamp === result.timestamp &&
            previous.error === result.error
          )
            return;
          cache.current.set(threadId, result);
          if (cache.current.size > 512) {
            const oldest = cache.current.keys().next().value!;
            cache.current.delete(oldest);
            dirty.current.delete(oldest);
          }
          notify();
        };
        void rpc
          .call("tabs_last_message", { threadId })
          .then(save, (cause: unknown) =>
            save({
              timestamp: null,
              error: cause instanceof Error ? cause.message : String(cause),
            }),
          )
          .finally(() => {
            pending.current.delete(threadId);
            revisions.current.delete(threadId);
            pump.current();
          });
      }
    };
    pump.current();
  }, [open, rpc, notify]);
  return (
    <Context.Provider value={{ open, dates: cache.current, observe }}>{children}</Context.Provider>
  );
}

const dateFormatters = new Map<
  PluginLocale,
  {
    short: Intl.DateTimeFormat;
    full: Intl.DateTimeFormat;
    relative: Intl.RelativeTimeFormat;
  }
>();

function messageDateFormatters(locale: PluginLocale) {
  let formatters = dateFormatters.get(locale);
  if (!formatters) {
    formatters = {
      short: new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric" }),
      full: new Intl.DateTimeFormat(locale, { dateStyle: "full", timeStyle: "long" }),
      relative: new Intl.RelativeTimeFormat(locale, { numeric: "auto" }),
    };
    dateFormatters.set(locale, formatters);
  }
  return formatters;
}

function formatMessageDate(date: Date, locale: PluginLocale): string {
  const today = new Date(Date.now());
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  const sameDay = (other: Date) =>
    date.getFullYear() === other.getFullYear() &&
    date.getMonth() === other.getMonth() &&
    date.getDate() === other.getDate();
  if (sameDay(today) || sameDay(yesterday)) {
    return messageDateFormatters(locale).relative.format(sameDay(today) ? 0 : -1, "day");
  }
  return messageDateFormatters(locale).short.format(date);
}

export function LastMessageDate({ threadId, locale }: { threadId: string; locale: PluginLocale }) {
  const context = useContext(Context);
  const ref = useRef<HTMLSpanElement>(null);
  const observe = context?.observe;
  const enabled = context?.open === true;
  useEffect(() => {
    if (enabled && ref.current?.parentElement && observe)
      return observe(ref.current.parentElement, threadId);
  }, [enabled, observe, threadId]);
  const result = context?.dates.get(threadId);
  const date = result?.timestamp == null ? null : new Date(result.timestamp);
  if (!enabled) return null;
  return (
    <span ref={ref} className="bb-chat-tabs-last-message" data-thread-date={threadId}>
      {date ? (
        <time
          dateTime={date.toISOString()}
          title={`${messageDateFormatters(locale).full.format(date)} (${date.toISOString()})`}
        >
          {formatMessageDate(date, locale)}
        </time>
      ) : result?.error ? (
        <span title={result.error} role="img" aria-label={result.error}>
          !
        </span>
      ) : null}
    </span>
  );
}
