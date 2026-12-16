import { Dexie, type EntityTable } from "dexie";

interface StoreRecord {
  id: number;
  [key: string]: unknown;
}

const db = new Dexie("interceptor") as Dexie & {
  captures: EntityTable<StoreRecord, "id">;
  rules: EntityTable<StoreRecord, "id">;
  settings: EntityTable<StoreRecord, "id">;
};

db.version(1).stores({
  captures: "++id",
  rules: "++id",
  settings: "++id",
});

async function openDatabase(): Promise<void> {
  await db.open();
}

export { db, openDatabase };
