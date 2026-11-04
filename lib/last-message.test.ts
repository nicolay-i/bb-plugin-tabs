import { describe, expect, it, vi } from "vitest";
import { createFakeSdk } from "@get-bb/plugin-sdk/testing";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { createLastMessageReader, isMessage, readLastMessage } from "./last-message";

type List = BbPluginApi["sdk"]["threads"]["events"]["list"];
type Event = Awaited<ReturnType<List>>[number];
const base = {
  id: "e",
  threadId: "t",
  scope: { kind: "thread" } as const,
  seq: 10,
  createdAt: 1700000000123,
};
const user: Extract<Event, { type: "item/started" }> = {
  ...base,
  type: "item/started",
  data: { providerThreadId: "p", item: { id: "user", type: "userMessage", content: [] } },
};
const assistant: Extract<Event, { type: "item/completed" }> = {
  ...base,
  type: "item/completed",
  data: { providerThreadId: "p", item: { id: "answer", type: "agentMessage", text: "Done" } },
};
const error: Event = { ...base, type: "system/error", data: { message: "Failed" } };
const fake = (list: List) =>
  createFakeSdk({ pluginId: "tabs", overrides: { threads: { events: { list } } } }).sdk;

describe("last message event time", () => {
  it("coalesces concurrent reads and reuses unchanged snapshots across clients", async () => {
    let finish!: (events: Event[]) => void;
    const list = vi.fn<List>(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const changed = vi.fn();
    const reader = createLastMessageReader(fake(list), changed);
    reader.invalidate("not-requested", 100);
    expect(changed).not.toHaveBeenCalled();
    const first = reader.read("t");
    const second = reader.read("t");
    expect(first).toBe(second);
    finish([user]);
    expect(await first).toBe(user.createdAt);
    expect(await reader.read("t")).toBe(user.createdAt);
    expect(list).toHaveBeenCalledTimes(1);
    reader.invalidate("t", user.seq);
    expect(changed).not.toHaveBeenCalled();
  });

  it("examines only the new sequence interval during streaming, coalesces dirty bursts, and advances empty intervals", async () => {
    const list = vi
      .fn<List>()
      .mockResolvedValueOnce([user])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ ...assistant, seq: 24, createdAt: 2000 }]);
    const changed = vi.fn();
    const reader = createLastMessageReader(fake(list), changed);
    await reader.read("t");
    reader.invalidate("t", 20);
    reader.invalidate("t", 19);
    reader.invalidate("t", 22);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(await reader.read("t")).toBe(user.createdAt);
    expect(list.mock.calls[1]?.[0]).toMatchObject({ afterSeq: "10", beforeSeq: "23" });
    reader.invalidate("t", 24);
    expect(await reader.read("t")).toBe(2000);
    expect(list.mock.calls[2]?.[0]).toMatchObject({ afterSeq: "22", beforeSeq: "25" });
    expect(list).toHaveBeenCalledTimes(3);
  });

  it("retains invalidations received during a pending read and retries failures on the next event", async () => {
    let finish!: (events: Event[]) => void;
    const list = vi
      .fn<List>()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      )
      .mockResolvedValueOnce([assistant])
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce([]);
    const changed = vi.fn();
    const reader = createLastMessageReader(fake(list), changed);
    const pending = reader.read("t");
    reader.invalidate("t", 20);
    reader.invalidate("t", 21);
    expect(changed).toHaveBeenCalledTimes(1);
    finish([{ ...user, seq: 5 }]);
    await pending;
    await reader.read("t");
    expect(list).toHaveBeenCalledTimes(2);
    reader.invalidate("t", 30);
    await expect(reader.read("t")).rejects.toThrow("offline");
    reader.invalidate("t", 31);
    expect(changed).toHaveBeenCalledTimes(3);
    expect(await reader.read("t")).toBe(assistant.createdAt);
  });
  it("counts user input and completed assistant text, not streaming, tools, errors or cancellation", () => {
    expect(isMessage(user)).toBe(true);
    expect(isMessage(assistant)).toBe(true);
    expect(isMessage({ ...assistant, type: "item/started" })).toBe(false);
    expect(
      isMessage({
        ...assistant,
        data: { providerThreadId: "p", item: { id: "empty", type: "agentMessage", text: "" } },
      }),
    ).toBe(false);
    expect(isMessage(error)).toBe(false);
    expect(
      isMessage({ ...base, type: "system/thread/interrupted", data: { reason: "manual-stop" } }),
    ).toBe(false);
    expect(
      isMessage({
        ...base,
        type: "item/completed",
        data: {
          providerThreadId: "p",
          item: { id: "reason", type: "reasoning", summary: [], content: [] },
        },
      }),
    ).toBe(false);
  });

  it("uses the last matching event's exact timestamp, never thread metadata", async () => {
    const list = vi.fn(async () => [error, assistant, { ...user, createdAt: 1 }]);
    expect(await readLastMessage(fake(list), "t")).toBe(base.createdAt);
    expect(list).toHaveBeenCalledWith({
      threadId: "t",
      types: ["item/started", "item/completed"],
      order: "desc",
      limit: "100",
    });
  });

  it("paginates backwards, stops at 500 filtered events, and leaves absent dates blank", async () => {
    const page = Array.from({ length: 100 }, (_, i) => ({ ...error, seq: 200 - i }));
    const list = vi.fn<List>().mockResolvedValueOnce(page).mockResolvedValueOnce([user]);
    expect(await readLastMessage(fake(list), "t")).toBe(user.createdAt);
    expect(list.mock.calls[1]?.[0].beforeSeq).toBe("101");
    list.mockReset().mockResolvedValue(page);
    expect(await readLastMessage(fake(list), "t")).toBeNull();
    expect(list).toHaveBeenCalledTimes(5);
    list.mockReset().mockResolvedValue([]);
    expect(await readLastMessage(fake(list), "empty")).toBeNull();
  });

  it("propagates event read failures instead of substituting another date", async () => {
    await expect(
      readLastMessage(
        fake(async () => {
          throw new Error("offline");
        }),
        "t",
      ),
    ).rejects.toThrow("offline");
  });
});
