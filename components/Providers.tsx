'use client';

import { ConfirmationProvider } from '@/components/ui/ConfirmationProvider';
import { SessionProvider } from 'next-auth/react';
import CreditRechargeGuide from './CreditRechargeGuide';
import { LanguageProvider } from './LanguageProvider';
import { ThemeProvider } from './ThemeProvider';

export interface ProvidersProps {
  children: React.ReactNode;
}

export default function Providers({ children }: ProvidersProps) {
  return (
    <SessionProvider refetchOnWindowFocus={false}>
      <LanguageProvider>
        <ThemeProvider><ConfirmationProvider>{children}<CreditRechargeGuide /></ConfirmationProvider></ThemeProvider>
      </LanguageProvider>
    </SessionProvider>
  );
}
