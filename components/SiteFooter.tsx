'use client';

import Link from 'next/link';
import { useUiLanguage } from './LanguageProvider';
import { getBrandIdentity } from '@/lib/brand-core.mjs';
import { getWorkspaceCopy } from '@/lib/workspace-copy';
import LanguageSwitcher from './LanguageSwitcher';
import ThemeSwitcher from './ThemeSwitcher';

export default function SiteFooter() {
  const { language, t } = useUiLanguage();
  const brand = getBrandIdentity(language);
  const c = getWorkspaceCopy(language);
  return <footer className="workspace-footer">
    <div className="workspace-container flex flex-wrap justify-between gap-6">
      <div className="max-w-2xl space-y-2">
        <p>{t('footer.rights', `© 2026 ${brand.name}`, { brand: brand.name })}</p>
        <nav aria-label={language.startsWith('zh') ? '购买与政策' : 'Purchase and policies'} className="flex flex-wrap gap-x-4 gap-y-2">
          <Link className="underline underline-offset-4" href="/pricing">{language.startsWith('zh') ? '套餐价格' : 'Pricing'}</Link>
          <Link className="underline underline-offset-4" href="/terms">{language.startsWith('zh') ? '服务条款' : 'Terms of service'}</Link>
          <Link className="underline underline-offset-4" href="/privacy">{language.startsWith('zh') ? '隐私政策' : 'Privacy policy'}</Link>
        </nav>
        <details><summary>{c.disclosure}</summary><p className="mt-2 leading-relaxed">{t('home.disclaimer')}</p></details>
      </div>
      <div className="flex flex-wrap items-start gap-3"><LanguageSwitcher /><ThemeSwitcher /></div>
    </div>
  </footer>;
}
