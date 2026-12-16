---
"@prisma/studio-core": patch
---

Mark SQL lint errors in the right place in two cases that used to be off.

- An unfinished statement, such as `select * from ` or `select * from task where`, is now marked with a small point where the statement ends: right after its last word, or after a trailing comment. Before, Postgres underlined the last character of the statement and SQLite ("incomplete input") underlined the first character of the query.
- On Postgres, an emoji (or any other character outside the Basic Multilingual Plane) earlier in the query no longer moves the underline one place to the left per emoji.

Other differences from before:

- On every database, any zero-width lint diagnostic now shows as a point instead of a one-character underline. A query that holds only a comment shows its "Type a SQL statement to lint." note as a grey point at the start instead of a grey underline on the first character.
- A Postgres error position past the end of the statement is marked at the end instead of on the last character, and a position too large to count exactly (above 2^53) is treated as having no position.
- On every database, lint diagnostics whose offsets are not numbers are placed at the start of the query instead of making that lint run fail.

Mid-statement errors, multi-line queries, leading comments, errors in a later statement, and characters such as `é` or `日本語` are marked as before. MySQL's own error mapping is unchanged, so an unfinished MySQL statement is still marked on its first character.
