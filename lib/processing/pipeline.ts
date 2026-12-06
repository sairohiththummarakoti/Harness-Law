export type ProcessingState =
  | 'uploaded'
  | 'quarantined'
  | 'scanning'
  | 'extracting'
  | 'ai_analysis'
  | 'ready'
  | 'rejected'
  | 'failed';

export interface ProcessingHistoryEntry {
  state: ProcessingState;
  at: string;
  eventId?: string;
  detail?: string;
}

export interface ProcessingUpdateInput {
  objectId: string;
  eventId: string;
  state: ProcessingState;
  detail?: string;
  extractedTextKey?: string;
  scanClean?: boolean;
  pages?: number;
  language?: string;
  excerpt?: string;
}

const ALLOWED_TRANSITIONS: Record<ProcessingState, ReadonlySet<ProcessingState>> = {
  uploaded: new Set(['quarantined', 'scanning', 'failed', 'rejected']),
  quarantined: new Set(['scanning', 'failed', 'rejected']),
  scanning: new Set(['extracting', 'rejected', 'failed']),
  extracting: new Set(['ai_analysis', 'ready', 'failed']),
  ai_analysis: new Set(['ready', 'failed']),
  ready: new Set([]),
  rejected: new Set([]),
  failed: new Set(['quarantined', 'scanning']),
};

export function canTransitionProcessingState(from: ProcessingState, to: ProcessingState): boolean {
  if (from === to) return true;
  return ALLOWED_TRANSITIONS[from]?.has(to) ?? false;
}

export function evidenceStatusForProcessingState(state: ProcessingState): 'ready' | 'needs_attention' | 'rejected' {
  if (state === 'ready') return 'ready';
  if (state === 'rejected') return 'rejected';
  return 'needs_attention';
}

export function applyProcessingEvent(
  metadata: Record<string, unknown>,
  update: ProcessingUpdateInput,
  now = new Date().toISOString()
): { changed: boolean; duplicate: boolean; metadata: Record<string, unknown> } {
  const history = Array.isArray(metadata.processingHistory)
    ? (metadata.processingHistory as ProcessingHistoryEntry[])
    : [];

  // Idempotency: ignore duplicate SQS/S3 event deliveries
  if (history.some(entry => entry.eventId === update.eventId)) {
    return { changed: false, duplicate: true, metadata };
  }

  const current: ProcessingState =
    typeof metadata.processingStatus === 'string' && metadata.processingStatus in ALLOWED_TRANSITIONS
      ? (metadata.processingStatus as ProcessingState)
      : 'quarantined';

  if (!canTransitionProcessingState(current, update.state)) {
    throw new Error(`Invalid processing transition from ${current} to ${update.state}`);
  }

  const nextHistory: ProcessingHistoryEntry[] = [
    ...history.slice(-24),
    {
      state: update.state,
      at: now,
      eventId: update.eventId,
      ...(update.detail ? { detail: update.detail.slice(0, 500) } : {}),
    },
  ];

  const next: Record<string, unknown> = {
    ...metadata,
    processingStatus: update.state,
    processingUpdatedAt: now,
    processingHistory: nextHistory,
    status: evidenceStatusForProcessingState(update.state),
    ...(update.extractedTextKey ? { extractedTextKey: update.extractedTextKey } : {}),
    ...(typeof update.scanClean === 'boolean' ? { scanClean: update.scanClean } : {}),
    ...(typeof update.pages === 'number' ? { pages: update.pages } : {}),
    ...(typeof update.language === 'string' ? { language: update.language } : {}),
    ...(typeof update.excerpt === 'string' ? { excerpt: update.excerpt.slice(0, 2000) } : {}),
  };

  if (update.state === 'ready') {
    delete next.issue;
  } else if (update.detail) {
    next.issue = update.detail.slice(0, 500);
  }

  return { changed: true, duplicate: false, metadata: next };
}
