/**
 * Minimal typings for the parts of `bun:sqlite` the SQLite demo uses.
 *
 * The repo does not depend on `bun-types`, so (like `demo/ppg-dev/server.ts`
 * does for `Bun`) the demo declares only what it touches.
 */
declare module "bun:sqlite" {
  export class Database {
    constructor(
      filename?: string,
      options?: { create?: boolean; safeIntegers?: boolean },
    );
    close(): void;
    exec(sql: string): void;
    prepare(sql: string): {
      all(...parameters: unknown[]): Record<string, unknown>[];
    };
  }
}
