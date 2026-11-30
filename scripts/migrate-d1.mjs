import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const args = process.argv.slice(2);
const mode = args.includes("--check")
  ? "check"
  : args.includes("--local")
    ? "local"
    : "help";

function loadMigrations() {
  const drizzleDir = path.resolve("drizzle");
  const journalPath = path.join(drizzleDir, "meta", "_journal.json");
  const journal = JSON.parse(fs.readFileSync(journalPath, "utf8"));
  const sqlFiles = fs
    .readdirSync(drizzleDir)
    .filter((f) => f.endsWith(".sql"))
    .sort();
  const journalTags = journal.entries.map((e) => `${e.tag}.sql`);
  for (const file of sqlFiles) {
    if (!journalTags.includes(file)) {
      throw new Error(`Migration ${file} is missing from drizzle/meta/_journal.json`);
    }
  }
  return sqlFiles.map((file) => ({
    file,
    sql: fs.readFileSync(path.join(drizzleDir, file), "utf8"),
  }));
}

function applyMigrations(db, migrations) {
  for (const { file, sql } of migrations) {
    const statements = sql
      .split("--> statement-breakpoint")
      .map((s) => s.trim())
      .filter(Boolean);
    for (const stmt of statements) {
      try {
        db.exec(stmt);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/already exists|duplicate column name/i.test(msg)) continue;
        throw new Error(`Migration failed in ${file}: ${msg}\n${stmt}`);
      }
    }
  }
}

if (mode === "check") {
  const migrations = loadMigrations();
  const db = new DatabaseSync(":memory:");
  applyMigrations(db, migrations);
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all()
    .map((r) => String(r.name));
  console.log(`Migration check passed (${migrations.length} files, ${tables.length} tables).`);
} else if (mode === "local") {
  const migrations = loadMigrations();
  const d1Dir = path.resolve(".wrangler/state/v3/d1/miniflare-D1DatabaseObject");
  if (!fs.existsSync(d1Dir)) {
    throw new Error(`Local D1 directory not found at ${d1Dir}. Run 'npm run dev' once to initialize local Miniflare state.`);
  }
  const dbFiles = fs
    .readdirSync(d1Dir)
    .filter((f) => f.endsWith(".sqlite") && f !== "metadata.sqlite");
  if (!dbFiles.length) {
    throw new Error(`No local D1 SQLite database found in ${d1Dir}.`);
  }
  for (const dbFile of dbFiles) {
    const db = new DatabaseSync(path.join(d1Dir, dbFile));
    applyMigrations(db, migrations);
    db.close();
    console.log(`Applied ${migrations.length} migrations to ${dbFile}`);
  }
} else {
  console.log("Usage: node scripts/migrate-d1.mjs [--check | --local]");
  process.exit(1);
}
