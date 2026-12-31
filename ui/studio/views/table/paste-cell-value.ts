import type { Column } from "../../../../data/adapter";
import { coerceToValue } from "../../../../lib/conversionUtils";
import { editsAsBytes, parseBytesDraft } from "../../input/bytes-draft";

export type PastedCellValue =
  | { accepted: true; value: unknown }
  | { accepted: false };

/**
 * The value a paste stages for one cell, from the clipboard text for it.
 *
 * A cell that edits as bytes takes a paste the way its editor takes a draft:
 * `\x` and two hex digits per byte become those bytes, and any other text is
 * refused, so a paste never writes the text's own bytes to a binary column
 * (PRS-2090). Empty text, which is what a copied NULL cell gives, is staged
 * as before. Every other cell coerces the text as it always has.
 */
export function getPastedCellValue(args: {
  column: Column;
  currentValue: unknown;
  text: string;
}): PastedCellValue {
  const { column, currentValue, text } = args;

  if (text !== "" && editsAsBytes(column, currentValue)) {
    const bytes = parseBytesDraft(text);

    return bytes === null
      ? { accepted: false }
      : { accepted: true, value: bytes };
  }

  return { accepted: true, value: coerceToValue(column, "=", text) };
}

/**
 * What to tell the user about binary cells a paste left alone, from how many
 * cells of each column it refused. `null` when it refused none.
 */
export function getRefusedBytesPasteMessage(
  refusedCountByColumn: ReadonlyMap<string, number>,
): string | null {
  let count = 0;

  for (const columnCount of refusedCountByColumn.values()) {
    count += columnCount;
  }

  if (count === 0) {
    return null;
  }

  const columns = new Intl.ListFormat("en", {
    style: "long",
    type: "conjunction",
  }).format([...refusedCountByColumn.keys()].map((name) => `"${name}"`));

  return `Couldn't paste into ${count} binary cell${count === 1 ? "" : "s"} in ${columns}. Binary cells take bytes as \\x followed by two hex digits per byte, like \\x48656c6c6f.`;
}

export type PasteToast =
  | { kind: "success"; message: string }
  | { description?: string; kind: "error"; message: string };

/**
 * The one toast a paste shows. Sonner stacks the newest toast in front and
 * hides the text of the ones behind it until the stack is hovered, so a
 * refusal and a separate "staged" toast would leave the refusal covered
 * (PRS-2577). When any cell was refused, the refusal is the toast and the
 * staged rows are its description.
 */
export function getPasteToast(args: {
  refusedCountByColumn: ReadonlyMap<string, number>;
  stagedRowCount: number;
}): PasteToast | null {
  const { refusedCountByColumn, stagedRowCount } = args;
  const staged =
    stagedRowCount === 0
      ? null
      : `Bulk paste staged for ${stagedRowCount} row${stagedRowCount === 1 ? "" : "s"}`;
  const refused = getRefusedBytesPasteMessage(refusedCountByColumn);

  if (refused) {
    return staged
      ? { description: `${staged}.`, kind: "error", message: refused }
      : { kind: "error", message: refused };
  }

  return staged ? { kind: "success", message: staged } : null;
}
