---
"@prisma/studio-core": patch
---

Show a table's rows when you come back to it after more than five minutes on another table or view. The grid used to say "No results found" while the footer still showed the real row count, and Studio sent no query until it was reloaded. Coming back now fetches the rows again. Coming back sooner still shows the cached page without a new query, as before.
