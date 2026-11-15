// @vitest-environment jsdom
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginRpcTestHandlers } from "@get-bb/plugin-sdk/testing/app";
import type { rpcContract } from "../server";
import type { PluginLocale } from "../lib/plugin-locale";
import { LastMessageDate, LastMessageDates } from "./last-message-date";

type Read = PluginRpcTestHandlers<typeof rpcContract>["tabs_last_message"];
const hooks = vi.hoisted(() => ({
  read: vi.fn<Read>(),
  signal: (_payload: unknown) => {},
}));
vi.mock("@get-bb/plugin-sdk/app", () => ({
  useRpc: () => ({
    call: (method: string, input: Parameters<Read>[0]) => {
      expect(method).toBe("tabs_last_message");
      return hooks.read(input);
    },
  }),
  useRealtime: (_channel: string, callback: (payload: unknown) => void) => {
    hooks.signal = callback;
  },
  useRealtimeConnectionState: () => "connected",
}));
let intersect: (elements: Element[], visible?: boolean) => void;
let observed: Set<Element>;
beforeEach(() => {
  hooks.read.mockReset().mockResolvedValue({ timestamp: 1700000000123 });
  observed = new Set();
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: IntersectionObserverCallback) {
        intersect = (elements, visible = true) =>
          callback(
            elements.map(
              (target) => ({ target, isIntersecting: visible }) as IntersectionObserverEntry,
            ),
            this as unknown as IntersectionObserver,
          );
      }
      observe(element: Element) {
        observed.add(element);
      }
      unobserve(element: Element) {
        observed.delete(element);
      }
      disconnect() {
        observed.clear();
      }
    },
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function Menu({
  open = true,
  ids = ["a", "b"],
  locale = "ru",
}: {
  open?: boolean;
  ids?: string[];
  locale?: PluginLocale;
}) {
  return (
    <LastMessageDates open={open}>
      {ids.map((id) => (
        <div key={id} data-row={id}>
          <LastMessageDate threadId={id} locale={locale} />
        </div>
      ))}
    </LastMessageDates>
  );
}
const row = (container: HTMLElement, id: string) => container.querySelector(`[data-row="${id}"]`)!;

