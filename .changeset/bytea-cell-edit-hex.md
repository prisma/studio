---
"@prisma/studio-core": patch
---

Fix the cell editor replacing a binary value's bytes with text (PostgreSQL `bytea`, MySQL `blob`/`binary`/`varbinary`/`bit`, SQLite `BLOB`). The editor showed the value as Buffer JSON (`{"type":"Buffer","data":[0,1]}`), and saving an edit wrote that text into the column as bytes. It also wrote any hex you typed as its text, on all three databases. The editor now shows the same `\x…` hex as the grid and saves exactly the bytes typed, including in the insert row. Text that is not `\x` followed by pairs of hex digits is rejected with a message, and nothing is staged. A cleared value saves NULL (in the insert row it leaves the cell untouched); in a NOT NULL column it is rejected, and `\x` saves no bytes. Cells holding text, and empty cells of a SQLite column declared without a type or of a `bit` column, still edit as text. Pasting into a binary cell is not changed.
