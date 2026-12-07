---
"@prisma/studio-core": patch
---

Editing a decimal or big integer cell no longer loses precision: the numeric editor staged values through `Number`, a 64-bit float, so typing `12345678901234.123456` into a `numeric(30,6)` column saved `...123000`, unbounded `numeric` columns rounded to ~17 significant digits (`12345678901234567890` became `12345678901234567000`), and integers above 2^53 changed value. The validated text is now staged as-is and the database applies the column's own scale, so what you type is what gets saved. Validation now accepts only finite decimal literals (hex-style forms like `0x1F` no longer slip through as text), drafts that denote an integer are normalized to plain digits (`1e3` becomes `1000`, `1000.0` becomes `1000`) so integer columns keep saving them, and retyping the displayed value over a staged cell clears the staged change instead of leaving a no-op rewrite behind.
