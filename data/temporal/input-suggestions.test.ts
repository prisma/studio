import { describe, expect, it } from "vitest";

import {
  compareInputWithSamples,
  inputContextAt,
  suggestInputCompletions,
} from "./input-suggestions";

const samples: unknown[][] = [
  [{ customer: { id: "cus_1", region: "eu" }, plan: "starter", seats: 3 }],
  [{ customer: { id: "cus_2", region: "eu" }, plan: "pro", seats: 10 }],
  [{ customer: { id: "cus_3", region: "us" }, plan: "pro" }],
];

/** Suggestions for a text in which `|` marks the cursor. */
function suggest(marked: string) {
  const cursor = marked.indexOf("|");
  const text = marked.replace("|", "");
  const result = suggestInputCompletions({ cursor, samples, text });

  return {
    ...result,
    labels: result?.options.map((option) => option.label) ?? [],
    /** The text after the first suggestion is taken. */
    taken: result
      ? `${text.slice(0, result.from)}${result.options[0]!.insert}${text.slice(result.to)}`
      : text,
  };
}

describe("inputContextAt", () => {
  it("tells a key from a value and says where in the input the cursor is", () => {
    const at = (marked: string) => {
      const context = inputContextAt(
        marked.replace("|", ""),
        marked.indexOf("|"),
      );

      return [context.kind, context.path.join(".")];
    };

    expect(at("[{|")).toEqual(["key", "0"]);
    expect(at('[{"plan": |')).toEqual(["value", "0.plan"]);
    expect(at('[{"customer": {"id": "x", "re|')).toEqual(["key", "0.customer"]);
    expect(at('[{"plan": "pro"}, |')).toEqual(["value", "1"]);
    expect(at('[{"tags": ["a", |')).toEqual(["value", "0.tags.*"]);
    expect(at('[{"plan": "pro" |')).toEqual(["none", ""]);
    expect(at("|")).toEqual(["value", ""]);
    expect(at('[{"pl\\u0061n": |')).toEqual(["value", "0.plan"]);
  });
});

