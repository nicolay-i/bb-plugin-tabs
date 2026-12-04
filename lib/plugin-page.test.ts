import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PAGE_OPEN_ACK,
  PAGE_OPEN_REQUEST,
  parsePluginPageAddress,
  pluginPagePath,
  requestPluginPage,
} from "./plugin-page";

const origin = "https://bb.example.test";
const page = { pluginId: "coordinator", path: "board", subPath: "card/thr_12~1.md" };
const installed = async () => ({ plugins: [{ id: page.pluginId }] });

afterEach(() => vi.useRealTimers());

describe("plugin page addresses", () => {
  it("normalizes the exact same origin and leaves a valid stored path", () => {
    const path = pluginPagePath(page);
    expect(parsePluginPageAddress(path, origin)).toEqual(page);
    expect(parsePluginPageAddress(origin + path, origin)).toEqual(page);
    expect(parsePluginPageAddress("/plugins/coordinator/board")).toEqual({
      pluginId: "coordinator",
      path: "board",
    });
  });

  it.each([
    "//bb.example.test/plugins/coordinator/board",
    "http://bb.example.test/plugins/coordinator/board",
    "https://bb.example.test.evil/plugins/coordinator/board",
    "https://bb.example.test:443/plugins/coordinator/board",
    "https://user@bb.example.test/plugins/coordinator/board",
    "javascript:/plugins/coordinator/board",
    "/plugins/coordinator/board?x=1",
    "/plugins/coordinator/board#hash",
    "/plugins/coordinator/board\n",
    "/plugins/coordinator/board/",
    "/plugins/coordinator//board",
    "/plugins/coordinator/board/a//b",
    "/plugins/coordinator/board/./b",
    "/plugins/coordinator/board/../b",
    "/plugins/coordinator/board/a..b",
    "/plugins/coordinator/board/%2e%2e/b",
    "/plugins/coordinator/board/a%2fb",
    "/plugins/coordinator/board/a\\b",
    "/plugins/coordinator/board/страница",
    `/plugins/coordinator/board/${"x".repeat(1024)}`,
  ])("rejects %s without normalizing it", (address) => {
    expect(parsePluginPageAddress(address, origin)).toBeNull();
  });
});

describe("page open protocol", () => {
  it("requires a fresh installed-plugin match and does not broadcast on lookup failure", async () => {
    const target = new EventTarget();
    const request = vi.fn();
    target.addEventListener(PAGE_OPEN_REQUEST, request);
    await expect(requestPluginPage(target, page, async () => ({ plugins: [] }))).resolves.toBe(
      "not-installed",
    );
    await expect(
      requestPluginPage(target, page, () => Promise.reject(new Error("offline"))),
    ).rejects.toThrow("offline");
    await expect(
      requestPluginPage(target, { ...page, pluginId: "other/path" }, installed),
    ).rejects.toThrow("Invalid plugin page address");
    expect(request).not.toHaveBeenCalled();
  });

  it("matches the request id and owner, including a synchronous acknowledgement", async () => {
    const target = new EventTarget();
    target.addEventListener(PAGE_OPEN_REQUEST, (event) => {
      const detail = (event as CustomEvent<unknown>).detail;
      expect(detail).toEqual({ requestId: expect.stringMatching(/^[0-9a-f]{32}$/), ...page });
      const { requestId } = detail as { requestId: string };
      target.dispatchEvent(
        new CustomEvent(PAGE_OPEN_ACK, { detail: { requestId, pluginId: page.pluginId } }),
      );
    });
    await expect(requestPluginPage(target, page, installed)).resolves.toBe("accepted");
  });

  it("ignores unrelated replies and times out", async () => {
    vi.useFakeTimers();
    const target = new EventTarget();
    target.addEventListener(PAGE_OPEN_REQUEST, (event) => {
      const { requestId } = (event as CustomEvent<{ requestId: string }>).detail;
      target.dispatchEvent(
        new CustomEvent(PAGE_OPEN_ACK, { detail: { requestId, pluginId: "other" } }),
      );
      target.dispatchEvent(
        new CustomEvent(PAGE_OPEN_ACK, { detail: { requestId: "other", pluginId: page.pluginId } }),
      );
    });
    const result = requestPluginPage(target, page, installed);
    await vi.advanceTimersByTimeAsync(1000);
    await expect(result).resolves.toBe("unsupported");
  });

  it("does not send after cancellation during the installed-plugin check", async () => {
    const target = new EventTarget();
    const request = vi.fn();
    const controller = new AbortController();
    target.addEventListener(PAGE_OPEN_REQUEST, request);
    const result = requestPluginPage(target, page, installed, controller.signal);
    controller.abort();
    await expect(result).resolves.toBe("cancelled");
    expect(request).not.toHaveBeenCalled();
  });
});
