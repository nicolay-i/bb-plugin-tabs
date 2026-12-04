export interface PluginPageAddress {
  pluginId: string;
  path: string;
  subPath?: string;
}

export const MAX_PAGE_ADDRESS_LENGTH = 1024;
export const PAGE_OPEN_REQUEST = "bb-chat-tabs:page-open:v1";
export const PAGE_OPEN_ACK = "bb-chat-tabs:page-opened:v1";

const PAGE_PATH = /^\/plugins\/([A-Za-z0-9_-]+)\/([A-Za-z0-9_-]+)(?:\/([A-Za-z0-9._~/-]+))?$/;

export function pluginPagePath({ pluginId, path, subPath }: PluginPageAddress): string {
  return `/plugins/${pluginId}/${path}${subPath === undefined ? "" : `/${subPath}`}`;
}

/** Test the raw input: URL parsing would normalize dot segments before validation. */
export function parsePluginPageAddress(input: unknown, origin?: string): PluginPageAddress | null {
  if (typeof input !== "string" || input.length > MAX_PAGE_ADDRESS_LENGTH) return null;
  const raw =
    origin && /^https?:\/\//.test(origin) && input.startsWith(`${origin}/`)
      ? input.slice(origin.length)
      : input;
  const match = PAGE_PATH.exec(raw);
  if (match === null || match[0] !== raw) return null;
  const [, pluginId, path, subPath] = match;
  if (!pluginId || !path || subPath?.split("/").some((x) => !x || x === "." || x.includes(".."))) {
    return null;
  }
  return { pluginId, path, ...(subPath === undefined ? {} : { subPath }) };
}

export async function requestPluginPage(
  target: EventTarget,
  page: PluginPageAddress,
  listInstalled: () => Promise<{ plugins: readonly { id: string }[] }>,
  signal?: AbortSignal,
): Promise<"accepted" | "not-installed" | "unsupported" | "cancelled"> {
  const address = parsePluginPageAddress(pluginPagePath(page));
  if (
    address === null ||
    address.pluginId !== page.pluginId ||
    address.path !== page.path ||
    address.subPath !== page.subPath
  ) {
    throw new Error("Invalid plugin page address.");
  }
  if (signal?.aborted) return "cancelled";
  const { plugins } = await listInstalled();
  if (signal?.aborted) return "cancelled";
  if (!plugins.some(({ id }) => id === address.pluginId)) return "not-installed";
  const requestId = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  return new Promise((resolve) => {
    const finish = (result: "accepted" | "unsupported" | "cancelled") => {
      clearTimeout(timer);
      target.removeEventListener(PAGE_OPEN_ACK, acknowledge);
      signal?.removeEventListener("abort", cancel);
      resolve(result);
    };
    const acknowledge = (event: Event) => {
      const detail = (event as CustomEvent<unknown>).detail;
      if (
        typeof detail === "object" &&
        detail !== null &&
        "requestId" in detail &&
        detail.requestId === requestId &&
        "pluginId" in detail &&
        detail.pluginId === address.pluginId
      ) {
        finish("accepted");
      }
    };
    const cancel = () => finish("cancelled");
    const timer = setTimeout(() => finish("unsupported"), 1000);
    target.addEventListener(PAGE_OPEN_ACK, acknowledge);
    signal?.addEventListener("abort", cancel, { once: true });
    target.dispatchEvent(new CustomEvent(PAGE_OPEN_REQUEST, { detail: { requestId, ...address } }));
  });
}
