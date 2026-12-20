---
"@prisma/studio-core": patch
---

Fix editing a binary cell (PostgreSQL `bytea`, MySQL `blob`/`binary`/`varbinary`/`bit`, SQLite `BLOB`) replacing its bytes with text. The editor showed the value as Buffer JSON (`{"type":"Buffer","data":[0,1]}`), and saving an edit wrote that text into the column as bytes. It also wrote any hex you typed as its text, on all three databases. The editor now shows the same `\x…` hex as the grid and saves exactly the bytes typed, including in the insert row. Text that is not `\x` followed by pairs of hex digits is rejected with a message, and nothing is staged. A cleared value saves NULL; in a NOT NULL column it is rejected, and `\x` saves no bytes. In a SQLite column declared without a type, text and empty cells still edit as text.
