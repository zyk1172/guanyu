import type { ReactNode } from 'react';
import Header from '@/components/Header';
import SiteFooter from '@/components/SiteFooter';
import { Panel } from '@/components/ui/controls';

export default function PurchaseInfoLayout({ children }: { children: ReactNode }) {
  return <>
    <Header />
    <main id="main-content" className="workspace-content mx-auto max-w-3xl px-4">
      <Panel as="article" className="space-y-6">{children}</Panel>
    </main>
    <SiteFooter />
  </>;
}
