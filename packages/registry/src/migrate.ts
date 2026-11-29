import { createDb } from "./db.js";
import { runMigrations } from "./migrations.js";

async function main(): Promise<void> {
  const url = process.env.MAVIO_DB_URL;
  if (!url) throw new Error("MAVIO_DB_URL not set");
  const db = createDb(url);
  await runMigrations(db);
  await db.destroy();
  console.log("migrations applied");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
