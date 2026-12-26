// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PinnedReorderList } from "./pinned-reorder-list";

afterEach(cleanup);

const tabs = ["A", "B", "C"].map((title) => ({ threadId: title, title, projectName: "P" }));

function renderList(onMove = vi.fn((..._args: unknown[]) => Promise.resolve())) {
  render(<PinnedReorderList tabs={tabs} onMove={onMove} />);
  // Rows are 40px tall, stacked from y=0 in their current DOM order.
  document.querySelectorAll("li").forEach((row) => {
    row.getBoundingClientRect = () =>
      ({ top: [...document.querySelectorAll("li")].indexOf(row) * 40, height: 40 }) as DOMRect;
  });
  const handle = (title: string) => {
    const element = screen.getByRole("button", { name: `Move “${title}”` });
    element.setPointerCapture = () => {};
    return element;
  };
  return { onMove, handle };
}

describe("Pinned reorder list", () => {
  it("drops a dragged row after the row it passed", async () => {
    const { onMove, handle } = renderList();
    fireEvent.pointerDown(handle("A"), { button: 0, pointerId: 1, clientY: 20 });
    fireEvent.pointerMove(handle("A"), { pointerId: 1, clientY: 105 });
    fireEvent.pointerUp(handle("A"), { pointerId: 1, clientY: 105 });
    expect([...document.querySelectorAll("li")].map((row) => row.dataset.threadId)).toEqual([
      "B",
      "C",
      "A",
    ]);
    await act(async () => {});
    expect(onMove).toHaveBeenCalledWith("A", "C", "after");
  });

  it("does not save a drag that stays in place or is cancelled", async () => {
    const { onMove, handle } = renderList();
    fireEvent.pointerDown(handle("B"), { button: 0, pointerId: 1, clientY: 60 });
    fireEvent.pointerMove(handle("B"), { pointerId: 1, clientY: 70 });
    fireEvent.pointerUp(handle("B"), { pointerId: 1, clientY: 70 });
    fireEvent.pointerDown(handle("B"), { button: 0, pointerId: 2, clientY: 60 });
    fireEvent.pointerMove(handle("B"), { pointerId: 2, clientY: 0 });
    fireEvent.pointerCancel(handle("B"), { pointerId: 2 });
    await act(async () => {});
    expect(onMove).not.toHaveBeenCalled();
  });

  it("accepts the next drag while the previous move is still saving, and saves in order", async () => {
    const saves: { args: unknown[]; resolve: () => void }[] = [];
    const onMove = vi.fn(
      (...args: unknown[]) => new Promise<void>((resolve) => saves.push({ args, resolve })),
    );
    const { handle } = renderList(onMove);
    fireEvent.pointerDown(handle("A"), { button: 0, pointerId: 1, clientY: 20 });
    fireEvent.pointerMove(handle("A"), { pointerId: 1, clientY: 105 });
    fireEvent.pointerUp(handle("A"), { pointerId: 1, clientY: 105 });
    // Optimistic order is now B, C, A; drag C to the top before A is saved.
    fireEvent.pointerDown(handle("C"), { button: 0, pointerId: 2, clientY: 60 });
    fireEvent.pointerMove(handle("C"), { pointerId: 2, clientY: 0 });
    fireEvent.pointerUp(handle("C"), { pointerId: 2, clientY: 0 });
    expect([...document.querySelectorAll("li")].map((row) => row.dataset.threadId)).toEqual([
      "C",
      "B",
      "A",
    ]);
    await act(async () => {});
    expect(onMove).toHaveBeenCalledTimes(1);
    await act(async () => saves[0]!.resolve());
    expect(onMove).toHaveBeenLastCalledWith("C", "B", "before");
    await act(async () => saves[1]!.resolve());
  });

  it("moves one step with arrow keys and ignores the list edge", async () => {
    const { onMove, handle } = renderList();
    fireEvent.keyDown(handle("A"), { key: "ArrowUp" });
    await act(async () => {});
    expect(onMove).not.toHaveBeenCalled();
    fireEvent.keyDown(handle("C"), { key: "ArrowUp" });
    await act(async () => {});
    expect(onMove).toHaveBeenCalledWith("C", "B", "before");
  });
});
