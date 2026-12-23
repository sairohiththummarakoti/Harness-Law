import assert from 'node:assert/strict';
import test from 'node:test';
import { buildEvidenceObjectKey, buildGeneratedArtifactKey, presignS3GetUrl, presignS3PutUrl } from '../lib/storage/s3-presign.ts';

const cfg = {
  bucket: 'harnesslaw-dev-evidence',
  region: 'us-east-1',
  accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
  secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
};

test('builds PII-free S3 object keys for evidence and artifacts', () => {
  assert.equal(
    buildEvidenceObjectKey({ caseId: 'case-123', evidenceId: 'ev-456', versionId: 2, kind: 'original' }),
    'cases/case-123/evidence/ev-456/versions/2/original'
  );
  assert.equal(
    buildEvidenceObjectKey({ caseId: 'case-123', evidenceId: 'ev-456', versionId: 2, kind: 'extracted' }),
    'cases/case-123/evidence/ev-456/versions/2/extracted/text.json'
  );
  assert.equal(
    buildGeneratedArtifactKey('case-123', 'art-789'),
    'cases/case-123/generated/art-789/document.pdf'
  );
});

test('generates bounded SigV4 presigned PUT and GET URLs', async () => {
  const nowMs = Date.UTC(2026, 10, 30, 12, 0, 0);
  const put = await presignS3PutUrl(cfg, {
    key: 'cases/case-1/evidence/ev-1/versions/1/original',
    contentType: 'application/pdf',
    expiresInSeconds: 300,
    nowMs,
  });
  const putUrl = new URL(put.url);
  assert.equal(putUrl.origin, 'https://harnesslaw-dev-evidence.s3.us-east-1.amazonaws.com');
  assert.equal(putUrl.searchParams.get('X-Amz-Algorithm'), 'AWS4-HMAC-SHA256');
  assert.equal(putUrl.searchParams.get('X-Amz-Expires'), '300');
  assert.equal(putUrl.searchParams.get('X-Amz-SignedHeaders'), 'content-type;host');
  assert.match(putUrl.searchParams.get('X-Amz-Signature') ?? '', /^[a-f0-9]{64}$/);

  const get = await presignS3GetUrl(cfg, {
    key: 'cases/case-1/evidence/ev-1/versions/1/original',
    versionId: 'v123',
    filename: 'award.pdf',
    expiresInSeconds: 99999,
    nowMs,
  });
  const getUrl = new URL(get.url);
  assert.equal(getUrl.searchParams.get('X-Amz-Expires'), '900'); // capped at 15 min
  assert.equal(getUrl.searchParams.get('versionId'), 'v123');
  assert.equal(getUrl.searchParams.get('response-content-disposition'), 'attachment; filename="award.pdf"');
});

test('presigned GET with a file name matches botocore (SigV4 sorts by byte, not locale)', async () => {
  const { presignS3GetUrl: presign } = await import('../lib/storage/s3-presign.ts');
  const { url } = await presign(
    { bucket: 'harnesslaw-prod-evidence', region: 'us-east-2', accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY' } as never,
    { key: 'users/abc/harness-documents/a.pdf', filename: 'a.pdf', inline: true, expiresInSeconds: 600, nowMs: Date.UTC(2026, 11, 16, 9, 52, 35) });
  // reference: botocore S3SigV4QueryAuth with the same inputs and time
  assert.equal(new URL(url).searchParams.get('X-Amz-Signature'), '532b81ac0715ec5ccae684ac8bae306579729572acd578043b8098a3661439a8');
});
