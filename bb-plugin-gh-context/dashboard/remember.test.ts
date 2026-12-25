// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";

import { rememberedSort, rememberSort } from "./remember";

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

const ISSUE_SORTS = ["opened", "activity", "author"] as const;
const FALLBACK = { sort: "opened", direction: "asc" } as const;

describe("rememberedSort", () => {
  it("falls back before anything is picked", () => {
    expect(rememberedSort("list:issue", ISSUE_SORTS, FALLBACK)).toEqual(FALLBACK);
  });

  it("returns the sort last picked on that list, and only that list", () => {
    rememberSort("list:issue", { sort: "activity", direction: "desc" });
    expect(rememberedSort("list:issue", ISSUE_SORTS, FALLBACK)).toEqual({ sort: "activity", direction: "desc" });
    expect(rememberedSort("list:pull", ISSUE_SORTS, FALLBACK)).toEqual(FALLBACK);
  });

  it("keeps only the sort, not whatever else the query held", () => {
    rememberSort("list:issue", { sort: "author", direction: "asc", author: "octocat" } as never);
    expect(JSON.parse(window.localStorage.getItem("gh-context:dashboard:sort:list:issue")!)).toEqual({ sort: "author", direction: "asc" });
  });

  it("ignores a sort the list no longer offers, or a broken value", () => {
    rememberSort("list:issue", { sort: "size", direction: "desc" });
    expect(rememberedSort("list:issue", ISSUE_SORTS, FALLBACK)).toEqual(FALLBACK);
    window.localStorage.setItem("gh-context:dashboard:sort:list:issue", "{not json");
    expect(rememberedSort("list:issue", ISSUE_SORTS, FALLBACK)).toEqual(FALLBACK);
  });
});
