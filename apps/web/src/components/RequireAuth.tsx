'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { api, loadStoredAuth, saveStoredAuth } from '@/lib/api';

export function RequireAuth({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const [allowed, setAllowed] = useState(false);

  useEffect(() => {
    let active = true;

    const redirectToLogin = () => {
      if (!active) return;
      setAllowed(false);
      const next = pathname && pathname !== '/login' ? `?next=${encodeURIComponent(pathname)}` : '';
      router.replace(`/login${next}`);
    };

    const verify = async () => {
      const { token, user } = loadStoredAuth();
      if (token && user) {
        if (active) setAllowed(true);
        return;
      }

      // Attempt one silent cookie refresh before redirecting
      try {
        const refreshed = await api.refresh();
        if (!active) return;
        saveStoredAuth(refreshed.token, refreshed.user);
        setAllowed(true);
      } catch {
        redirectToLogin();
      }
    };

    void verify();

    const onAuthChange = () => {
      const { token, user } = loadStoredAuth();
      if (!token || !user) {
        redirectToLogin();
      }
    };

    window.addEventListener('krikbuzz-auth-changed', onAuthChange);
    window.addEventListener('storage', onAuthChange);
    return () => {
      active = false;
      window.removeEventListener('krikbuzz-auth-changed', onAuthChange);
      window.removeEventListener('storage', onAuthChange);
    };
  }, [pathname, router]);

  if (!allowed) {
    return (
      <div className="auth-gate-shell" role="status" aria-live="polite">
        <div className="auth-gate-card">
          <div className="auth-gate-spinner" aria-hidden="true" />
          <p>Checking your session…</p>
        </div>
      </div>
    );
  }

  return <>{children}</>;
}
