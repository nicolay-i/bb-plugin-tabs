// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PinnedReorderList } from "./pinned-reorder-list";

afterEach(cleanup);

const tabs = ["A", "B", "C"].map((title) => ({ threadId: title, title, projectName: "P" }));

function renderList() {
  const onMove = vi.fn(() => Promise.resolve());
  render(<PinnedReorderList tabs={tabs} onMove={onMove} />);
  // Rows are 40px tall, stacked from y=0.
  document.querySelectorAll("li").forEach((row, index) => {
    row.getBoundingClientRect = () => ({ top: index * 40, height: 40 }) as DOMRect;
  });
  const handle = (title: string) => {
    const element = screen.getByRole("button", { name: `Move “${title}”` });
    element.setPointerCapture = () => {};
    return element;
  };
  return { onMove, handle };
}

describe("Pinned reorder list", () => {
  it("drops a dragged row after the row it passed", () => {
    const { onMove, handle } = renderList();
    fireEvent.pointerDown(handle("A"), { button: 0, pointerId: 1, clientY: 20 });
    fireEvent.pointerMove(handle("A"), { pointerId: 1, clientY: 105 });
    fireEvent.pointerUp(handle("A"), { pointerId: 1, clientY: 105 });
    expect(onMove).toHaveBeenCalledWith("A", "C", "after");
    expect([...document.querySelectorAll("li")].map((row) => row.dataset.threadId)).toEqual([
      "B",
      "C",
      "A",
    ]);
  });

  it("does not save a drag that stays in place or is cancelled", () => {
    const { onMove, handle } = renderList();
    fireEvent.pointerDown(handle("B"), { button: 0, pointerId: 1, clientY: 60 });
    fireEvent.pointerMove(handle("B"), { pointerId: 1, clientY: 70 });
    fireEvent.pointerUp(handle("B"), { pointerId: 1, clientY: 70 });
    fireEvent.pointerDown(handle("B"), { button: 0, pointerId: 2, clientY: 60 });
    fireEvent.pointerMove(handle("B"), { pointerId: 2, clientY: 0 });
    fireEvent.pointerCancel(handle("B"), { pointerId: 2 });
    expect(onMove).not.toHaveBeenCalled();
  });

  it("moves one step with arrow keys and ignores the list edge", () => {
    const { onMove, handle } = renderList();
    fireEvent.keyDown(handle("A"), { key: "ArrowUp" });
    expect(onMove).not.toHaveBeenCalled();
    fireEvent.keyDown(handle("C"), { key: "ArrowUp" });
    expect(onMove).toHaveBeenCalledWith("C", "B", "before");
  });
});
