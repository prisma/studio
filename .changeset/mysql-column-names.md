---
"@prisma/studio-core": patch
---

Quote column names correctly in MySQL queries, so tables whose column names contain punctuation can be browsed, searched, filtered and edited. Before, some of these tables failed to load or save with a MySQL syntax error. The MySQL executor (`@prisma/studio-core/data/mysql2`) now fills query parameters itself, escaping each value with the pool's own `format()`, and sends the finished statement.

For statements passed to the executor directly, placeholders are now found only outside quoted names, strings and comments. These things change:

- A `?` inside a double-quoted string or after a `#` comment is no longer filled.
- `--` starts a comment only when whitespace or a control character follows.
- An object value is always sent as a string, also right after `SET`.
- A pool's custom `queryFormat` receives the finished statement with an empty parameter list.
