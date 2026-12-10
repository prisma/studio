---
"@prisma/studio-core": patch
---

Dates and timestamps are now saved exactly as typed (PRS-1212). Studio no longer shifts them by the timezone of the machine running Studio, and no longer rolls an impossible date such as `2026-02-30` over to 2 March. The date cell editor never guesses: it accepts year-month-day (`2026-03-04`), blocks ambiguous input such as `04/03/2026` and shows both possible spellings, asks for an offset on `timestamptz` values, and spells out a valid value in words before you save.
