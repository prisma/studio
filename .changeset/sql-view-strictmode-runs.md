---
"@prisma/studio-core": patch
---

SQL editor runs now finish and show results when Studio is rendered under `React.StrictMode`, for example an embedded Studio in a Next.js dev server. Before this fix, every run stayed stuck on "Cancel".