describe("lazy menu message dates", () => {
  it("reuses locale formatters across visible rows and menu reopenings", async () => {
    const format = vi.spyOn(Intl, "DateTimeFormat");
    const relative = vi.spyOn(Intl, "RelativeTimeFormat");
    const view = render(<Menu locale="fr" />);
    act(() => intersect([...view.container.querySelectorAll("[data-row]")]));
    await waitFor(() => expect(view.container.querySelectorAll("time")).toHaveLength(2));
    expect(format).toHaveBeenCalledTimes(2);
    expect(relative).toHaveBeenCalledTimes(1);
    view.rerender(<Menu open={false} locale="fr" />);
    view.rerender(<Menu locale="fr" />);
    act(() => intersect([...view.container.querySelectorAll("[data-row]")]));
    await waitFor(() => expect(view.container.querySelectorAll("time")).toHaveLength(2));
    expect(format).toHaveBeenCalledTimes(2);
    expect(relative).toHaveBeenCalledTimes(1);
    expect(hooks.read).toHaveBeenCalledTimes(2);
  });

  it("updates relative labels at local midnight without rereading events and cancels on close", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 0, 1, 23, 59, 59));
    hooks.read.mockResolvedValue({ timestamp: new Date(2026, 0, 1, 12).getTime() });
    const view = render(<Menu ids={["a"]} />);
    await act(async () => {
      intersect([row(view.container, "a")]);
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(view.container.querySelector("time")?.textContent).toBe("сегодня");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(view.container.querySelector("time")?.textContent).toBe("вчера");
    expect(hooks.read).toHaveBeenCalledTimes(1);
    view.rerender(<Menu open={false} ids={["a"]} />);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not re-render date cells for no-op observer entries, repeated results, or closed-menu invalidations", async () => {
    const view = render(<Menu ids={["a"]} />);
    act(() => intersect([row(view.container, "a")]));
    await waitFor(() => expect(view.container.querySelector("time")).not.toBeNull());
    const format = vi.spyOn(Intl, "DateTimeFormat");
    act(() => intersect([row(view.container, "a")]));
    act(() => hooks.signal({ threadId: "a" }));
    await waitFor(() => expect(hooks.read).toHaveBeenCalledTimes(2));
    expect(format).not.toHaveBeenCalled();
    view.rerender(<Menu open={false} ids={["a"]} />);
    act(() => {
      for (let i = 0; i < 20; i++) hooks.signal({ threadId: "a" });
    });
    expect(hooks.read).toHaveBeenCalledTimes(2);
  });
  it.each([
    [new Date(2026, 0, 1, 0, 1), "сегодня"],
    [new Date(2025, 11, 31, 23, 59), "вчера"],
    [new Date(2025, 11, 30, 12), null],
  ])("formats local calendar dates across the year boundary: %s", async (date, relative) => {
    vi.spyOn(Date, "now").mockReturnValue(new Date(2026, 0, 1, 12).getTime());
    hooks.read.mockResolvedValue({ timestamp: date.getTime() });
    const view = render(<Menu ids={["a"]} />);
    act(() => intersect([row(view.container, "a")]));
    await waitFor(() => expect(view.container.querySelector("time")).not.toBeNull());
    const time = view.container.querySelector("time")!;
    expect(time.textContent).toBe(
      relative ??
        new Intl.DateTimeFormat("ru", {
          day: "numeric",
          month: "short",
          year: "numeric",
        }).format(date),
    );
    expect(time.dateTime).toBe(date.toISOString());
    expect(time.title).toContain(date.toISOString());
  });

  it("reads only intersecting rows of an open menu, reuses cache on hover/remount, and formats the exact event time", async () => {
    const view = render(<Menu open={false} />);
    expect(observed.size).toBe(0);
    expect(hooks.read).not.toHaveBeenCalled();
    view.rerender(<Menu />);
    expect(hooks.read).not.toHaveBeenCalled();
    act(() => intersect([row(view.container, "a")]));
    await waitFor(() => expect(view.container.querySelector("time")).not.toBeNull());
    expect(hooks.read.mock.calls).toEqual([[{ threadId: "a" }]]);
    const time = view.container.querySelector("time")!;
    expect(time.dateTime).toBe("2023-11-14T22:13:20.123Z");
    expect(time.textContent).toBe(
      new Intl.DateTimeFormat("ru", { day: "numeric", month: "short", year: "numeric" }).format(
        1700000000123,
      ),
    );
    expect(time.title).toBe(
      `${new Intl.DateTimeFormat("ru", { dateStyle: "full", timeStyle: "long" }).format(1700000000123)} (2023-11-14T22:13:20.123Z)`,
    );
    act(() => intersect([row(view.container, "a")]));
    view.rerender(<Menu ids={["b"]} />);
    view.rerender(<Menu />);
    act(() => intersect([row(view.container, "a")]));
    expect(hooks.read).toHaveBeenCalledTimes(1);
    view.rerender(<Menu open={false} />);
    act(() => hooks.signal({ threadId: "a" }));
    expect(hooks.read).toHaveBeenCalledTimes(1);
    view.rerender(<Menu />);
    act(() => intersect([row(view.container, "a")]));
    await waitFor(() => expect(hooks.read).toHaveBeenCalledTimes(2));
  });

  it("caps concurrency, drops no-longer-visible queued rows, and does not duplicate pending reads", async () => {
    const finish: Array<(value: { timestamp: number | null }) => void> = [];
    hooks.read.mockImplementation(() => new Promise((resolve) => finish.push(resolve)));
    const view = render(<Menu ids={["a", "b", "c", "d", "e", "f"]} />);
    act(() => intersect([...view.container.querySelectorAll("[data-row]")]));
    expect(hooks.read).toHaveBeenCalledTimes(2);
    act(() => intersect([...view.container.querySelectorAll("[data-row]")]));
    expect(hooks.read).toHaveBeenCalledTimes(2);
    act(() =>
      intersect(
        [
          row(view.container, "c"),
          row(view.container, "d"),
          row(view.container, "e"),
          row(view.container, "f"),
        ],
        false,
      ),
    );
    await act(async () => {
      finish.forEach((resolve) => resolve({ timestamp: null }));
    });
    expect(hooks.read).toHaveBeenCalledTimes(2);
    expect(view.container.querySelector("time")).toBeNull();
  });

  it("discards late responses after a realtime invalidation and retries failures only on reopen or change", async () => {
    let finish!: (value: { timestamp: number | null }) => void;
    hooks.read
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      )
      .mockResolvedValue({ timestamp: 1700000000123 });
    const view = render(<Menu ids={["a"]} />);
    act(() => intersect([row(view.container, "a")]));
    act(() => hooks.signal({ threadId: "a" }));
    await act(async () => {
      finish({ timestamp: 1 });
    });
    await waitFor(() =>
      expect(view.container.querySelector("time")?.dateTime).toBe("2023-11-14T22:13:20.123Z"),
    );
    hooks.read.mockRejectedValue(new Error("offline"));
    act(() => hooks.signal({ threadId: "a" }));
    await waitFor(() => expect(view.container.querySelector('[title="offline"]')).not.toBeNull());
    expect(view.container.querySelector("time")).toBeNull();
    const count = hooks.read.mock.calls.length;
    act(() => intersect([row(view.container, "a")]));
    expect(hooks.read).toHaveBeenCalledTimes(count);
    view.rerender(<Menu open={false} ids={["a"]} />);
    hooks.read.mockResolvedValue({ timestamp: null });
    view.rerender(<Menu ids={["a"]} />);
    act(() => intersect([row(view.container, "a")]));
    await waitFor(() => expect(hooks.read).toHaveBeenCalledTimes(count + 1));
    expect(view.container.querySelector("time")).toBeNull();
  });
});
