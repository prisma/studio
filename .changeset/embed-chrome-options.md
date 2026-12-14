---
"@prisma/studio-core": minor
---

Add optional `allowedViews`, `chrome`, and `onLocationChange` props to `Studio` so embedded hosts can restrict reachable views, hide host-owned chrome (sidebar navigation, inset card framing, command palette, table heading, column type/badge metadata, schema refresh), and observe resolved location changes without breaking existing defaults.
