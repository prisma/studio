import { describe, expect, it } from "vitest";

import {
  diffMiddle,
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

  it("keeps an untouched line break between two separate edits", () => {
    expect(restoreLineBreaks("a\r\nb\nc", "A\nb\nC")).toBe("A\r\nb\nC");
    expect(restoreLineBreaks("a\r\nb\rc\nd", "A\nb\nc\nD")).toBe(
      "A\r\nb\rc\nD",
    );
  });

  it("never lets a kept \\r and a following \\n merge into one line break", () => {
    // Deleting `b` leaves the original `\r` right before the original `\n`;
    // written side by side they would read as a single `\r\n`.
    expect(restoreLineBreaks("a\rb\nc", "a\n\nc")).toBe("a\r\n\nc");

    for (const [original, draft] of [
      ["x\ry\nz", "x\n\nz"],
      ["a\rb\n", "a\n\n"],
      ["\rb\n", "\n\n"],
      ["a\rb\nc", "a\n\nb\nc"],
      ["a\rb\r\nc", "a\n\nb\nc"],
      ["\r\n\ra", "\n\n\na"],
      ["abb\na\r", "abb\na\n\nx"],
    ] as const) {
      expect(normalizeLineBreaks(restoreLineBreaks(original, draft))).toBe(
        draft,
      );
    }
  });

  it("always keeps the draft's lines, and returns an unchanged value exactly", () => {
    // A seeded random walk over small mixed-break values and edits, so the
    // cases are the same on every run.
    let seed = 1239;
    const random = () => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed / 2_147_483_648;
    };
    const pick = <T>(items: readonly T[]): T =>
      items[Math.floor(random() * items.length)]!;

    for (let run = 0; run < 5000; run += 1) {
      const lineCount = 1 + Math.floor(random() * 6);
      let original = pick(["", "x", "y", "zz"]);

      for (let line = 1; line < lineCount; line += 1) {
        original += pick(["\r\n", "\r", "\n"]) + pick(["", "x", "y", "zz"]);
      }

      const draftCharacters = normalizeLineBreaks(original).split("");

      for (let edit = Math.floor(random() * 4); edit > 0; edit -= 1) {
        const position = Math.floor(random() * (draftCharacters.length + 1));

        if (random() < 0.4 && draftCharacters.length > 0) {
          draftCharacters.splice(
            Math.min(position, draftCharacters.length - 1),
            1,
          );
        } else {
          draftCharacters.splice(position, 0, pick(["\n", "q"]));
        }
      }

      const draft = draftCharacters.join("");
      const restored = restoreLineBreaks(original, draft);

      expect([original, draft, normalizeLineBreaks(restored)]).toEqual([
        original,
        draft,
        draft,
      ]);

      if (draft === normalizeLineBreaks(original)) {
        expect(restored).toBe(original);
      }
    }
  });

  it("keeps untouched line breaks around Enter, Backspace and paste", () => {
    // Enter in the middle of a line.
    expect(restoreLineBreaks("a\r\nbc\nd", "a\nb\nc\nd")).toBe("a\r\nb\nc\nd");
    // Backspace joining two lines.
    expect(restoreLineBreaks("a\nb\r\nc\nd", "ab\nc\nd")).toBe("ab\r\nc\nd");
    // A line edited and a line added after it.
    expect(restoreLineBreaks("a\r\nb\nc", "a\nB\nX\nc")).toBe("a\r\nB\nX\nc");
    // Two lines pasted over one.
    expect(
      restoreLineBreaks(
        "head\r\nold\nmid\r\ntail",
        "head\nnew1\nnew2\nmid\ntail",
      ),
    ).toBe("head\r\nnew1\nnew2\nmid\r\ntail");
  });

  it("keeps breaks between unchanged lines when a line is removed and another added", () => {
    // Same number of lines before and after, but `b` is gone and `X` is new:
    // `c`, `d` and `e` are unchanged neighbours and keep their breaks.
    expect(restoreLineBreaks("a\r\nb\nc\r\nd\ne", "a\nc\nd\ne\nX")).toBe(
      "a\r\nc\r\nd\ne\nX",
    );
    expect(restoreLineBreaks("a\nb\r\nc\nd\r\ne", "X\na\nb\nc\nd")).toBe(
      "X\na\nb\r\nc\nd",
    );
  });

  it("keeps untouched line breaks around repeated lines", () => {
    expect(restoreLineBreaks("a\r\nx\nx\r\nb", "A\nx\nX\nb")).toBe(
      "A\r\nx\nX\r\nb",
    );
    expect(restoreLineBreaks("a\r\n\n\r\nb", "A\n\nX\nb")).toBe(
      "A\r\n\nX\r\nb",
    );
  });

  it("keeps every line break exactly when only text between them changes", () => {
    // Deleting letters and typing a letter the value doesn't contain never
    // makes it ambiguous which line break is which, so every one must come
    // back exactly as stored. Seeded, so the cases are the same every run.
    let seed = 1240;
    const random = () => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed / 2_147_483_648;
    };
    const pick = <T>(items: readonly T[]): T =>
      items[Math.floor(random() * items.length)]!;

    for (let run = 0; run < 3000; run += 1) {
      // The stored value as tokens: single letters and whole line breaks.
      const tokens: string[] = [];

      for (
        let length = 1 + Math.floor(random() * 30);
        length > 0;
        length -= 1
      ) {
        const token = pick(["x", "y", "z", "\r\n", "\r", "\n"]);

        // A `\r` before an `\n` would be stored as one `\r\n` line break.
        if (!(token === "\n" && tokens.at(-1) === "\r")) {
          tokens.push(token);
        }
      }

      const original = tokens.join("");

      for (let edit = 1 + Math.floor(random() * 4); edit > 0; edit -= 1) {
        const letters = tokens.flatMap((token, index) =>
          token.length === 1 && !"\r\n".includes(token) ? [index] : [],
        );

        if (random() < 0.5 && letters.length > 0) {
          tokens.splice(pick(letters), 1);
        } else {
          tokens.splice(Math.floor(random() * (tokens.length + 1)), 0, "Q");
        }
      }

      const isBreak = (token: string | undefined) =>
        token === "\r\n" || token === "\r" || token === "\n";
      // What the user sees: every line break as one `\n`.
      const draft = tokens
        .map((token) => (isBreak(token) ? "\n" : token))
        .join("");
      // Every line break as stored, except a lone `\r` left straight before
      // an `\n`: written as is, the two would read as one line break.
      const expected = tokens
        .map((token, index) =>
          token === "\r" && tokens[index + 1]?.startsWith("\n")
            ? "\r\n"
            : token,
        )
        .join("");

      expect([original, draft, restoreLineBreaks(original, draft)]).toEqual([
        original,
        draft,
        expected,
      ]);
    }
  });

  it("keeps a line break when text moves across it", () => {
    expect(
      restoreLineBreaks(
        "The quick brown\r\nfox jumps\nover",
        "The quick \nbrown fox jumps\nover",
      ),
    ).toBe("The quick \r\nbrown fox jumps\nover");
    expect(
      restoreLineBreaks("name: Ann\r\nage: 3\nok", "name: \nAnn age: 3\nok"),
    ).toBe("name: \r\nAnn age: 3\nok");
  });

  it("keeps every untouched line break between edits far apart in a long value", () => {
    const original = Array.from(
      { length: 10_000 },
      (_, index) => `line ${index}${index % 2 === 0 ? "\r\n" : "\n"}`,
    ).join("");
    const typed = "x".repeat(60);

    expect(
      restoreLineBreaks(
        original,
        `${typed}${normalizeLineBreaks(original)}${typed}`,
      ),
    ).toBe(`${typed}${original}${typed}`);

    const note = "Title\r\nline one\nline two\r\nline three\nend";

    expect(
      restoreLineBreaks(
        note,
        `${"P".repeat(1001)}${normalizeLineBreaks(note)}!`,
      ),
    ).toBe(`${"P".repeat(1001)}${note}!`);
  });

  it("keeps every line break of a one-style value even when an edit is too large to diff", () => {
    // The same over-limit edit as below, on a value that only uses CRLF: a
    // line break written as new takes the value's own style, so none changes.
    const original = Array.from({ length: 3000 }, () => "x\r\n").join("");
    const draft = `new\n${normalizeLineBreaks(original)}${"P".repeat(1500)}`;

    expect(restoreLineBreaks(original, draft)).toBe(
      `new\r\n${original}${"P".repeat(1500)}`,
    );
  });

  it("can swap the styles of two breaks either side of an Enter typed next to one", () => {
    // `Enter` at the end of `b`: the text can't say whether the new break is
    // before or after the stored CRLF, so the CRLF lands on the first one.
    // In a value that mixes styles, the untouched break is then written LF.
    expect(restoreLineBreaks("a\nb\r\nc", "a\nb\n\nc")).toBe("a\nb\r\n\nc");
  });

  it("writes LF for untouched breaks in a mixed-style run too large to diff", () => {
    // The one case untouched line breaks can change: a value that mixes
    // styles, in a run whose diff goes past its limits.
    const original = Array.from(
      { length: 3000 },
      (_, index) => `x${index % 2 === 0 ? "\r\n" : "\n"}`,
    ).join("");
    const draft = `new\n${normalizeLineBreaks(original)}${"P".repeat(1500)}`;
    const restored = restoreLineBreaks(original, draft);

    expect(restored).toBe(draft);
  });

  it("stays fast and keeps the draft's lines when an edit is too large to diff", () => {
    // Identical lines (nothing to anchor on), a line added and 1,500
    // characters typed: past the diff's limits, so the run's line breaks are
    // written as new ones.
    const original = Array.from(
      { length: 3000 },
      (_, index) => `x${index % 2 === 0 ? "\r\n" : "\n"}`,
    ).join("");
    const draft = `new\n${normalizeLineBreaks(original)}${"P".repeat(1500)}`;
    const started = performance.now();
    const restored = restoreLineBreaks(original, draft);

    expect(normalizeLineBreaks(restored)).toBe(draft);
    expect(performance.now() - started).toBeLessThan(2000);
  });

  // 1,000 unique lines kept as anchors, each followed by a 1,000-character
  // line that the draft replaces with two unrelated 500-character lines:
  // 1,000 separate runs, each too large to diff. Then a small run, between
  // `final` and `last`, whose inner CRLF only a character diff can find.
  function manyLargeRunsThenASmallOne() {
    const originalLines: string[] = [];
    const draftLines: string[] = [];

    for (let index = 0; index < 1000; index += 1) {
      originalLines.push(`anchor ${index}`, "a".repeat(1000));
      draftLines.push(`anchor ${index}`, "b".repeat(500), "c".repeat(500));
    }

    const original = `${originalLines
      .map((line, index) => `${line}${index % 2 === 0 ? "\r\n" : "\n"}`)
      .join("")}${SMALL_RUN_ORIGINAL}`;
    const draft = `${draftLines.join("\n")}\n${SMALL_RUN_DRAFT}`;

    return { draft, original };
  }

  // Both ends of the run change, so its common start and end do not reach
  // the CRLF after `ab`.
  const SMALL_RUN_ORIGINAL = "final\nab\r\ncd\ncd\nlast";
  const SMALL_RUN_DRAFT = "final\naQb\ncd\ncd\nZZ\nlast";

  it("shares one diff budget across all changed runs in a save", () => {
    // On its own, the small run is diffed and keeps its CRLF.
    expect(restoreLineBreaks(SMALL_RUN_ORIGINAL, SMALL_RUN_DRAFT)).toBe(
      "final\naQb\r\ncd\ncd\nZZ\nlast",
    );

    // After the large runs have spent the save's budget, it is not diffed,
    // and its line breaks are written as new.
    const { draft, original } = manyLargeRunsThenASmallOne();
    const restored = restoreLineBreaks(original, draft);

    expect(normalizeLineBreaks(restored)).toBe(draft);
    expect(restored.endsWith(SMALL_RUN_DRAFT)).toBe(true);
  });

  it("stays fast when many changed runs are each too large to diff", () => {
    const { draft, original } = manyLargeRunsThenASmallOne();
    const started = performance.now();
    const restored = restoreLineBreaks(original, draft);

    expect(normalizeLineBreaks(restored)).toBe(draft);
    expect(performance.now() - started).toBeLessThan(2000);
  });

  it("restores a large value quickly", () => {
    // One stored `\r` and 80,000 lines; the user appends a character.
    const original = `first\r${Array.from({ length: 80_000 }, (_, index) => `line ${index}`).join("\n")}`;
    const draft = `${normalizeLineBreaks(original)}!`;
    const started = performance.now();

    expect(restoreLineBreaks(original, draft)).toBe(`${original}!`);
    expect(performance.now() - started).toBeLessThan(2000);

    // 100,000 mixed-style lines, edited at both ends.
    const mixed = Array.from(
      { length: 100_000 },
      (_, index) => `row ${index}${index % 2 === 0 ? "\r\n" : "\n"}`,
    ).join("");
    const mixedStarted = performance.now();

    expect(restoreLineBreaks(mixed, `X${normalizeLineBreaks(mixed)}Y`)).toBe(
      `X${mixed}Y`,
    );
    expect(performance.now() - mixedStarted).toBeLessThan(2000);
  });

  it("handles an empty draft and an empty original", () => {
    expect(restoreLineBreaks("a\r\nb", "")).toBe("");
    expect(restoreLineBreaks("", "a\nb")).toBe("a\nb");
  });
});

describe("diffMiddle", () => {
  it("matches nothing when the budget runs out partway through a step", () => {
    // Step 1 reaches the end by matching all four `A`s, but its two
    // diagonals (8 steps with step 0) leave nothing to pay for that match.
    const matches = new Int32Array(4).fill(-1);

    diffMiddle("xAAAA", "AAAA", 0, 5, 0, 4, matches, { steps: 8 });

    expect([...matches]).toEqual([-1, -1, -1, -1]);
  });

  it("matches everything when the budget covers the whole diff", () => {
    const matches = new Int32Array(4).fill(-1);

    diffMiddle("xAAAA", "AAAA", 0, 5, 0, 4, matches, { steps: 12 });

    expect([...matches]).toEqual([1, 2, 3, 4]);
  });
});
