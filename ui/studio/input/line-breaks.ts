const LINE_BREAK = /\r\n|\r|\n/g;

export function hasLineBreak(value: string): boolean {
  return /[\r\n]/.test(value);
}

/**
 * Returns `value` with every line break as `\n`, which is how a browser
 * reports the value of a `<textarea>`: it reads `\r\n` and `\r` as `\n`.
 */
export function normalizeLineBreaks(value: string): string {
  return value.replace(LINE_BREAK, "\n");
}

/**
 * Turns a textarea draft (line breaks as `\n`) back into text that keeps the
 * original value's line breaks wherever the user did not edit.
 *
 * The draft shares a prefix and a suffix with the original; only the part in
 * between was edited. A line break in the shared prefix or suffix is written
 * back exactly as the original had it (`\r\n`, `\r` or `\n`). A line break in
 * the edited part uses the original's line-break style when it used only one,
 * and `\n` otherwise.
 */
export function restoreLineBreaks(original: string, draft: string): string {
  if (!original.includes("\r")) {
    return draft;
  }

  const normalizedOriginal = normalizeLineBreaks(original);
  // The exact line break behind each `\n` of the normalized original, keyed
  // by its index in the normalized original.
  const originalBreaks = new Map<number, string>();
  const breakStyles = new Set<string>();
  let normalizedIndex = 0;

  for (const part of original.split(/(\r\n|\r|\n)/)) {
    if (part === "\r\n" || part === "\r" || part === "\n") {
      originalBreaks.set(normalizedIndex, part);
      breakStyles.add(part);
      normalizedIndex += 1;
    } else {
      normalizedIndex += part.length;
    }
  }

  const newBreak = breakStyles.size === 1 ? [...breakStyles][0]! : "\n";
  const maxShared = Math.min(normalizedOriginal.length, draft.length);
  let prefix = 0;

  while (prefix < maxShared && normalizedOriginal[prefix] === draft[prefix]) {
    prefix += 1;
  }

  let suffix = 0;

  while (
    suffix < maxShared - prefix &&
    normalizedOriginal[normalizedOriginal.length - 1 - suffix] ===
      draft[draft.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const suffixStart = draft.length - suffix;
  const offset = normalizedOriginal.length - draft.length;
  let result = "";

  for (let index = 0; index < draft.length; index += 1) {
    const character = draft[index]!;

    if (character !== "\n") {
      result += character;
    } else if (index < prefix) {
      result += originalBreaks.get(index) ?? "\n";
    } else if (index >= suffixStart) {
      result += originalBreaks.get(index + offset) ?? "\n";
    } else {
      result += newBreak;
    }
  }

  return result;
}
