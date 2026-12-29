export const ACTIVE_ANALYSIS_JOB_STORAGE_KEY = 'guanyu.active-analysis-job-id';
export const ANALYSIS_JOB_POLLING_ATTEMPTS = 145;
export const ANALYSIS_JOB_STATUS_TIMEOUT_MS = 10_000;
export const ANALYSIS_JOB_MAX_STATUS_FAILURES = 3;

export function getAnalysisJobPollingDelay(attempt) {
  return Number.isInteger(attempt) && attempt >= 0 && attempt < 5 ? 2000 : 5000;
}

export function normalizeActiveAnalysisJobId(value) {
  const jobId = typeof value === 'string' ? value.trim() : '';
  return /^[A-Za-z0-9_-]{1,128}$/.test(jobId) ? jobId : null;
}

/**
 * @returns {{ kind: 'completed', auditId: string } | { kind: 'failed', error?: string } |
 * { kind: 'pending' | 'running' | 'unavailable' }}
 */
export function getAnalysisJobResolution(payload = {}) {
  const auditId = normalizeActiveAnalysisJobId(payload?.auditId);
  if (auditId) return { kind: 'completed', auditId };

  if (payload?.status === 'failed') {
    return {
      kind: 'failed',
      error: typeof payload.error === 'string' ? payload.error.trim() || undefined : undefined,
    };
  }

  if (payload?.status === 'pending' || payload?.status === 'running') return { kind: payload.status };
  return { kind: 'unavailable' };
}

export function getAnalysisJobElapsedSeconds(createdAt, now = Date.now()) {
  const start = typeof createdAt === 'string' ? Date.parse(createdAt) : NaN;
  return Number.isFinite(start) ? Math.max(0, Math.floor((now - start) / 1000)) : null;
}

export function getVerificationRoadmapStorageKey(auditId, index) {
  const normalizedAuditId = String(auditId || '').trim();
  if (!normalizedAuditId || !Number.isInteger(index) || index < 0) return null;
  return `guanyu.verification-roadmap.${normalizedAuditId}.${index}`;
}
