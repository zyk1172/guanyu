import assert from 'node:assert/strict';
import test from 'node:test';

import {
  canClaimAnalyzeJob,
  shouldScheduleAnalyzeJobRecovery,
} from '../lib/analyze-job-core.mjs';
import {
  ANALYSIS_JOB_POLLING_ATTEMPTS,
  getAnalysisJobElapsedSeconds,
  getAnalysisJobPollingDelay,
  getAnalysisJobResolution,
} from '../lib/analysis-job-client-core.mjs';

const now = new Date('2026-08-22T00:00:00.000Z');

test('schedules only due pending or expired running job recovery', () => {
  assert.equal(shouldScheduleAnalyzeJobRecovery({ status: 'pending', nextAttemptAt: null, now }), true);
  assert.equal(shouldScheduleAnalyzeJobRecovery({ status: 'pending', nextAttemptAt: new Date('2026-08-21T23:59:59.000Z'), now }), true);
  assert.equal(shouldScheduleAnalyzeJobRecovery({ status: 'pending', nextAttemptAt: new Date('2026-08-22T00:00:01.000Z'), now }), false);
  assert.equal(shouldScheduleAnalyzeJobRecovery({ status: 'running', leaseExpiresAt: new Date('2026-08-21T23:59:59.000Z'), now }), true);
  assert.equal(shouldScheduleAnalyzeJobRecovery({ status: 'running', leaseExpiresAt: new Date('2026-08-22T00:00:01.000Z'), now }), false);
  assert.equal(shouldScheduleAnalyzeJobRecovery({ status: 'running', leaseExpiresAt: null, now }), false);
  assert.equal(shouldScheduleAnalyzeJobRecovery({ status: 'completed', now }), false);
  assert.equal(shouldScheduleAnalyzeJobRecovery({ status: 'failed', now }), false);
});

test('claim eligibility respects retry backoff and lease expiry', () => {
  assert.equal(canClaimAnalyzeJob({ status: 'pending', nextAttemptAt: null, now }), true);
  assert.equal(canClaimAnalyzeJob({ status: 'pending', nextAttemptAt: new Date('2026-08-21T23:59:59.000Z'), now }), true);
  assert.equal(canClaimAnalyzeJob({ status: 'pending', nextAttemptAt: now, now }), true);
  assert.equal(canClaimAnalyzeJob({ status: 'pending', nextAttemptAt: new Date('2026-08-22T00:00:01.000Z'), now }), false);
  assert.equal(canClaimAnalyzeJob({ status: 'running', leaseExpiresAt: new Date('2026-08-22T00:00:01.000Z'), now }), false);
  assert.equal(canClaimAnalyzeJob({ status: 'running', leaseExpiresAt: now, now }), true);
  assert.equal(canClaimAnalyzeJob({ status: 'running', leaseExpiresAt: new Date('2026-08-21T23:59:59.000Z'), now }), true);
});

test('uses restrained polling delays and an approximately twelve-minute deadline', () => {
  assert.equal(getAnalysisJobPollingDelay(0), 2000);
  assert.equal(getAnalysisJobPollingDelay(4), 2000);
  assert.equal(getAnalysisJobPollingDelay(5), 5000);
  assert.equal(getAnalysisJobPollingDelay(144), 5000);
  assert.equal(ANALYSIS_JOB_POLLING_ATTEMPTS, 145);
  const delays = Array.from({ length: ANALYSIS_JOB_POLLING_ATTEMPTS - 1 }, (_, index) => getAnalysisJobPollingDelay(index));
  assert.equal(delays.reduce((total, delay) => total + delay, 0), 705_000);
});

test('only known server states yield progress or a terminal result', () => {
  assert.deepEqual(getAnalysisJobResolution({ status: 'pending', error: 'retry scheduled' }), { kind: 'pending' });
  assert.deepEqual(getAnalysisJobResolution({ status: 'running' }), { kind: 'running' });
  assert.deepEqual(getAnalysisJobResolution({ status: 'completed', auditId: 'audit_123' }), { kind: 'completed', auditId: 'audit_123' });
  for (const unreadable of [null, {}, { status: 'completed' }, { status: 'completed', auditId: '../other' }]) {
    assert.deepEqual(getAnalysisJobResolution(unreadable), { kind: 'unavailable' });
  }
});

test('task elapsed time comes from the original server creation time', () => {
  const createdAt = '2026-08-21T23:59:18.900Z';
  assert.equal(getAnalysisJobElapsedSeconds(createdAt, now.getTime()), 41);
  assert.equal(getAnalysisJobElapsedSeconds(createdAt, now.getTime() + 5000), 46);
  assert.equal(getAnalysisJobElapsedSeconds('2026-08-22T00:00:01.000Z', now.getTime()), 0);
  assert.equal(getAnalysisJobElapsedSeconds(null, now.getTime()), null);
  assert.equal(getAnalysisJobElapsedSeconds('invalid', now.getTime()), null);
});
