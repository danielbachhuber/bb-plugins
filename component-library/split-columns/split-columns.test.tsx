// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { SplitColumns } from "./split-columns";

// Node's own `localStorage` global hides jsdom's, so each test gets one in memory.
function memoryStorage(): Storage {
  const items = new Map<string, string>();
  return {
    get length() {
      return items.size;
    },
    clear: () => items.clear(),
    getItem: (key) => items.get(key) ?? null,
    key: (index) => [...items.keys()][index] ?? null,
    removeItem: (key) => void items.delete(key),
    setItem: (key, value) => void items.set(key, String(value)),
  };
}

beforeEach(() => {
  Object.defineProperty(window, "localStorage", { value: memoryStorage(), configurable: true });
});
afterEach(cleanup);

describe("SplitColumns", () => {
  it("draws a handle between the columns at the default share", () => {
    render(<SplitColumns left={<p>Left</p>} right={<p>Right</p>} />);
    expect(screen.getByText("Left")).toBeInTheDocument();
    expect(screen.getByText("Right")).toBeInTheDocument();
    expect(screen.getByRole("separator", { name: "Resize columns" })).toHaveAttribute("aria-valuenow", "60");
  });

  it("gives one column the whole width, with no handle, when the other is empty", () => {
    render(<SplitColumns left={<p>Left</p>} right={null} />);
    expect(screen.getByText("Left")).toBeInTheDocument();
    expect(screen.queryByRole("separator")).toBeNull();
  });

  it("moves with the arrow keys and keeps the share for the next open", () => {
    const { unmount } = render(<SplitColumns storageKey="test:split" left={<p>Left</p>} right={<p>Right</p>} />);
    const handle = screen.getByRole("separator");
    fireEvent.keyDown(handle, { key: "ArrowRight", shiftKey: true });
    expect(handle).toHaveAttribute("aria-valuenow", "70");
    unmount();
    render(<SplitColumns storageKey="test:split" left={<p>Left</p>} right={<p>Right</p>} />);
    expect(screen.getByRole("separator")).toHaveAttribute("aria-valuenow", "70");
  });

  it("stops at a quarter of the width on either side, and resets on double-click", () => {
    render(<SplitColumns left={<p>Left</p>} right={<p>Right</p>} />);
    const handle = screen.getByRole("separator");
    fireEvent.keyDown(handle, { key: "End" });
    fireEvent.keyDown(handle, { key: "ArrowRight" });
    expect(handle).toHaveAttribute("aria-valuenow", "75");
    fireEvent.doubleClick(handle);
    expect(handle).toHaveAttribute("aria-valuenow", "60");
  });
});
