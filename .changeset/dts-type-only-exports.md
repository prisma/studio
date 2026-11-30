---
"@prisma/studio-core": patch
---

Make the bundled `.d.ts` files match the runtime bundles. `AbortError`, `AdapterError`, `createAdapterError`, `getAbortResult`, `STUDIO_LLM_ERROR_CODES` and `STUDIO_LLM_TASKS` are now real runtime exports of `@prisma/studio-core/data`, and the `data` and `ui` entrypoints use explicit `export type { ... }` lists, so importing a value that does not exist at runtime is now a TypeScript error instead of a `SyntaxError` at load time.
