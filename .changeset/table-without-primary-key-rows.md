---
"@prisma/studio-core": patch
---

Show every row of a table or view that has no primary key. The table view used to show only one row of such a table while the footer counted them all, because rows were told apart by their primary key alone. Rows without a primary key are now told apart by their values, plus a count for rows that hold the same values. All of them show, in order, on every page and with infinite scroll, and they can be selected and copied. When the table is sorted or refreshed, a row selection stays on its row as long as the row's values haven't changed. Tables with a primary key are unaffected. Rows of a table without a primary key still can't be edited or deleted: cells stay read-only, and Delete fails with a database error without changing any rows.
