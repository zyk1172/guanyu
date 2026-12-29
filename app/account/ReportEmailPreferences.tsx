'use client';

import { useState } from 'react';
import { useUiLanguage } from '@/components/LanguageProvider';
import { Input, Panel } from '@/components/ui/controls';

export default function ReportEmailPreferences({ initialEnabled, emailVerified, hidden }: {
  initialEnabled: boolean;
  emailVerified: boolean;
  hidden: boolean;
}) {
  const { t } = useUiLanguage();
  const [enabled, setEnabled] = useState(initialEnabled);
  const [status, setStatus] = useState<'saving' | 'saved' | 'error' | null>(null);

  async function save(nextEnabled: boolean) {
    if (status === 'saving') return;
    setStatus('saving');
    try {
      const response = await fetch('/api/account/report-email', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: nextEnabled }),
      });
      if (!response.ok) throw new Error('Could not save report email preference');
      const data = await response.json();
      if (typeof data.enabled !== 'boolean') throw new Error('Invalid report email preference');
      setEnabled(data.enabled);
      setStatus('saved');
    } catch {
      setStatus('error');
    }
  }

  return <Panel hidden={hidden} aria-labelledby="report-email-title">
    <h2 id="report-email-title" className="ui-panel-title">{t('reportEmail.title')}</h2>
    <label className="text-sm font-semibold">
      <Input type="checkbox" checked={enabled} aria-describedby="report-email-hint"
        aria-disabled={status === 'saving'} onChange={event => void save(event.target.checked)} />
      {t('reportEmail.label')}
    </label>
    <p id="report-email-hint" className="text-sm text-[var(--color-text-muted)]">
      {t(emailVerified ? 'reportEmail.hint' : 'reportEmail.unverified')}
    </p>
    <div role="status" className="text-sm text-[var(--color-text-muted)]">
      {status === 'saving' && <p className="mt-2">{t('reportEmail.saving')}</p>}
      {status === 'saved' && <p className="mt-2">{t('reportEmail.saved')}</p>}
    </div>
    {status === 'error' && <p role="alert" className="mt-2 text-sm text-[var(--color-danger)]">{t('reportEmail.error')}</p>}
  </Panel>;
}
