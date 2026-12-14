---
"@prisma/studio-core": patch
---

Keep line breaks when editing text. Text cells now edit in a multi-line box that grows with its content and then scrolls, instead of a single-line input that silently removed every line break on save. `Enter` saves, `Shift+Enter` adds a line, line breaks you didn't touch keep their stored style (including `\r\n`; in a value that mixes styles, a very large edit can write some as `\n`), and an unchanged value is never written back. The `Enter` that confirms an input-method composition (for example Japanese input) no longer saves the edit, while `Enter` on Android keyboards that report every key as an input-method key still saves. Typing stays quick in long values.
