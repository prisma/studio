---
"@prisma/studio-core": minor
---

Add `themeMode` and `onThemeModeChange` props to `<Studio />` so embedding hosts can make Studio follow their own theme setting. `themeMode` accepts `"light"`, `"dark"`, or `"system"` and takes precedence over the preference stored in Studio; `"system"` follows the operating system live.
