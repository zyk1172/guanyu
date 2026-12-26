'use client';

import { offerCreditRecharge } from './CreditRechargeGuide';
import { useUiLanguage } from '@/components/LanguageProvider';
import { Button } from '@/components/ui/controls';
import { useActiveModel } from '@/components/useActiveModel';
import { ACTIVE_ANALYSIS_JOB_STORAGE_KEY } from '@/lib/analysis-job-client-core.mjs';
import { useState } from 'react';

export default function ReanalyzeControl({ auditId }: { auditId: string }) {
  const { t } = useUiLanguage();
  const [open, setOpen] = useState(false);
  const activeModel = useActiveModel('analysis');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  async function submit() {
    setSubmitting(true);
    setError('');
    try {
      const response = await fetch(`/api/audits/${encodeURIComponent(auditId)}/reanalyze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const data = await response.json().catch(() => ({}));
      if (response.status === 402) offerCreditRecharge();
      if (!response.ok || !data.jobId) throw new Error(data.error || t('reanalyze.failed', '无法创建重新分析任务。'));
      window.sessionStorage.setItem(ACTIVE_ANALYSIS_JOB_STORAGE_KEY, String(data.jobId));
      window.location.assign('/');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t('reanalyze.failed', '无法创建重新分析任务。'));
      setSubmitting(false);
    }
  }

  return (
    <section className="rounded-[var(--radius-card)] border border-[var(--color-border)] bg-[var(--color-surface)] p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-bold text-[var(--color-text)]">{t('reanalyze.title', '重新分析')}</h3>
          <p className="mt-0.5 text-xs text-[var(--color-text-muted)]">{t('reanalyze.description', '保留当前报告，使用所选模型生成一份新的独立报告。')}</p>
        </div>
        <Button variant="primary"
          type="button"
          disabled={submitting}
          onClick={() => open ? void submit() : setOpen(true)}
       >
          {submitting
            ? t('reanalyze.submitting', '正在创建任务…')
            : open
              ? `${t('reanalyze.confirm', '确认重新分析')} · ${activeModel.source === 'custom' ? '0' : activeModel.estimatedCost} ${t('modelSelector.credits', '点')}`
              : t('reanalyze.title', '重新分析')}
        </Button>
      </div>
      {open && (
        <div className="mt-3">
          <p className="rounded-[var(--radius-button)] border border-[var(--color-border)] bg-[var(--color-surface-muted)] px-3 py-2 text-xs text-[var(--color-text-muted)]">
            {activeModel.source === 'custom'
              ? t('modelSelector.customCharge', '本次使用自定义 API，不消耗平台点数。')
              : t('modelSelector.estimatedCharge', '预计消耗 {credits} 点；仅在任务成功后扣除。', { credits: activeModel.estimatedCost })}
          </p>
        </div>
      )}
      {error && <p className="mt-2 text-xs font-bold text-[var(--color-danger)]">{error}</p>}
    </section>
  );
}
