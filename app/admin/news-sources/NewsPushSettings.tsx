'use client';

import { useState, type FormEvent } from 'react';
import { useConfirmation } from '@/components/ui/ConfirmationProvider';
import { Button, Input, Panel } from '@/components/ui/controls';
import type { NewsPushProvider } from '@/lib/news-push-settings';

type State = { provider: NewsPushProvider; enabled: boolean };

function PushProvider({ state }: { state: State }) {
  const { confirm } = useConfirmation();
  const [enabled, setEnabled] = useState(state.enabled);
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [failed, setFailed] = useState(false);
  const name = state.provider === 'muse' ? 'Muse' : 'Dot';
  const id = 'push-token-' + state.provider;

  async function update(value: string | null) {
    setBusy(true);
    setMessage('');
    setFailed(false);
    try {
      const response = await fetch('/api/admin/news-push', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: state.provider, token: value }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || '保存密钥失败。');
      setEnabled(result.enabled);
      setToken('');
      setMessage(result.enabled ? '密钥已保存。' : '已停用推送。');
    } catch (error) {
      setFailed(true);
      setMessage(error instanceof Error ? error.message : '暂时无法保存，请稍后重试。');
    } finally {
      setBusy(false);
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (enabled && !await confirm('更换 ' + name + ' 的推送密钥？保存后，该来源的旧密钥立即失效。')) return;
    await update(token);
  }

  async function disable() {
    if (await confirm('停用 ' + name + ' 推送？该来源将停止接收推送，其已收录条目也会从首页隐藏。')) {
      await update(null);
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(token);
      setFailed(false);
      setMessage('已复制当前输入的新密钥。');
    } catch {
      setFailed(true);
      setMessage('无法访问剪贴板。可以粘贴由你在本地生成的密钥。');
    }
  }

  return <form onSubmit={save} className="min-w-0 space-y-3">
    <div>
      <h3 className="font-semibold">{name}</h3>
      <p className="text-sm text-[var(--color-text-muted)]">
        {enabled ? '已启用' : '未启用'} · <code className="break-all">/api/news/ingest/{state.provider}</code>
      </p>
    </div>
    <div className="space-y-2">
      <label htmlFor={id} className="ui-label ui-field-label">新推送密钥</label>
      <Input id={id} type="password" autoComplete="new-password" value={token} minLength={32} maxLength={256}
        disabled={busy} onChange={event => setToken(event.target.value)} required />
    </div>
    <div className="flex flex-wrap gap-2">
      <Button disabled={busy} onClick={() => {
        setToken(Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, '0')).join(''));
        setFailed(false);
        setMessage('');
      }}>生成密钥</Button>
      <Button disabled={busy || !token} onClick={() => void copy()}>复制</Button>
      <Button type="submit" variant="primary" busy={busy} disabled={token.trim().length < 32}>{busy ? '正在保存…' : '保存密钥'}</Button>
      {enabled && <Button variant="danger-ghost" disabled={busy} onClick={() => void disable()}>停用</Button>}
    </div>
    {message && <p role={failed ? 'alert' : 'status'} className={failed ? 'text-sm text-[var(--color-danger)]' : 'text-sm text-[var(--color-text-muted)]'}>{message}</p>}
  </form>;
}

export default function NewsPushSettings({ states }: { states: State[] }) {
  return <Panel id="news-push" className="space-y-4 scroll-mt-24">
    <h2 className="ui-panel-title">外部热点推送</h2>
    <p className="text-sm text-[var(--color-text-muted)]">先把新密钥复制到对应运行器，再保存。密钥至少 32 个字符。已保存的密钥无法查看，可以换新。</p>
    <div className="grid gap-6 md:grid-cols-2">
      {states.map(state => <PushProvider key={state.provider} state={state} />)}
    </div>
  </Panel>;
}
