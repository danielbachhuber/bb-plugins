import { describe, expect, it } from "vitest";
import { wordDiff, type Segment } from "./words";

const marked = (lines: Segment[][]) =>
  lines.map((line) => line.filter((s) => s.changed).map((s) => s.text));

describe("wordDiff", () => {
  it("marks the words that changed on each side", () => {
    const diff = wordDiff(
      ["Once a widget has dozens of parts, nobody reads the whole manual."],
      ["As a widget grows to dozens of parts, it becomes hard to read the entire manual."],
    );
    expect(marked(diff.before)).toEqual([["Once", "has", "nobody reads", "whole"]]);
    expect(marked(diff.after)).toEqual([["As", "grows to ", "it becomes hard to read ", "entire"]]);
  });

  it("keeps every character of each line", () => {
    const before = ["const gear = 1;", "  return gear.teeth * ratio;"];
    const after = ["  return gear.teethCount * ratio;"];
    const diff = wordDiff(before, after);
    expect(diff.before.map((line) => line.map((s) => s.text).join(""))).toEqual(before);
    expect(diff.after.map((line) => line.map((s) => s.text).join(""))).toEqual(after);
    expect(marked(diff.after)).toEqual([["teethCount"]]);
  });

  it("marks nothing when the suggestion is a rewrite", () => {
    const diff = wordDiff(["const a = 1;"], ["export default widget;"]);
    expect(marked(diff.before)).toEqual([[]]);
    expect(marked(diff.after)).toEqual([[]]);
  });

  it("handles an empty suggestion", () => {
    expect(wordDiff(["const a = 1;"], [])).toEqual({
      before: [[{ text: "const a = 1;", changed: false }]],
      after: [],
    });
  });
});
