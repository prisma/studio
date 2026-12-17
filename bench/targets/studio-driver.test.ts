// @vitest-environment happy-dom
import type { Page } from "playwright";
import { describe, expect, it } from "vitest";

import { buildStudioHash, createStudioDriver } from "./studio-driver";
import type { TableRef } from "./types";

const table: TableRef = {
  database: "main",
  markerColumn: "email",
  schema: "public",
  table: "rows_5m",
};

describe("buildStudioHash", () => {
  it("writes Studio's URL hash state", () => {
    expect(
      buildStudioHash({ schema: "public", table: "rows_5m", view: "table" }),
    ).toBe("schema=public&table=rows_5m&view=table");
  });

  it("encodes names Studio would otherwise misread", () => {
    expect(buildStudioHash({ table: "a&b=c#d" })).toBe("table=a%26b%3Dc%23d");
  });
});

describe("createStudioDriver", () => {
  it("asks the target for the URL of each database and view", async () => {
    const urls: string[] = [];
    const page = {
      goto: (url: string) => Promise.resolve(urls.push(url)),
    } as unknown as Page;
    const driver = createStudioDriver({
      urlFor: (database, hash) => `http://host/${database}#${hash}`,
    });

    await driver.gotoTable(page, table);
    await driver.gotoSchema(page, "manyTables");
    await driver.gotoDatabase(page, "main");
    await driver.gotoSql(page, "main");

    expect(urls).toEqual([
      "http://host/main#schema=public&table=rows_5m&view=table",
      "http://host/manyTables#view=schema",
      "http://host/main#",
      "http://host/main#view=sql",
    ]);
  });

  it("finds a table's first row by its marker column", () => {
    const driver = createStudioDriver({ urlFor: () => "" });

    document.body.innerHTML = `<table><tr>
      <td data-grid-row-index="1" data-grid-column-id="email"></td>
      <td id="marker" data-grid-row-index="0" data-grid-column-id="email"></td>
      <td data-grid-row-index="0" data-grid-column-id="id"></td>
    </tr></table>`;

    expect(document.querySelector(driver.firstRowOf(table))?.id).toBe("marker");
  });

  it("escapes quotes and backslashes in a marker column's name", () => {
    // happy-dom cannot parse escapes in attribute selectors; Chromium can.
    const driver = createStudioDriver({ urlFor: () => "" });

    expect(driver.firstRowOf({ ...table, markerColumn: 'we"ird\\name' })).toBe(
      'td[data-grid-row-index="0"][data-grid-column-id="we\\"ird\\\\name"]',
    );
  });
});
