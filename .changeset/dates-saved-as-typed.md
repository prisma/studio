---
"@prisma/studio-core": patch
---

Dates and timestamps are now saved exactly as typed (PRS-1212). Studio no longer shifts them by the timezone of the machine running Studio, and no longer rolls an impossible date such as `2026-02-30` over to 2 March. The date cell editor never guesses: it accepts year-month-day (`2026-03-04`), refuses ambiguous input such as `04/03/2026` with both possible spellings, and asks for an offset on `timestamptz` values. It stays quiet while you type and shows a one-line reason only when you try to save a value that can't be saved.
