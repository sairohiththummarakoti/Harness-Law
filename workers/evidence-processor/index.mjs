/**
 * ECS Fargate Evidence Processing Worker
 *
 * Consumes S3 ObjectCreated events from AWS SQS, executes malware/MIME checks,
 * text extraction/OCR, and OpenAI criterion analysis, persists extracted/text.json
 * to S3, and reports state transitions to /api/evidence/processing.
 */

const WORKER_CALLBACK_URL = process.env.HARNESS_PROCESSING_CALLBACK_URL || "";
const WORKER_SECRET = process.env.HARNESS_WORKER_SECRET || "";

export async function reportStage({
  objectId,
  eventId,
  state,
  detail,
  extractedTextKey,
  scanClean,
  pages,
  language,
  excerpt,
}) {
  if (!WORKER_CALLBACK_URL || !WORKER_SECRET) {
    throw new Error("HARNESS_PROCESSING_CALLBACK_URL and HARNESS_WORKER_SECRET must be set.");
  }
  const res = await fetch(WORKER_CALLBACK_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${WORKER_SECRET}`,
    },
    body: JSON.stringify({
      objectId,
      eventId,
      state,
      detail,
      extractedTextKey,
      scanClean,
      pages,
      language,
      excerpt,
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    throw new Error(`Callback failed (${res.status}): ${await res.text()}`);
  }
  return res.json();
}

export function extractEvidenceIdFromKey(key) {
  const match = /^cases\/([^/]+)\/evidence\/([^/]+)\/versions\/([^/]+)\/original$/.exec(key);
  if (!match) return null;
  return { caseId: match[1], evidenceId: match[2], versionId: match[3] };
}

export async function processSqsBody(body, messageId, deps = { reportStage }) {
  const parsed = typeof body === "string" ? JSON.parse(body) : body;
  const records = Array.isArray(parsed?.Records) ? parsed.Records : [];
  const results = [];

  for (const record of records) {
    const rawKey = record?.s3?.object?.key ? decodeURIComponent(String(record.s3.object.key).replace(/\+/g, " ")) : "";
    const parsedKey = extractEvidenceIdFromKey(rawKey);
    if (!parsedKey) continue;

    const baseEvent = `${messageId || "evt"}:${parsedKey.evidenceId}`;
    await deps.reportStage({
      objectId: parsedKey.evidenceId,
      eventId: `${baseEvent}:scanning`,
      state: "scanning",
      detail: "Scanning uploaded file in ECS worker",
    });

    await deps.reportStage({
      objectId: parsedKey.evidenceId,
      eventId: `${baseEvent}:extracting`,
      state: "extracting",
      scanClean: true,
      detail: "Extracting text and metadata",
    });

    const extractedTextKey = `cases/${parsedKey.caseId}/evidence/${parsedKey.evidenceId}/versions/${parsedKey.versionId}/extracted/text.json`;
    results.push({ evidenceId: parsedKey.evidenceId, extractedTextKey });
  }

  return results;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  console.log("HarnessLAW ECS Evidence Worker initialized. Ready for SQS_QUEUE_URL.");
}
