'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import type { UserPublic } from '@krikbuzz/shared';
import { api, loadStoredAuth, saveStoredAuth } from '@/lib/api';
import { useToast } from './ToastProvider';
import { ThemeToggle } from './ThemeToggle';

export function Navbar({
  connectionStatus,
}: {
  connectionStatus?: 'live' | 'syncing' | 'offline';
}) {
  const router = useRouter();
  const { notify } = useToast();
  const [user, setUser] = useState<UserPublic | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const sync = () => {
      const auth = loadStoredAuth();
      setUser(auth.user);
      setToken(auth.token);
    };
    sync();
    window.addEventListener('krikbuzz-auth-changed', sync);
    return () => window.removeEventListener('krikbuzz-auth-changed', sync);
  }, []);

  useEffect(() => {
    if (!menuOpen) return;
    const onOutsideClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    window.addEventListener('mousedown', onOutsideClick);
    window.addEventListener('keydown', onEsc);
    return () => {
      window.removeEventListener('mousedown', onOutsideClick);
      window.removeEventListener('keydown', onEsc);
    };
  }, [menuOpen]);

  async function handleLogout() {
    setMenuOpen(false);
    try {
      await api.logout();
    } catch {
      // clear locally anyway
    }
    saveStoredAuth(null, null);
    notify('Signed out successfully.', 'info');
    router.replace('/login?signedOut=1');
  }

  async function handleConfirmDelete() {
    if (!token) return;
    setDeleting(true);
    try {
      await api.deleteAccount(token);
      saveStoredAuth(null, null);
      setConfirmDeleteOpen(false);
      notify('Your account has been deleted.', 'info');
      router.replace('/login?deleted=1');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to delete account', 'error');
    } finally {
      setDeleting(false);
    }
  }

  const statusLabel =
    connectionStatus === 'live'
      ? 'LIVE'
      : connectionStatus === 'syncing'
        ? 'UPDATING'
        : connectionStatus === 'offline'
          ? 'OFFLINE'
          : 'LIVE';

  const statusClass =
    connectionStatus === 'live'
      ? 'nav-status-live'
      : connectionStatus === 'syncing'
        ? 'nav-status-sync'
        : connectionStatus === 'offline'
          ? 'nav-status-off'
          : 'nav-status-live';

  return (
    <>
      <header className="top-nav-shell">
        <div className="top-nav-inner">
          <div className="nav-brand-group">
            <Link className="brand-wordmark" href="/" aria-label="Krikbuzz Live home">
              <span className="brand-ball" aria-hidden="true" />
              krikbuzz<span className="brand-accent">live</span>
            </Link>
            <span className={`nav-status ${statusClass}`} role="status" aria-live="polite">
              <span className="nav-status-dot" aria-hidden="true" />
              {statusLabel}
            </span>
          </div>

          <nav className="nav-links-group" aria-label="Main navigation">
            <Link className="nav-item nav-hide-sm" href="/">
              Live Scores
            </Link>
            <Link className="nav-item nav-hide-sm" href="/teams">
              Teams
            </Link>
            <Link className="nav-item nav-hide-sm" href="/matches/demo">
              Match Centre
            </Link>
            <ThemeToggle variant="nav" />

            {user ? (
              <div className="nav-menu-wrap" ref={menuRef}>
                <button
                  type="button"
                  className="nav-avatar-btn"
                  aria-expanded={menuOpen}
                  aria-haspopup="menu"
                  onClick={() => setMenuOpen((o) => !o)}
                >
                  <span className="nav-avatar" aria-hidden="true">
                    {user.name.slice(0, 1).toUpperCase()}
                  </span>
                  <span className="nav-user-name nav-hide-sm">{user.name}</span>
                  <span className="nav-caret" aria-hidden="true">▾</span>
                </button>

                {menuOpen && (
                  <div className="nav-dropdown" role="menu">
                    <div className="nav-dropdown-head">
                      <strong>{user.name}</strong>
                      <small>{user.email}</small>
                      <span className={user.role === 'admin' ? 'nav-admin-tag' : 'nav-fan-tag'}>
                        {user.role.toUpperCase()}
                      </span>
                    </div>
                    <Link
                      href="/"
                      className="nav-dropdown-item"
                      role="menuitem"
                      onClick={() => setMenuOpen(false)}
                    >
                      Live Scores
                    </Link>
                    <Link
                      href="/teams"
                      className="nav-dropdown-item"
                      role="menuitem"
                      onClick={() => setMenuOpen(false)}
                    >
                      Teams &amp; Squads
                    </Link>
                    <Link
                      href="/matches/demo"
                      className="nav-dropdown-item"
                      role="menuitem"
                      onClick={() => setMenuOpen(false)}
                    >
                      Ball-by-Ball Centre
                    </Link>
                    <div className="nav-dropdown-sep" />
                    <button
                      type="button"
                      className="nav-dropdown-item"
                      role="menuitem"
                      onClick={() => void handleLogout()}
                    >
                      Sign out
                    </button>
                    <button
                      type="button"
                      className="nav-dropdown-item nav-dropdown-danger"
                      role="menuitem"
                      onClick={() => {
                        setMenuOpen(false);
                        setConfirmDeleteOpen(true);
                      }}
                    >
                      Delete account
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <Link className="nav-btn-solid" href="/login">
                Sign in
              </Link>
            )}
          </nav>
        </div>

        {connectionStatus === 'offline' && (
          <div className="offline-strip" role="alert">
            You appear to be offline — scores will catch up automatically once reconnected.
          </div>
        )}
      </header>

      {confirmDeleteOpen && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-modal-title"
        >
          <div className="modal-card">
            <h2 id="delete-modal-title" style={{ margin: '0 0 8px' }}>
              Delete your account?
            </h2>
            <p className="muted-sm" style={{ margin: '0 0 18px', lineHeight: 1.5 }}>
              This permanently removes your profile details and signs you out of all active
              sessions. This action cannot be undone.
            </p>
            <div className="modal-btn-row">
              <button
                type="button"
                className="btn-ghost-sm"
                onClick={() => setConfirmDeleteOpen(false)}
                disabled={deleting}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn-danger-solid"
                onClick={() => void handleConfirmDelete()}
                disabled={deleting}
              >
                {deleting ? 'Deleting…' : 'Yes, delete account'}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
