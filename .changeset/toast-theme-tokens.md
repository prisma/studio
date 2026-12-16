---
"@prisma/studio-core": patch
---

Show toasts in Studio's active theme. In dark mode, error toasts (such as a failed save or an invalid SQL query) were a bright white card with a black "Console" button; every toast now uses Studio's popover, text and border colours, so it is a dark card in dark mode, whether dark mode follows the system or is chosen in Studio. Keyboard focus on a toast and on its action button now shows a ring in Studio's `--ring` colour, which stays visible on the dark card. In light mode toasts stay white, with these small differences: the text, the border and the "Console" button fill use Studio's greys (`#3a3b3c` text and button, `#e5e5e5` border, where they were `#171717`, `#171717` and `#ededed`), the button label uses the toast's font instead of the browser's default button font and loses 1px of vertical padding, and the focus rings are solid grey instead of translucent black. Toast size and position are unchanged.
