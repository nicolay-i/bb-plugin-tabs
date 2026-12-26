import { useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import { Icon } from "./ui/icon";
import { translate, type PluginLocale } from "../lib/plugin-locale";
import type { TabMovePosition } from "../lib/tabs-model";

export interface PinnedReorderItem {
  threadId: string;
  title: string;
  projectName: string;
}

interface Drag {
  from: number;
  to: number;
  dy: number;
}

/**
 * Touch reorder mode for pinned tabs: only the handle drags, so scrolling and
 * stray taps on rows never change the order. Each drop saves at once.
 */
export function PinnedReorderList({
  tabs,
  onMove,
  locale = "en",
}: {
  tabs: readonly PinnedReorderItem[];
  onMove: (
    sourceThreadId: string,
    targetThreadId: string,
    position: TabMovePosition,
  ) => Promise<unknown>;
  locale?: PluginLocale;
}) {
  const rowsRef = useRef<HTMLLIElement[]>([]);
  // Gesture lives in a ref: touch moves can arrive before React re-renders the drag state.
  const gestureRef = useRef<(Drag & { startY: number; mids: number[]; height: number }) | null>(
    null,
  );
  // Moves are addressed by neighbour, so they must reach the server in drop order.
  const savesRef = useRef<{ chain: Promise<unknown>; count: number }>({
    chain: Promise.resolve(),
    count: 0,
  });
  const focusRef = useRef<string | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  // Holds the dropped order until every queued move is saved, so rows do not snap back.
  const [pending, setPending] = useState<readonly PinnedReorderItem[] | null>(null);
  const items = pending ?? tabs;

  useLayoutEffect(() => {
    const threadId = focusRef.current;
    if (threadId === null) return;
    focusRef.current = null;
    rowsRef.current
      .find((row) => row?.dataset.threadId === threadId)
      ?.querySelector("button")
      ?.focus();
  });

  const commit = (from: number, to: number) => {
    const source = items[from];
    const target = items[to];
    if (source === undefined || target === undefined || from === to) return;
    const next = items.filter((_, index) => index !== from);
    next.splice(to, 0, source);
    setPending(next);
    const saves = savesRef.current;
    saves.count += 1;
    saves.chain = saves.chain
      .then(() => onMove(source.threadId, target.threadId, to > from ? "after" : "before"))
      .catch(() => undefined)
      .finally(() => {
        saves.count -= 1;
        if (saves.count === 0) setPending(null);
      });
  };

  const startDrag = (index: number, event: PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    const rects = rowsRef.current.slice(0, items.length).map((row) => row.getBoundingClientRect());
    gestureRef.current = {
      from: index,
      to: index,
      dy: 0,
      startY: event.clientY,
      mids: rects.map((rect) => rect.top + rect.height / 2),
      height: rects[index]?.height ?? 0,
    };
    setDrag({ from: index, to: index, dy: 0 });
  };

  const moveDrag = (event: PointerEvent<HTMLButtonElement>) => {
    const gesture = gestureRef.current;
    if (gesture === null) return;
    const { from } = gesture;
    gesture.dy = event.clientY - gesture.startY;
    const center = (gesture.mids[from] ?? 0) + gesture.dy;
    gesture.to = gesture.mids.filter((mid, index) => index !== from && mid < center).length;
    setDrag({ from, to: gesture.to, dy: gesture.dy });
  };

  const endDrag = (save: boolean) => {
    const gesture = gestureRef.current;
    gestureRef.current = null;
    setDrag(null);
    if (gesture !== null && save) commit(gesture.from, gesture.to);
  };

  const shiftOf = (index: number) => {
    if (drag === null) return 0;
    if (index === drag.from) return drag.dy;
    const height = gestureRef.current?.height ?? 0;
    if (drag.from < index && index <= drag.to) return -height;
    if (drag.to <= index && index < drag.from) return height;
    return 0;
  };

  return (
    <ol className="bb-chat-tabs-reorder-list" data-dragging={drag === null ? undefined : "true"}>
      {items.map((tab, index) => (
        <li
          key={tab.threadId}
          ref={(row) => {
            if (row !== null) rowsRef.current[index] = row;
          }}
          className="bb-chat-tabs-reorder-row"
          data-thread-id={tab.threadId}
          data-dragged={drag?.from === index ? "true" : undefined}
          style={drag === null ? undefined : { transform: `translateY(${shiftOf(index)}px)` }}
        >
          <button
            type="button"
            className="bb-chat-tabs-reorder-handle"
            aria-label={translate(locale, "Move “{title}”", { title: tab.title })}
            onPointerDown={(event) => startDrag(index, event)}
            onPointerMove={moveDrag}
            onPointerUp={() => endDrag(true)}
            onPointerCancel={() => endDrag(false)}
            onKeyDown={(event) => {
              const step = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0;
              if (step === 0) return;
              const to = index + step;
              // The menu would otherwise move focus to the next item instead.
              event.preventDefault();
              event.stopPropagation();
              if (to < 0 || to >= items.length) return;
              focusRef.current = tab.threadId;
              commit(index, to);
            }}
          >
            <Icon name="DragDropVertical" aria-hidden />
          </button>
          <span className="bb-chat-tabs-list-menu-copy">
            <span className="bb-chat-tabs-list-menu-title">{tab.title}</span>
            <span className="bb-chat-tabs-list-menu-meta">
              <span className="bb-chat-tabs-list-menu-project">{tab.projectName}</span>
            </span>
          </span>
        </li>
      ))}
    </ol>
  );
}
