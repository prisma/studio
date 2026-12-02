---
"@prisma/studio-core": patch
---

Backspace and Delete on a focused cell now open its editor empty, so you can clear or retype a value without clicking; nothing changes until you press Enter. Closing a cell editor with the keyboard no longer logs a React `flushSync` error in the console.
