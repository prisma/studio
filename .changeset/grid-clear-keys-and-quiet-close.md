---
"@prisma/studio-core": patch
---

Backspace and Delete on a focused cell now open its editor empty, so you can clear or retype a value without clicking. The change is staged when you save the edit as usual (Enter, Tab or clicking away), and Escape cancels it. Closing a cell editor with the keyboard no longer logs a React `flushSync` error in the console.
