import type { BbPluginApi } from "@get-bb/plugin-sdk";

type Sdk = BbPluginApi["sdk"];
type Event = Awaited<ReturnType<Sdk["threads"]["events"]["list"]>>[number];

export function isMessage(event: Event): boolean {
  if (event.type !== "item/started" && event.type !== "item/completed") return false;
  const item = event.data.item;
  return (
    item.type === "userMessage" ||
    (event.type === "item/completed" && item.type === "agentMessage" && item.text.length > 0)
  );
}

type Snapshot = { timestamp: number | null; sequence?: number };

async function readSnapshot(
  sdk: Sdk,
  threadId: string,
  previous?: Snapshot,
  throughSequence?: number,
): Promise<Snapshot> {
  let beforeSeq = throughSequence === undefined ? undefined : String(throughSequence + 1);
  let sequence = throughSequence ?? previous?.sequence;
  // ponytail: cap tool-heavy histories at 500 item events; unknown stays blank.
  for (let page = 0; page < 5; page++) {
    const events = await sdk.threads.events.list({
      threadId,
      types: ["item/started", "item/completed"],
      order: "desc",
      limit: "100",
      ...(previous?.sequence === undefined ? {} : { afterSeq: String(previous.sequence) }),
      ...(beforeSeq === undefined ? {} : { beforeSeq }),
    });
    if (page === 0 && events[0]) sequence = Math.max(sequence ?? 0, events[0].seq);
    const message = events.find(isMessage);
    if (message)
      return { timestamp: Number.isFinite(message.createdAt) ? message.createdAt : null, sequence };
    if (events.length < 100) return { timestamp: previous?.timestamp ?? null, sequence };
    beforeSeq = String(events[events.length - 1]!.seq);
  }
  // The interval was not fully examined: do not claim that the old message is still last.
  return { timestamp: null, sequence };
}

export async function readLastMessage(sdk: Sdk, threadId: string): Promise<number | null> {
  return (await readSnapshot(sdk, threadId)).timestamp;
}

/** Cache only explicitly requested chats, never index all thread histories. */
export function createLastMessageReader(sdk: Sdk, changed: (threadId: string) => void) {
  type Entry = {
    snapshot?: Snapshot;
    throughSequence?: number;
    dirty: boolean;
    failed: boolean;
    pending?: Promise<number | null>;
  };
  const entries = new Map<string, Entry>();
  return {
    invalidate(threadId: string, sequence?: number) {
      const entry = entries.get(threadId);
      if (!entry) return;
      if (
        sequence !== undefined &&
        entry.snapshot?.sequence !== undefined &&
        sequence <= entry.snapshot.sequence
      )
        return;
      entry.throughSequence =
        sequence === undefined ? undefined : Math.max(entry.throughSequence ?? 0, sequence);
      const notify = !entry.dirty || entry.failed;
      entry.dirty = true;
      if (notify) changed(threadId);
    },
    read(threadId: string): Promise<number | null> {
      let entry = entries.get(threadId);
      if (!entry) {
        if (entries.size >= 512) {
          const evict = [...entries].find(([, value]) => !value.pending);
          if (!evict) return Promise.reject(new Error("Too many simultaneous message date reads"));
          entries.delete(evict[0]);
        }
        entry = { dirty: true, failed: false };
        entries.set(threadId, entry);
      }
      if (entry.pending) return entry.pending;
      if (!entry.dirty && entry.snapshot) return Promise.resolve(entry.snapshot.timestamp);
      entry.dirty = false;
      entry.failed = false;
      const current = entry;
      current.pending = readSnapshot(sdk, threadId, current.snapshot, current.throughSequence)
        .then(
          (snapshot) => {
            current.snapshot = snapshot;
            return snapshot.timestamp;
          },
          (cause: unknown) => {
            current.dirty = true;
            current.failed = true;
            throw cause;
          },
        )
        .finally(() => {
          current.pending = undefined;
        });
      return current.pending;
    },
  };
}
