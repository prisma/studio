import { describe, expect, it } from "vitest";

import {
  hasLineBreak,
  normalizeLineBreaks,
  restoreLineBreaks,
} from "./line-breaks";

describe("hasLineBreak", () => {
  it.each([
    ["a\nb", true],
    ["a\r\nb", true],
    ["a\rb", true],
    ["\n", true],
    ["one line", false],
    ["", false],
  ])("%j -> %s", (value, expected) => {
    expect(hasLineBreak(value)).toBe(expected);
  });
});

describe("normalizeLineBreaks", () => {
  it("writes every line break as LF, as a textarea reports it", () => {
    expect(normalizeLineBreaks("a\r\nb\rc\nd")).toBe("a\nb\nc\nd");
  });
});

describe("restoreLineBreaks", () => {
  it("returns the draft as is when the original has only LF line breaks", () => {
    expect(restoreLineBreaks("a\nb", "a\nb\nc")).toBe("a\nb\nc");
  });

  it("keeps CRLF line breaks when only the last word changes", () => {
    expect(
      restoreLineBreaks("Alpha\r\nBeta\r\nGamma", "Alpha\nBeta\nDelta"),
    ).toBe("Alpha\r\nBeta\r\nDelta");
  });

  it("keeps CRLF line breaks when the first word changes", () => {
    expect(restoreLineBreaks("Alpha\r\nBeta", "Omega\nBeta")).toBe(
      "Omega\r\nBeta",
    );
  });

  it("writes a new line break in the original's style", () => {
    expect(restoreLineBreaks("a\r\nb", "a\nb\nc")).toBe("a\r\nb\r\nc");
    expect(restoreLineBreaks("a\rb", "a\nnew\nb")).toBe("a\rnew\rb");
  });

  it("keeps each untouched line break exactly when the original mixes styles", () => {
    // Only the middle line was edited; the CRLF before it and the LF after
    // it are untouched.
    expect(restoreLineBreaks("one\r\ntwo\nthree", "one\nTWO\nthree")).toBe(
      "one\r\nTWO\nthree",
    );
  });

  it("uses LF for a new line break when the original mixes styles", () => {
    expect(restoreLineBreaks("one\r\ntwo\nthree", "one\ntwo\nnew\nthree")).toBe(
      "one\r\ntwo\nnew\nthree",
    );
  });

  it("keeps leading and trailing CRLF line breaks", () => {
    expect(restoreLineBreaks("\r\nmiddle\r\n", "\nmiddle!\n")).toBe(
      "\r\nmiddle!\r\n",
    );
  });

  it("drops only the line break the user removed", () => {
    expect(restoreLineBreaks("a\r\nb\r\nc", "a\nbc")).toBe("a\r\nbc");
  });

  it("returns the original exactly when the draft is unchanged", () => {
    const original = "one\r\ntwo\rthree\nfour";

    expect(restoreLineBreaks(original, normalizeLineBreaks(original))).toBe(
      original,
    );
  });

  it("handles an empty draft and an empty original", () => {
    expect(restoreLineBreaks("a\r\nb", "")).toBe("");
    expect(restoreLineBreaks("", "a\nb")).toBe("a\nb");
  });
});
