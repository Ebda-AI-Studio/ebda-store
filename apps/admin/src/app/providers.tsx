'use client';

import { ReactNode, Suspense } from 'react';
import { ToastProvider } from '@ebda/ui';
import { AuthProvider, useAuth } from '../lib/auth';
import { StoreProvider } from '../contexts/StoreContext';
import { NotificationProvider } from '../contexts/NotificationContext';
import { FocusModeProvider } from '../contexts/FocusModeContext';
import { AuthGate } from '../components/AuthGate';
import { PostHogProvider } from '../components/PostHogProvider';
import { StoreNotOperationalNotice } from '@/components/StoreNotOperationalNotice';
import { StepUpDialog } from '../components/auth/StepUpDialog';
import { UpsellDialog } from '../components/billing/UpsellDialog';
import { PushClickListener } from '../components/PushClickListener';
import { EbdaFunnelTracking } from '../components/EbdaFunnelTracking';
import { FlashToast } from '../components/FlashToast';
import { ToastAboveWindows } from '../components/ToastAboveWindows';
import { OwnerConsentGate } from '../components/legal/OwnerConsentGate';

function AuthenticatedProviders({ children }: { children: ReactNode }) {
  const { isAuthenticated } = useAuth();

  if (!isAuthenticated) {
    return <ToastProvider regionWrapper={ToastAboveWindows}>{children}</ToastProvider>;
  }

  return (
    <StoreProvider>
      <NotificationProvider>
        {/* FocusModeProvider reads useSearchParams — must be wrapped in Suspense
            to satisfy Next.js App Router's static-rendering rules. */}
        <Suspense>
          <FocusModeProvider>
            <ToastProvider regionWrapper={ToastAboveWindows}>
              <UpsellDialog />
              <StepUpDialog />
              <StoreNotOperationalNotice />
              <PushClickListener />
              <FlashToast />
              <OwnerConsentGate />
              {children}
            </ToastProvider>
          </FocusModeProvider>
        </Suspense>
      </NotificationProvider>
    </StoreProvider>
  );
}

export function Providers({ children }: { children: ReactNode }) {
  return (
    <AuthProvider>
      <PostHogProvider>
        <EbdaFunnelTracking />
        <AuthenticatedProviders>
          <AuthGate>{children}</AuthGate>
        </AuthenticatedProviders>
      </PostHogProvider>
    </AuthProvider>
  );
}
