import type { S3Config } from '../integrations/provider-contracts.ts';

const encoder = new TextEncoder();
const hex = (bytes: Uint8Array) => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
const buffer = (bytes: Uint8Array) => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
const uriEncode = (value: string) => encodeURIComponent(value).replace(/[!'()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', buffer(bytes))));
}

async function hmac(key: Uint8Array, message: string): Promise<Uint8Array> {
  const imported = await crypto.subtle.importKey('raw', buffer(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', imported, buffer(encoder.encode(message))));
}

/** SigV4 sorts by byte value: "X-Amz-..." comes before "response-..." (localeCompare ignores case). */
const byCodePoint = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function validateBucketAndKey(config: S3Config, key: string) {
  if (!config.bucket || !config.region || !config.accessKeyId || !config.secretAccessKey || !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(config.bucket)) {
    throw new Error('Private S3 storage is not configured.');
  }
  if (!/^[A-Za-z0-9/_\-.]{1,512}$/.test(key) || key.startsWith('/') || key.split('/').some(part => !part || part === '.' || part === '..')) {
    throw new Error('A valid opaque storage key is required.');
  }
}

function resolveEndpoint(config: S3Config): URL {
  const url = new URL(config.endpoint || (config.accelerate ? `https://${config.bucket}.s3-accelerate.amazonaws.com` : `https://${config.bucket}.s3.${config.region}.amazonaws.com`));
  if (url.protocol !== 'https:' || url.username || url.password || url.hash || url.search || url.pathname !== '/') {
    throw new Error('The S3 endpoint must be a clean HTTPS origin.');
  }
  return url;
}

function sanitizeSegment(value: string): string {
  const cleaned = value.trim().replace(/[^A-Za-z0-9_.-]/g, '-');
  if (!cleaned || cleaned === '.' || cleaned === '..') throw new Error('Invalid key segment.');
  return cleaned.slice(0, 128);
}

/** Builds PII-free S3 object keys per target architecture. */
export function buildEvidenceObjectKey(params: {
  caseId: string;
  evidenceId: string;
  versionId: number | string;
  kind: 'original' | 'extracted';
}): string {
  const caseId = sanitizeSegment(params.caseId);
  const evidenceId = sanitizeSegment(params.evidenceId);
  const versionId = sanitizeSegment(String(params.versionId));
  return params.kind === 'extracted'
    ? `cases/${caseId}/evidence/${evidenceId}/versions/${versionId}/extracted/text.json`
    : `cases/${caseId}/evidence/${evidenceId}/versions/${versionId}/original`;
}

export function buildGeneratedArtifactKey(caseId: string, artifactId: string): string {
  return `cases/${sanitizeSegment(caseId)}/generated/${sanitizeSegment(artifactId)}/document.pdf`;
}

async function signPresignedUrl(
  config: S3Config,
  opts: {
    method: 'GET' | 'PUT' | 'HEAD';
    key: string;
    expiresInSeconds?: number;
    nowMs?: number;
    extraQuery?: Record<string, string>;
    signedHeaders?: Record<string, string>;
  }
): Promise<string> {
  validateBucketAndKey(config, opts.key);
  const endpoint = resolveEndpoint(config);
  const expires = Math.max(60, Math.min(900, Math.floor(opts.expiresInSeconds ?? 300)));
  const timestamp = new Date(opts.nowMs ?? Date.now()).toISOString().replace(/[:-]|\.\d{3}/g, '');
  const date = timestamp.slice(0, 8);
  const scope = `${date}/${config.region}/s3/aws4_request`;
  const path = '/' + (config.endpoint ? uriEncode(config.bucket) + '/' : '') + opts.key.split('/').map(uriEncode).join('/');

  const headerEntries: [string, string][] = [
    ['host', endpoint.host] as [string, string],
    ...Object.entries(opts.signedHeaders ?? {}).map(([k, v]): [string, string] => [k.toLowerCase(), v.trim().replace(/\s+/g, ' ')]),
  ].sort(([a], [b]) => byCodePoint(a, b));
  const signedHeadersList = headerEntries.map(([k]) => k).join(';');
  const canonicalHeaders = headerEntries.map(([k, v]) => `${k}:${v}\n`).join('');

  const queryParams: [string, string][] = [
    ['X-Amz-Algorithm', 'AWS4-HMAC-SHA256'] as [string, string],
    ['X-Amz-Credential', `${config.accessKeyId}/${scope}`] as [string, string],
    ['X-Amz-Date', timestamp] as [string, string],
    ['X-Amz-Expires', String(expires)] as [string, string],
    ['X-Amz-SignedHeaders', signedHeadersList] as [string, string],
    ...(config.sessionToken ? [['X-Amz-Security-Token', config.sessionToken] as [string, string]] : []),
    ...Object.entries(opts.extraQuery ?? {}).map(([k, v]): [string, string] => [k, v]),
  ].sort(([a], [b]) => byCodePoint(a, b));

  const canonicalQuery = queryParams.map(([k, v]) => `${uriEncode(k)}=${uriEncode(v)}`).join('&');
  const canonicalRequest = [opts.method, path, canonicalQuery, canonicalHeaders, signedHeadersList, 'UNSIGNED-PAYLOAD'].join('\n');
  const stringToSign = `AWS4-HMAC-SHA256\n${timestamp}\n${scope}\n${await sha256Hex(encoder.encode(canonicalRequest))}`;

  const dateKey = await hmac(encoder.encode(`AWS4${config.secretAccessKey}`), date);
  const regionKey = await hmac(dateKey, config.region);
  const serviceKey = await hmac(regionKey, 's3');
  const signingKey = await hmac(serviceKey, 'aws4_request');
  const signature = hex(await hmac(signingKey, stringToSign));

  return `${endpoint.origin}${path}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}

export async function presignS3PutUrl(
  config: S3Config,
  params: { key: string; contentType: string; expiresInSeconds?: number; nowMs?: number }
): Promise<{ url: string; headers: Record<string, string>; expiresInSeconds: number }> {
  const expiresInSeconds = Math.max(60, Math.min(900, Math.floor(params.expiresInSeconds ?? 300)));
  const headers = { 'Content-Type': params.contentType };
  const url = await signPresignedUrl(config, {
    method: 'PUT',
    key: params.key,
    expiresInSeconds,
    nowMs: params.nowMs,
    signedHeaders: { 'content-type': params.contentType },
  });
  return { url, headers, expiresInSeconds };
}

export async function presignS3GetUrl(
  config: S3Config,
  params: { key: string; versionId?: string; filename?: string; expiresInSeconds?: number; nowMs?: number; inline?: boolean }
): Promise<{ url: string; expiresInSeconds: number }> {
  const expiresInSeconds = Math.max(60, Math.min(900, Math.floor(params.expiresInSeconds ?? 300)));
  const extraQuery: Record<string, string> = {};
  if (params.versionId) extraQuery.versionId = params.versionId;
  if (params.filename) {
    const safe = params.filename.replace(/["\\\r\n]/g, '_').slice(0, 180) || 'document';
    extraQuery['response-content-disposition'] = `${params.inline ? 'inline' : 'attachment'}; filename="${safe}"`;
    if (params.inline) extraQuery['response-content-type'] = 'application/pdf';
  }
  const url = await signPresignedUrl(config, {
    method: 'GET',
    key: params.key,
    expiresInSeconds,
    nowMs: params.nowMs,
    extraQuery,
  });
  return { url, expiresInSeconds };
}

/** Browser PUT straight to S3 for an evidence original. Everything the portal's own writer sets is signed, so
 * S3 refuses the upload unless the browser sends exactly these headers: create-only (If-None-Match), the
 * SHA-256 the portal reserved (x-amz-meta-sha256, read back on every open) and S3's own checksum of the bytes. */
export async function presignEvidencePutUrl(
  config: S3Config,
  params: { key: string; sha256Hex: string; expiresInSeconds?: number; nowMs?: number }
): Promise<{ url: string; headers: Record<string, string>; expiresInSeconds: number }> {
  if (!/^[a-f0-9]{64}$/.test(params.sha256Hex)) throw new Error('Invalid SHA-256.');
  const expiresInSeconds = Math.max(60, Math.min(900, Math.floor(params.expiresInSeconds ?? 900)));
  const checksum = btoa(String.fromCharCode(...params.sha256Hex.match(/../g)!.map(h => parseInt(h, 16))));
  const headers = { 'Content-Type': 'application/octet-stream', 'If-None-Match': '*', 'x-amz-meta-sha256': params.sha256Hex, 'x-amz-checksum-sha256': checksum };
  const url = await signPresignedUrl(config, {
    method: 'PUT', key: params.key, expiresInSeconds, nowMs: params.nowMs,
    signedHeaders: Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])),
  });
  return { url, headers, expiresInSeconds };
}

/** Server-side HEAD of an object: size, version and the x-amz-meta-sha256 it was stored with. */
export async function presignS3HeadUrl(config: S3Config, params: { key: string; nowMs?: number }): Promise<{ url: string; headers: Record<string, string> }> {
  const url = await signPresignedUrl(config, { method: 'HEAD', key: params.key, expiresInSeconds: 60, nowMs: params.nowMs });
  return { url, headers: {} };
}
