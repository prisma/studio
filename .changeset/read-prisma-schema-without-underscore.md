---
"@prisma/studio-core": patch
---

The Migrations view, its navigation item and `readRecordedSchema` now read Prisma's tables from the `prisma` schema, the name Prisma ORM 8.0 gives them, and no longer from `_prisma`, which no ORM release created. They still fall back to `prisma_contract` for databases last changed by an ORM 8 release candidate, and read `prisma` when both hold a ledger. A `prisma` schema without a `ledger` table is not treated as Prisma's.
