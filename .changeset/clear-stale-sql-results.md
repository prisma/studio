---
"@prisma/studio-core": patch
---

Running a query in the SQL tab now clears the previous query's rows and timing right away, so they can't be mistaken for the output of a query that is still running, was cancelled or failed
