'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { PublicShell } from '../../components/onboarding/PublicShell';
import { useT } from '@/i18n/useT';
import { useAuth } from '@/lib/auth';
import { OnboardingFlow } from './_components/OnboardingFlow';
import { PlatformAdminGate } from './_components/PlatformAdminGate';

export default function OnboardingPage() {
  const t = useT('onboarding.flow');
  const tp = useT('onboarding.platformAdmin');
  const { user } = useAuth();
  const router = useRouter();
  // A session with the two-step grant has nothing to do here: the admin home. `role` alone cannot tell (it is the profile's).
  const platformHome = user?.platformAdmin === true;
  useEffect(() => {
    if (platformHome) router.replace('/');
  }, [platformHome, router]);
  if (platformHome) return null;
  // A platform admin is never a merchant: no store wizard, only the way back in with two-step verification.
  if (user?.role === 'super_admin') {
    return (
      <PublicShell title={tp('title')} wide>
        <PlatformAdminGate />
      </PublicShell>
    );
  }
  return (
    <PublicShell title={t('title')} wide>
      <OnboardingFlow />
    </PublicShell>
  );
}
