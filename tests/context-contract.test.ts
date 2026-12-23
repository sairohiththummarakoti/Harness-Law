import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { contextMessage, contextSnapshot, serializeContextJob } from '../lib/context-management/contract.ts';

const fixtures = new URL('../document-pipeline/tests/fixtures/', import.meta.url);
const read = (file: string) => readFileSync(new URL(file, fixtures), 'utf8').trim();
const bytes = read('context-v1.json');
const valid = JSON.parse(bytes);
const current = { scopeRef: valid.scopeRef, caseId: valid.caseId, revision: valid.revision };

test('server snapshot UTF-8 bytes are stable across key order and separate from queue bytes', async () => {
  const reversed = Object.fromEntries(Object.entries(valid).reverse());
  const job = await serializeContextJob(valid.runRef, async ref => {
    assert.equal(ref, valid.runRef);
    return { current, snapshot: reversed };
  });
  assert.deepEqual(Buffer.from(job.snapshot), Buffer.from(bytes));
  const message = { schemaVersion: 'context.v1', runRef: valid.runRef };
  assert.equal(new TextDecoder().decode(job.message), JSON.stringify(message));
  assert.equal(contextMessage.safeParse(valid).success, false);
  assert.equal(contextMessage.safeParse({ ...message, scopeRef: valid.scopeRef }).success, false);
  await assert.rejects(serializeContextJob(valid.scopeRef, async () => ({ current, snapshot: valid })), /inconsistent_binding/);
  for (const change of [{ scopeRef: valid.runRef }, { caseId: 'other' }, { revision: 9 }]) {
    await assert.rejects(serializeContextJob(valid.runRef, async () => ({
      current: { ...current, ...change }, snapshot: valid,
    })), /inconsistent_binding/);
  }
  await assert.rejects(serializeContextJob(valid.runRef, async () => null));
});

test('absent provenance stays unknown', () => {
  const copy = structuredClone(valid);
  assert.equal(contextSnapshot.parse(copy).source.derived?.locator?.page, null);
  copy.source.derived.locator = null;
  assert.equal(contextSnapshot.parse(copy).source.derived?.locator, null);
  copy.source.derived = copy.policy = copy.selection.folderId = null;
  assert.equal(contextSnapshot.parse(copy).source.derived, null);
});

for (const [path, value] of JSON.parse(read('context-invalid.json'))) {
  test(`reject invalid context binding: ${path}`, () => {
    const copy = structuredClone(valid);
    const keys = path.split('.');
    const key = keys.pop();
    const parent = keys.reduce((item: Record<string, unknown>, name: string) => item[name], copy);
    if (value === undefined) delete parent[key];
    else parent[key] = value;
    assert.equal(contextSnapshot.safeParse(copy).success, false);
  });
}
