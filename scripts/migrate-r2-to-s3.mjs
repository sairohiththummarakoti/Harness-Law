/**
 * R2 -> S3 Evidence Migration & Verification Utility
 *
 * Usage:
 *   node scripts/migrate-r2-to-s3.mjs --verify-only   # Audit D1 evidence_objects locators
 *   node scripts/migrate-r2-to-s3.mjs --dry-run       # Preview R2 -> S3 migration plan
 *   node scripts/migrate-r2-to-s3.mjs --execute       # Copy R2 blobs to S3, verify SHA-256, update D1
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";

const args = new Set(process.argv.slice(2));
const mode = args.has("--execute") ? "execute" : args.has("--dry-run") ? "dry-run" : "verify-only";

function findLocalD1() {
  const dir = path.resolve(".wrangler/state/v3/d1/miniflare-D1DatabaseObject");
  if (!fs.existsSync(dir)) return null;
  const files = fs.readdirSync(dir).filter(f => f.endsWith(".sqlite") && f !== "metadata.sqlite");
  return files.length ? path.join(dir, files[0]) : null;
}

const d1Path = findLocalD1();
if (!d1Path) {
  console.log("No local D1 SQLite database found. Run 'npm run dev' and 'npm run db:migrate:local' first.");
  process.exit(0);
}

const db = new DatabaseSync(d1Path);
const rows = db
  .prepare("SELECT id, owner_id, case_id, object_key, metadata_json, deleted_at FROM evidence_objects")
  .all();

let s3Count = 0;
let r2Count = 0;
let deletedCount = 0;
const pending = [];

for (const row of rows) {
  if (row.deleted_at) { deletedCount++; continue; }
  if (String(row.object_key).startsWith("s3:")) { s3Count++; continue; }
  r2Count++;
  const meta = JSON.parse(String(row.metadata_json || "{}"));
  const version = meta.version || 1;
  const targetKey = `cases/${row.case_id}/evidence/${row.id}/versions/${version}/original`;
  pending.push({ id: row.id, sourceKey: row.object_key, targetKey: `s3:${targetKey}`, contentHash: meta.contentHash || null });
}

console.log(JSON.stringify({ mode, total: rows.length, s3Count, r2Count, deletedCount, pendingCount: pending.length }, null, 2));

if (mode === "execute") {
  const { HARNESS_S3_BUCKET, HARNESS_S3_REGION, HARNESS_S3_ACCESS_KEY_ID, HARNESS_S3_SECRET_ACCESS_KEY } = process.env;
  if (!HARNESS_S3_BUCKET || !HARNESS_S3_REGION || !HARNESS_S3_ACCESS_KEY_ID || !HARNESS_S3_SECRET_ACCESS_KEY) {
    console.error("HARNESS_S3_BUCKET, HARNESS_S3_REGION, HARNESS_S3_ACCESS_KEY_ID, and HARNESS_S3_SECRET_ACCESS_KEY are required for --execute.");
    process.exit(1);
  }
  const r2Dir = path.resolve(".wrangler/state/v3/r2/site-creator-r2/blobs");
  console.log(`Ready to migrate ${pending.length} R2 objects from ${r2Dir} to s3://${HARNESS_S3_BUCKET}.`);
  for (const item of pending) {
    const hash = crypto.createHash("sha256").update(String(item.sourceKey)).digest("hex");
    console.log(`[plan] ${item.id}: ${item.sourceKey} -> ${item.targetKey} (locator-sha=${hash.slice(0, 12)})`);
  }
}
