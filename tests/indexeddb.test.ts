import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";

describe("extension IndexedDB", () => {
  it("opens all three stores and generates numeric IDs", async () => {
    const { db, openDatabase } = await import("../src/indexeddb");

    await openDatabase();

    expect(db.tables.map((table) => table.name).sort()).toEqual([
      "captures",
      "rules",
      "settings",
    ]);
    for (const name of ["captures", "rules", "settings"]) {
      const table = db.table(name);
      const id = await table.add({ value: `${name}-record` });
      expect(id).toBe(1);
      await expect(table.get(id)).resolves.toMatchObject({
        id: 1,
        value: `${name}-record`,
      });
    }
  });
});
