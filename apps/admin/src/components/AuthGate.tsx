'use client';

import type { ReactNode } from 'react';
import { usePathname } from 'next/navigation';
import { useAuth, isPublicPath } from '@/lib/auth';
import { shouldRenderShell } from '@/lib/auth-gate';
import { ConnectionLine } from './ConnectionLine';

/**
 * Holds the protected shell back until a session is known (Ruling AUTH-FLASH-1): a logged-out visitor
 * sees a neutral loader while AuthProvider redirects to /login, never a frame of the dashboard. Without a clear answer about the
 * session the page stays closed and the person is told why; a page that was already open stays open under the line.
 */
export function AuthGate({ children }: { children: ReactNode }) {
  const { user, isLoading, connection } = useAuth();
  const pathname = usePathname();
  if (shouldRenderShell({ isLoading, hasUser: !!user, isPublic: isPublicPath(pathname) })) {
    return (
      <>
        {children}
        {connection.visible && <ConnectionLine state={connection} as="bar" />}
      </>
    );
  }
  if (connection.visible) return <ConnectionLine state={connection} as="page" />;
  return (
    <div
      role="status"
      aria-busy="true"
      className="flex min-h-screen items-center justify-center bg-background"
    >
      <div className="h-10 w-10 motion-safe:animate-spin rounded-full border-4 border-muted border-t-primary" />
    </div>
  );
}
