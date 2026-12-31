---
"@prisma/studio-core": patch
---

Fix pasting into a binary cell writing the pasted text as bytes (PostgreSQL `bytea`, MySQL `blob`/`binary`/`varbinary`, SQLite `BLOB`). Copying a binary cell puts its `\x…` hex on the clipboard, but pasting that into another binary cell staged the text, and saving stored the text's own bytes: `\x0aff` became the six bytes `5c7830616666`. A paste into a binary cell now follows the cell editor's rule: `\x` followed by pairs of hex digits is staged as exactly those bytes, and any other text is not pasted into that cell. The rest of a pasted range still applies, the same way read-only cells are skipped, and one message names the column and, when other cells were pasted, says how many rows were staged. Pasting empty text, which is what a copied NULL cell gives, works as before, and pasting into other columns is unchanged.
