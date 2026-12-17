---
"@prisma/studio-core": patch
---

Show what each SQL autocomplete suggestion is. Suggestions used CodeMirror's letter glyphs, and tables, schemas and SQL types all showed the same `𝑡`, so a table such as `incidents` looked like the type `decimal`. Each suggestion now has a lucide icon for its kind and names it on the right (`Keyword`, `SQL type`, `Schema`, `Table`, `Column`, `Alias`, or `Command` for the MySQL and SQLite command-line client words), and column suggestions also show the column's type as the grid header names it. The icons are inline SVG in one muted colour, matching Prisma Console's icon set, and need no CSS images. This applies to PostgreSQL, MySQL and SQLite. A table or schema whose name contains a `.` (such as `events.2024`) is now suggested as one name instead of being split into a schema and a table. When a name containing the identifier quote (such as `say"hi`) is picked outside quotes, it is now inserted with the quote doubled, so the SQL is valid.
