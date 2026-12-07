---
"@prisma/studio-core": patch
---

Numeric cell editors now reject non-numeric text with a short validation message instead of writing it: before, typing text into a number column either saved NULL (typed characters became NaN, which reached the database as NULL) or passed the raw text to the database. The editor stays open, stages nothing and keeps its focus until the value is a valid finite number, so whitespace-only drafts no longer save 0 and out-of-range drafts such as `1e999` no longer save NULL. Pressing Escape still cancels the edit.
