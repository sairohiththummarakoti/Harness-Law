import assert from 'node:assert/strict';
import test from 'node:test';
import { applyProcessingEvent, canTransitionProcessingState } from '../lib/processing/pipeline.ts';

test('enforces valid processing state transitions', () => {
  assert.equal(canTransitionProcessingState('uploaded', 'quarantined'), true);
  assert.equal(canTransitionProcessingState('quarantined', 'scanning'), true);
  assert.equal(canTransitionProcessingState('scanning', 'extracting'), true);
  assert.equal(canTransitionProcessingState('extracting', 'ai_analysis'), true);
  assert.equal(canTransitionProcessingState('ai_analysis', 'ready'), true);
  assert.equal(canTransitionProcessingState('scanning', 'rejected'), true);
  assert.equal(canTransitionProcessingState('uploaded', 'ready'), false);
  assert.equal(canTransitionProcessingState('rejected', 'ready'), false);
});

test('handles S3/SQS processing events idempotently and updates evidence status', () => {
  let meta: Record<string, unknown> = { status: 'needs_attention', processingStatus: 'quarantined' };

  const scan = applyProcessingEvent(meta, {
    objectId: 'ev-1',
    eventId: 'sqs-1',
    state: 'scanning',
    detail: 'Scanning uploaded bytes',
  }, '2026-11-30T10:00:00Z');
  assert.equal(scan.changed, true);
  assert.equal(scan.duplicate, false);
  meta = scan.metadata;

  // Duplicate SQS delivery must be a no-op
  const dup = applyProcessingEvent(meta, {
    objectId: 'ev-1',
    eventId: 'sqs-1',
    state: 'scanning',
  }, '2026-11-30T10:00:05Z');
  assert.equal(dup.changed, false);
  assert.equal(dup.duplicate, true);

  // Reject malware
  const rej = applyProcessingEvent(meta, {
    objectId: 'ev-1',
    eventId: 'sqs-2',
    state: 'rejected',
    scanClean: false,
    detail: 'Malware signature detected',
  }, '2026-11-30T10:01:00Z');
  assert.equal(rej.metadata.status, 'rejected');
  assert.equal(rej.metadata.processingStatus, 'rejected');
  assert.equal((rej.metadata.processingHistory as unknown[]).length, 2);
});
