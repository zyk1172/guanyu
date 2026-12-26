'use client';

import { useEffect, useRef, useState } from 'react';
import { useUiLanguage } from './LanguageProvider';
import Dialog from './ui/Dialog';
import { Button, ButtonLink } from './ui/controls';

const CREDIT_SHORTAGE = 'guanyu:credit-shortage';

export function offerCreditRecharge() {
  window.dispatchEvent(new Event(CREDIT_SHORTAGE));
}

export default function CreditRechargeGuide() {
  const { language, t } = useUiLanguage();
  const zh = language.startsWith('zh');
  const [prompt, setPrompt] = useState<{ trigger: HTMLElement | null }>();
  const dismiss = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    function show() {
      setPrompt({ trigger: document.activeElement instanceof HTMLElement ? document.activeElement : null });
    }
    window.addEventListener(CREDIT_SHORTAGE, show);
    return () => window.removeEventListener(CREDIT_SHORTAGE, show);
  }, []);
  return <Dialog open={!!prompt} onClose={() => setPrompt(undefined)} initialFocus={dismiss} returnFocus={prompt?.trigger}
    title={zh ? '点数不足' : 'More credits needed'}
    description={zh ? '当前余额不足以完成这项操作。充值到账后可以继续。' : 'Your balance is too low for this action. You can continue once credits arrive.'}
    closeLabel={zh ? '关闭' : 'Close'}>
    <div className="flex flex-wrap justify-end gap-2">
      <Button ref={dismiss} onClick={() => setPrompt(undefined)}>{zh ? '稍后再说' : 'Not now'}</Button>
      <ButtonLink href="/recharge" target="_blank" rel="noopener noreferrer" variant="primary" onClick={() => setPrompt(undefined)}>{t('nav.recharge')}</ButtonLink>
    </div>
  </Dialog>;
}
