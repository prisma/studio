---
"@prisma/studio-core": patch
---

Show what each SQL autocomplete suggestion is. Suggestions used CodeMirror's letter glyphs, and tables, schemas and SQL types all showed the same `𝑡`, so a table such as `incidents` looked like the type `decimal`. Each suggestion now has a lucide icon for its kind and names it on the right (`Keyword`, `SQL type`, `Schema`, `Table`, `Column`, `Alias`, or `Command`), and column suggestions also show the column's type as the grid header names it. The icons are inline SVG in one muted colour, matching Prisma Console's icon set, and need no CSS images. This applies to PostgreSQL, MySQL and SQLite.
