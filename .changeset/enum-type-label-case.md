---
"@prisma/studio-core": patch
---

Show PostgreSQL user-defined types, such as Prisma enums, with their original casing in table column headers. A column of type `"OrderStatus"` read `orderstatus` in the header while the schema visualizer showed `OrderStatus`; the header now shows `OrderStatus` (and `OrderStatus[]` for arrays). Native types and MySQL and SQLite headers still show in lowercase as before.
