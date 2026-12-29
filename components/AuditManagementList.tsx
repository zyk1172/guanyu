'use client';

import { useConfirmation } from '@/components/ui/ConfirmationProvider';

import { AdminSectionHeader } from '@/components/AdminSectionFrame';
import Header from '@/components/Header';
import { useUiLanguage } from '@/components/LanguageProvider';
import { Button, ButtonLink, Input, Panel, Select } from '@/components/ui/controls';
import { relatedCoverageCopy } from '@/lib/related-coverage-copy';
import { THINKING_DEPTH_OPTIONS, getReportLanguageLabel, getThinkingDepthLabel } from '@/lib/types';
import { useSession } from 'next-auth/react';
import React, { useCallback, useEffect, useRef, useState } from 'react';

interface AuditRow {
  id: string;
  title: string;
  newsSummary: string;
  createdAt: string;
  isPublic: boolean;
  reportLanguage: string;
  reasoningDepth: string;
  analysisMode: string;
  user?: { email: string };
}

type AuditPage = { url: string; items: AuditRow[]; nextCursor: string | null };

export default function AuditManagementList({ scope, initialSearch }: { scope: 'own' | 'site'; initialSearch: string }) {
  const { confirm } = useConfirmation();
  const { status } = useSession();
  const { language, t } = useUiLanguage();
  const zh = language.startsWith('zh');
  const [page, setPage] = useState<AuditPage | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [isFetchingAudits, setIsFetchingAudits] = useState(true);
  const [selected, setSelected] = useState<string[]>([]);
  const [readError, setReadError] = useState('');
  const [mutationFeedback, setMutationFeedback] = useState<{ message: string; failed?: boolean }>();
  const [mutating, setMutating] = useState(false);
  const applying = useRef(false);
  const requestId = useRef('');
  const currentLoad = useRef<AbortController | null>(null);
  const [search, setSearch] = useState(initialSearch);
  const [submittedSearch, setSubmittedSearch] = useState(initialSearch);
  const [modeFilter, setModeFilter] = useState('');
  const [depthFilter, setDepthFilter] = useState('');
  const [publicFilter, setPublicFilter] = useState('');
  const params = new URLSearchParams({ scope, search: submittedSearch, mode: modeFilter, depth: depthFilter, isPublic: publicFilter });
  if (cursor) params.set('cursor', cursor);
  const url = `/api/audits/manage?${params}`;
  const showingPrevious = !!page && page.url !== url;
  const actionsUnavailable = !page || showingPrevious || isFetchingAudits || mutating;

  const load = useCallback(async (requestUrl: string) => {
    currentLoad.current?.abort();
    const controller = new AbortController();
    currentLoad.current = controller;
    setIsFetchingAudits(true);
    setReadError('');
    try {
      const response = await fetch(requestUrl, { signal: controller.signal });
      const result = await response.json();
      if (controller.signal.aborted) return;
      if (!response.ok) throw new Error(result.error);
      const items: AuditRow[] = result.items;
      const visibleIds = new Set(items.map(item => item.id));
      setPage({ url: requestUrl, items, nextCursor: result.nextCursor });
      setSelected(previous => previous.filter(id => visibleIds.has(id)));
    } catch (failure) {
      if (!controller.signal.aborted) setReadError(failure instanceof Error ? failure.message : 'Request failed');
    } finally {
      if (currentLoad.current === controller) {
        currentLoad.current = null;
        if (!controller.signal.aborted) setIsFetchingAudits(false);
      }
    }
  }, []);

  useEffect(() => {
    void load(url);
    return () => currentLoad.current?.abort();
  }, [load, url]);

  function changeView(nextCursor: string | null = null) {
    setCursor(nextCursor);
    setSelected([]);
    setMutationFeedback(undefined);
  }

  const handleSearchSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    if (mutating) return;
    if (search === submittedSearch) void load(url);
    else {
      changeView();
      setSubmittedSearch(search);
    }
  };

  async function apply(ids: string[], action: 'publish' | 'unpublish' | 'delete') {
    if (actionsUnavailable || applying.current || !ids.length) return;
    applying.current = true;
    try {
      if (action === 'delete' && !await confirm(zh ? `永久删除所选的 ${ids.length} 份报告？` : `Permanently delete ${ids.length} selected reports?`)) return;
      setMutating(true);
      setMutationFeedback(undefined);
      const retryKey = `${JSON.stringify([action, ids, scope])}:`;
      if (!requestId.current.startsWith(retryKey)) requestId.current = retryKey + crypto.randomUUID();
      const response = await fetch('/api/audits/batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scope, ids, action, requestId: requestId.current.slice(retryKey.length) }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      requestId.current = '';

      // A successful batch applies to every requested ID, including rows already in the target state.
      const affectedIds = new Set(ids);
      const isPublic = action === 'publish';
      const leavesView = action === 'delete' || (!!publicFilter && publicFilter !== String(isPublic));
      setPage(previous => previous?.url === url ? {
        ...previous,
        items: leavesView
          ? previous.items.filter(item => !affectedIds.has(item.id))
          : previous.items.map(item => affectedIds.has(item.id) ? { ...item, isPublic } : item),
      } : previous);
      if (leavesView) setSelected(previous => previous.filter(id => !affectedIds.has(id)));
      setMutationFeedback({ message: action === 'delete'
        ? (zh ? `已删除 ${result.changed} 份报告。` : `Reports deleted: ${result.changed}.`)
        : (zh ? `已更新 ${result.changed} 份报告的公开状态。` : `Report visibility updated: ${result.changed}.`) });
      await load(url);
    } catch (failure) {
      setMutationFeedback({ failed: true, message: failure instanceof Error ? failure.message : 'Request failed' });
    } finally {
      applying.current = false;
      setMutating(false);
    }
  }

  if (status === 'loading') {
    return <div className="min-h-screen grid place-items-center">{t('myAudits.loading')}</div>;
  }

  const getDepthLabel = (depth: string) => getThinkingDepthLabel(depth, language);
  let listStatus = mutationFeedback?.failed ? '' : mutationFeedback?.message;
  if (showingPrevious) {
    listStatus = isFetchingAudits
      ? (zh ? '正在读取新结果，暂时显示上一批报告。' : 'Loading new results. Showing the previous reports.')
      : (zh ? '当前显示上一批报告。' : 'Showing the previous reports.');
  } else if (isFetchingAudits) {
    listStatus = page ? (zh ? '正在更新报告列表…' : 'Refreshing reports…') : t('myAudits.loadingHistory');
  }

  const getModeLabel = (mode: string) => {
    switch (mode) {
      case 'quick': return t('myAudits.historyQuick');
      case 'deep': return t('myAudits.analysis');
      default: return mode;
    }
  };

  return (
    <main className="workspace-page pb-12">
      <Header />

      <div id="main-content" tabIndex={-1} className={`workspace-container workspace-content ${scope === 'site' ? 'space-y-4' : 'space-y-6'}`}>
        {scope === 'site' ? <AdminSectionHeader section="audits" /> : (
          <div>
            <h1 className="ui-page-title">{t('myAudits.title')}</h1>
            <p className="text-xs text-[var(--color-text-muted)]">{t('myAudits.description')}</p>
            <p className="mt-2 text-sm text-[var(--color-text-muted)]">{relatedCoverageCopy(language).listHint}</p>
          </div>
        )}

        {/* 紧凑型筛选工具栏 */}
        <Panel as="div" className="space-y-3">
          <form onSubmit={handleSearchSubmit} className="flex gap-2">
            <Input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t('myAudits.searchPlaceholder')}
              aria-label={t('myAudits.searchPlaceholder')}
              className="flex-1"
           />
            <Button variant="primary"
              type="submit" disabled={mutating}
           >
              {t('myAudits.search')}
            </Button>
          </form>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1 text-xs">
            <div className="space-y-2">
              <label htmlFor="audit-modeFilter" className="ui-label block text-[var(--color-text-muted)]">{t('myAudits.type')}</label>
              <Select
                id="audit-modeFilter"
                value={modeFilter}
                onChange={(event) => { changeView(); setModeFilter(event.target.value); }}
                disabled={mutating}
                className="w-full"
             >
                <option value="">{t('myAudits.allModes')}</option>
                <option value="quick">{t('myAudits.historyQuick')}</option>
                <option value="deep">{t('myAudits.analysis')}</option>
              </Select>
            </div>

            <div className="space-y-2">
              <label htmlFor="audit-depthFilter" className="ui-label block text-[var(--color-text-muted)]">{t('myAudits.thinkingDepth')}</label>
              <Select
                id="audit-depthFilter"
                value={depthFilter}
                onChange={(event) => { changeView(); setDepthFilter(event.target.value); }}
                disabled={mutating}
                className="w-full"
             >
                <option value="">{t('myAudits.allDepths')}</option>
                <option value="quick">{language === 'en-US' ? 'Quick' : '快速'}</option>
                {THINKING_DEPTH_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>{t(`thinking.${option.value}`)}</option>
                ))}
              </Select>
            </div>

            <div className="space-y-2">
              <label htmlFor="audit-publicFilter" className="ui-label block text-[var(--color-text-muted)]">{t('myAudits.visibility')}</label>
              <Select
                id="audit-publicFilter"
                value={publicFilter}
                onChange={(event) => { changeView(); setPublicFilter(event.target.value); }}
                disabled={mutating}
                className="w-full"
             >
                <option value="">{t('myAudits.allVisibility')}</option>
                <option value="true">{t('common.public')}</option>
                <option value="false">{t('common.private')}</option>
              </Select>
            </div>
          </div>
        </Panel>

        <p role="status" className="min-h-5 text-sm leading-5 text-[var(--color-text-muted)]">{listStatus}</p>
        {readError && <p role="alert">{readError} <Button variant="ghost" disabled={mutating} onClick={() => void load(url)}>{zh ? '重试读取' : 'Retry loading'}</Button></p>}
        {mutationFeedback?.failed && <p role="alert" className="text-sm text-[var(--color-danger)]">{mutationFeedback.message}</p>}
        {!!selected.length && <div className="flex flex-wrap items-center gap-2">
          <span>{zh ? `已选 ${selected.length} 份报告` : `${selected.length} reports selected`}</span>
          <Button aria-disabled={actionsUnavailable} onClick={() => void apply(selected, 'publish')}>{zh ? '公开所选' : 'Publish selected'}</Button>
          <Button aria-disabled={actionsUnavailable} onClick={() => void apply(selected, 'unpublish')}>{zh ? '撤回所选' : 'Unpublish selected'}</Button>
          <Button variant="danger" aria-disabled={actionsUnavailable} onClick={() => void apply(selected, 'delete')}>{zh ? '删除所选' : 'Delete selected'}</Button>
        </div>}
        {page && (page.items.length === 0 ? (
          <div aria-busy={isFetchingAudits} className="bg-[var(--color-surface)] p-12 text-center text-xs text-[var(--color-text-subtle)] rounded-xl border border-dashed border-[var(--color-border)]">
            {t('myAudits.empty')}
          </div>
        ) : (
          <div aria-busy={isFetchingAudits} inert={showingPrevious} className="grid grid-cols-1 gap-3.5">
            {page.items.map((audit) => (
              <Panel as="div"
                key={audit.id}
                className="flex flex-col md:flex-row md:items-center justify-between gap-4 transition"
             >
                <div className="min-w-0 space-y-1 [overflow-wrap:anywhere] md:max-w-2xl">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="ui-badge text-[var(--color-link)] bg-[var(--color-primary-soft)]">
                      {t('myAudits.thinking', undefined, { depth: getDepthLabel(audit.reasoningDepth) })}
                    </span>
                    <span className="ui-badge text-[var(--color-text-muted)] bg-[var(--color-surface)]">
                      {getModeLabel(audit.analysisMode)}
                    </span>
                    <span className="ui-badge text-[var(--color-link)] bg-[var(--color-primary-soft)]">
                      {getReportLanguageLabel(audit.reportLanguage, language)}
                    </span>
                    <span className="text-xxs text-[var(--color-text-subtle)] font-semibold">{new Date(audit.createdAt).toLocaleDateString(language)}</span>
                  </div>
                  {audit.user && <p>{audit.user.email}</p>}
                  <h4 className="text-sm font-bold text-[var(--color-text)]">{audit.title}</h4>
                  <p className="text-xs text-[var(--color-text-muted)] line-clamp-1">{audit.newsSummary}</p>
                </div>

                <div className="flex items-center gap-2.5 justify-end text-xs font-bold flex-wrap">
                  <label className="flex min-h-11 items-center gap-2">
                    <Input type="checkbox" checked={selected.includes(audit.id)} disabled={mutating} aria-label={zh ? `选择 ${audit.title}` : `Select ${audit.title}`}
                      onChange={event => setSelected(previous => event.target.checked ? [...previous, audit.id] : previous.filter(id => id !== audit.id))} />
                    {zh ? '选择' : 'Select'}
                  </label>
                  <Button variant="secondary" aria-disabled={actionsUnavailable} aria-pressed={audit.isPublic}
                    onClick={() => void apply([audit.id], audit.isPublic ? 'unpublish' : 'publish')}
                 >
                    {audit.isPublic ? t('common.public') : t('common.private')}
                  </Button>

                  <ButtonLink variant="primary"
                    href={`/audits/${audit.id}`}
                 >
                    {t('common.viewDetails')}
                  </ButtonLink>

                  <Button variant="danger"
                    aria-disabled={actionsUnavailable} onClick={() => void apply([audit.id], 'delete')}
                 >
                    {t('common.delete')}
                  </Button>
                </div>
              </Panel>
            ))}
          </div>
        ))}
        <nav className="flex flex-wrap gap-2" aria-label={zh ? '报告分页' : 'Report pages'}>
          <Button disabled={isFetchingAudits || mutating} onClick={() => {
            if (!cursor) void load(url);
            else changeView();
          }}>{zh ? '返回首页' : 'First page'}</Button>
          {page?.nextCursor && <Button disabled={actionsUnavailable} onClick={() => changeView(page.nextCursor)}>{zh ? '下一页' : 'Next page'}</Button>}
        </nav>
      </div>
    </main>
  );
}
