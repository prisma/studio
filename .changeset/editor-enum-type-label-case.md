---
"@prisma/studio-core": patch
---

Show PostgreSQL user-defined types, such as Prisma enums, with their original casing in the cell editor's type label. Editing a column of type `"OrderStatus"` showed `type: orderstatus` while the column header and schema visualizer showed `OrderStatus`; the editor now shows `type: OrderStatus` (and `type: OrderStatus[] (array)` for arrays). Native types still show in lowercase as before, as do all MySQL and SQLite types.
