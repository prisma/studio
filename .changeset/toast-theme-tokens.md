---
"@prisma/studio-core": patch
---

Show toasts in Studio's active theme. In dark mode, error toasts (such as a failed save or an invalid SQL query) were a bright white card with a black "Console" button; every toast now uses Studio's popover, text and border colours, so it is a dark card in dark mode, whether dark mode follows the system or is chosen in Studio. In light mode toasts stay white, with Studio's text and border greys (`#3a3b3c` text and `#e5e5e5` border, where they used `#171717` and `#ededed`).
