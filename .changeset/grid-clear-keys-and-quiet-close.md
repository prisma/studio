---
"@prisma/studio-core": patch
---

Backspace and Delete on a focused cell now open its editor, so you can clear or retype a value without clicking. Text, number, JSON, date and time editors open empty; boolean and enum editors open their usual pick list. The change is staged when you save the edit as usual (Enter, Tab or clicking away), and Escape cancels it. Closing a cell editor with the keyboard no longer logs a React `flushSync` error in the console.
