---
"@prisma/studio-core": patch
---

Sort the table view by a column whose name contains a space, such as `first name`. Clicking the sort button on such a column used to fail with "Invalid order by direction: name" and show an empty grid, on MySQL and SQLite for every column type and on PostgreSQL for every non-numeric column. The sort now names the column as a single quoted identifier, so the rows come back in order, also while searching the table.