describe("suggestInputCompletions", () => {
  it("offers the keys of recent runs that the object lacks, the most common first", () => {
    const result = suggest('[{"plan": "pro", |}]');

    expect(result.labels).toEqual(["customer", "seats"]);
    expect(result.options![1]!.detail).toBe("2 of 3 runs");
    expect(result.taken).toBe('[{"plan": "pro", "customer": }]');
  });

  it("completes a key the user started, with or without its closing quote", () => {
    expect(suggest('[{"se|}]').taken).toBe('[{"seats": }]');
    expect(suggest('[{"se|"}]').taken).toBe('[{"seats": }]');
    // The colon is there already.
    expect(suggest('[{"pl|": "pro"}]').taken).toBe('[{"plan": "pro"}]');
  });

  it("offers the values recent runs have for a key, the most common first", () => {
    const result = suggest('[{"plan": |}]');

    expect(result.labels).toEqual(['"pro"', '"starter"']);
    expect(result.options![0]!.detail).toBe("2 of 3 runs");
    expect(result.taken).toBe('[{"plan": "pro"}]');
  });

  it("narrows the values by what the user typed inside the quotes", () => {
    expect(suggest('[{"plan": "st|"}]').taken).toBe('[{"plan": "starter"}]');
    // A value that starts with the typed text comes before one that holds it.
    expect(suggest('[{"customer": {"region": "u|').labels).toEqual([
      '"us"',
      '"eu"',
    ]);
    expect(suggest('[{"seats": 1|}]').labels).toEqual(["10"]);
  });

  it("offers a whole object where recent runs have one", () => {
    const result = suggest('[{"customer": |}]');

    expect(result.labels[0]).toBe('{"id":"cus_1","region":"eu"}');
  });

  it("offers the whole input of a recent run for an empty field", () => {
    const result = suggest("|");

    expect(result.options).toHaveLength(3);
    expect(JSON.parse(result.taken)).toEqual(samples[0]);
  });

  it("offers nothing where recent runs have nothing", () => {
    expect(suggest('[{"plan": "pro" |}]').options).toBeUndefined();
    expect(suggest('[{"unknown": |}]').options).toBeUndefined();
    expect(suggest('[{"zz|}]').options).toBeUndefined();
  });

  it("omits sibling keys that appear after the cursor and decodes escaped keys", () => {
    expect(suggest('[{|, "plan": "pro"}]').labels).toEqual([
      "customer",
      "seats",
    ]);
    // Without a separating comma before a following property, suppress insertion.
    expect(suggest('[{| "plan": "pro"}]').options).toBeUndefined();
    expect(suggest('[{"pl\\u0061n": "pro", |}]').labels).toEqual([
      "customer",
      "seats",
    ]);
    // While editing an existing key, do not exclude the key under the cursor itself.
    expect(suggest('[{"pl|": "pro", "seats": 3}]').labels).toEqual(["plan"]);
  });

  it("replaces the full token for numbers and strings with punctuation or escapes", () => {
    expect(suggest('[{"seats": 1|2}]').taken).toBe('[{"seats": 10}]');

    const withEscapes: unknown[][] = [
      [{ url: "https://example.com/a", value: 'a"b' }],
    ];
    const apply = (marked: string) => {
      const cursor = marked.indexOf("|");
      const text = marked.replace("|", "");
      const result = suggestInputCompletions({
        cursor,
        samples: withEscapes,
        text,
      });

      return result
        ? `${text.slice(0, result.from)}${result.options[0]!.insert}${text.slice(result.to)}`
        : text;
    };

    expect(apply('[{"url": "https|://old.example"}]')).toBe(
      '[{"url": "https://example.com/a"}]',
    );
    expect(apply('[{"value": "a\\"|"}]')).toBe('[{"value": "a\\"b"}]');
    expect(apply('[{"value": "a\\|"}]')).toBe('[{"value": "a\\"b"}]');

    // Completing a key with an incomplete escape preserves the colon and existing value.
    const preservedCommaValue = suggest('[{"pl\\|": ",old"}]');
    expect(preservedCommaValue.taken).toBe('[{"plan": ",old"}]');
    expect(JSON.parse(preservedCommaValue.taken)).toEqual([{ plan: ",old" }]);

    const preservedColonValue = suggest('[{"pl\\|": ":old"}]');
    expect(preservedColonValue.taken).toBe('[{"plan": ":old"}]');
    expect(JSON.parse(preservedColonValue.taken)).toEqual([{ plan: ":old" }]);

    const preservedColonNumberValue = suggest('[{"pl\\|": ":123"}]');
    expect(preservedColonNumberValue.taken).toBe('[{"plan": ":123"}]');
    expect(JSON.parse(preservedColonNumberValue.taken)).toEqual([
      { plan: ":123" },
    ]);

    // Escaped quotes inside a valid JSON key replace the entire key up to its real colon.
    const escapedKeyWithNumber = suggest('[{"pl\\|":old": 3}]');
    expect(escapedKeyWithNumber.taken).toBe('[{"plan": 3}]');
    expect(JSON.parse(escapedKeyWithNumber.taken)).toEqual([{ plan: 3 }]);

    const escapedKeyWithString = suggest('[{"pl\\|":old": "val"}]');
    expect(escapedKeyWithString.taken).toBe('[{"plan": "val"}]');
    expect(JSON.parse(escapedKeyWithString.taken)).toEqual([{ plan: "val" }]);

    const escapedKeyWithNumericSuffix = suggest('[{"pl\\|":123": 4}]');
    expect(escapedKeyWithNumericSuffix.taken).toBe('[{"plan": 4}]');
    expect(JSON.parse(escapedKeyWithNumericSuffix.taken)).toEqual([
      { plan: 4 },
    ]);
  });

  it("ignores samples containing $binaryPayload or $encodedPayload markers", () => {
    const mixed: unknown[][] = [
      [
        {
          $binaryPayload: {
            base64: "AA==",
            encoding: "binary/plain",
            sizeBytes: 1,
          },
        },
      ],
      [{ $encodedPayload: { encoding: "binary/encrypted", sizeBytes: 12 } }],
      [{ plan: "pro" }],
    ];
    const marked = "[{|}]";
    const result = suggestInputCompletions({
      cursor: marked.indexOf("|"),
      samples: mixed,
      text: marked.replace("|", ""),
    });

    expect(result?.options.map((option) => option.label)).toEqual(["plan"]);
    expect(result?.options[0]?.detail).toBe("1 of 1 runs");
    expect(compareInputWithSamples([{}], mixed)).toEqual({
      missing: ["plan"],
      unknown: [],
    });
  });

  it("replaces an empty list at root and suppresses insertion before an existing value", () => {
    const emptyList = suggest("|[]");

    expect(JSON.parse(emptyList.taken)).toEqual(samples[0]);
    expect(suggest('|[{"plan": "pro"}]').options).toBeUndefined();
    expect(suggest('[{"customer": |{}}]').options).toBeUndefined();
    expect(suggest('[{"plan": |"pro"}]').options).toBeUndefined();
  });

  it("keeps array item paths distinct from literal asterisk keys", () => {
    const mixed: unknown[][] = [
      [{ items: [{ count: 5 }] }],
      [{ items: { "*": { count: 10 } } }],
    ];
    const marked = '[{"items": [{"count": |}]}]';
    const result = suggestInputCompletions({
      cursor: marked.indexOf("|"),
      samples: mixed,
      text: marked.replace("|", ""),
    });

    expect(result?.options.map((option) => option.label)).toEqual(["5"]);
  });

  it("counts equivalent JSON objects regardless of key order and preserves duplicate run counts", () => {
    const reordered: unknown[][] = [
      [{ plan: { region: "eu", tier: "pro" } }],
      [{ plan: { tier: "pro", region: "eu" } }],
      [{ plan: { region: "us", tier: "starter" } }],
    ];
    const marked = '[{"plan": |}]';
    const result = suggestInputCompletions({
      cursor: marked.indexOf("|"),
      samples: reordered,
      text: marked.replace("|", ""),
    });

    expect(result?.options).toHaveLength(2);
    expect(result?.options[0]?.detail).toBe("2 of 3 runs");
    expect(result?.options[1]?.detail).toBe("1 of 3 runs");
  });
});

describe("compareInputWithSamples", () => {
  it("names a key that every recent run passes and this input lacks", () => {
    // `seats` is in two of three runs, so it is not expected.
    expect(compareInputWithSamples([{ plan: "pro" }], samples)).toEqual({
      missing: ["customer"],
      unknown: [],
    });
  });

  it("names a key that no recent run passes", () => {
    expect(
      compareInputWithSamples(
        [{ customer: {}, plam: "pro", plan: "pro" }],
        samples,
      ).unknown,
    ).toEqual(["plam"]);
  });

  it("says nothing about an argument that recent runs do not have as an object", () => {
    expect(compareInputWithSamples(["text", { extra: 1 }], samples)).toEqual({
      missing: [],
      unknown: [],
    });
  });

  it("checks own properties and requires keys to appear in every sampled run", () => {
    expect(
      compareInputWithSamples([{}], [[{ toString: "a" }], [{ toString: "b" }]]),
    ).toEqual({ missing: ["toString"], unknown: [] });
    expect(
      compareInputWithSamples([{}], [[{ plan: "pro" }], ["legacy"]]),
    ).toEqual({ missing: [], unknown: [] });
  });
});
