---
"@prisma/studio-core": patch
---

Filter and search uuid columns by any UUID Studio shows you. The nil UUID, the max UUID, UUIDv6 to v8 and IDs without RFC version bits are no longer rejected, and on Postgres an uppercase or space-padded UUID now finds its row instead of returning nothing (PRS-1280).
