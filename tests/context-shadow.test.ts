import assert from 'node:assert/strict';
import test from 'node:test';
import { dispatchContextShadow } from '../lib/context-management/shadow.ts';
import { assignment, fixture } from './fixtures/context-portal.ts';

test('absent opt-in does no work and leaves existing messages and state untouched', async () => {
  const f = await fixture(1);
  const existing = { messages: ['ask', 'folder', 'upload'], outputs: ['unchanged'] };
  const before = structuredClone({ existing, state: f.state });
  assert.equal(await dispatchContextShadow(f.context, existing), undefined);
  assert.deepEqual({ existing, state: f.state }, before);
  assert.equal(f.stored.size + f.tracker.reads, 0);
});

test('only scoped queue bytes cross the transport and denial prevents dispatch', async () => {
  const f = await fixture(1);
  let sends = 0;
  const send = async (bytes: Uint8Array) => {
    sends++;
    assert.deepEqual(JSON.parse(new TextDecoder().decode(bytes)), {
      schemaVersion: 'context.v2', runRef: assignment.runRef,
    });
  };
  const job = { ...assignment, stage: 'evidence_review' };
  await dispatchContextShadow(f.context, job, { enabled: true, send });
  f.tracker.actor = 'unauthorized';
  await assert.rejects(dispatchContextShadow(f.context, job, { enabled: true, send }), /DENIED/);
  assert.equal(sends, 1);
});
