'use client';

import { useState, type FormEvent } from 'react';
import Link from 'next/link';
import type { UserPublic } from '@krikbuzz/shared';
import { api } from '@/lib/api';

type Mode = 'login' | 'signup' | 'forgot';

export function AuthModal({
  onClose,
  onAuthenticated,
}: {
  onClose: () => void;
  onAuthenticated: (token: string, user: UserPublic) => void;
}) {
  const [mode, setMode] = useState<Mode>('login');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [devResetToken, setDevResetToken] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setInfo(null);
    setDevResetToken(null);
    setBusy(true);

    try {
      if (mode === 'login') {
        const res = await api.login(email, password);
        onAuthenticated(res.token, res.user);
      } else if (mode === 'signup') {
        const res = await api.signup(email, password, name);
        onAuthenticated(res.token, res.user);
      } else {
        const res = await api.forgotPassword(email);
        setInfo(res.message);
        if (res.devResetToken) setDevResetToken(res.devResetToken);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="auth-title">
      <div className="modal-card">
        <div className="modal-header">
          <h2 id="auth-title">
            {mode === 'login' ? 'Sign in' : mode === 'signup' ? 'Create fan account' : 'Reset password'}
          </h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close modal">
            ✕
          </button>
        </div>

        <div className="modal-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'login'}
            className={mode === 'login' ? 'active' : ''}
            onClick={() => { setMode('login'); setError(null); setInfo(null); }}
          >
            Sign in
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'signup'}
            className={mode === 'signup' ? 'active' : ''}
            onClick={() => { setMode('signup'); setError(null); setInfo(null); }}
          >
            Sign up
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'forgot'}
            className={mode === 'forgot' ? 'active' : ''}
            onClick={() => { setMode('forgot'); setError(null); setInfo(null); }}
          >
            Forgot
          </button>
        </div>

        <form className="auth-form" onSubmit={handleSubmit}>
          {mode === 'signup' && (
            <label className="field">
              <span>Display name</span>
              <input
                type="text"
                required
                minLength={2}
                maxLength={60}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Aarav"
                autoComplete="name"
              />
            </label>
          )}

          <label className="field">
            <span>Email</span>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              autoComplete="email"
            />
          </label>

          {mode !== 'forgot' && (
            <label className="field">
              <span>Password</span>
              <input
                type="password"
                required
                minLength={mode === 'signup' ? 8 : 1}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={mode === 'signup' ? 'At least 8 characters' : 'Your password'}
                autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
              />
            </label>
          )}

          {error && <p className="alert-error" role="alert">{error}</p>}
          {info && (
            <div className="alert-info" role="status">
              <p>{info}</p>
              {devResetToken && (
                <p>
                  Local dev link:{' '}
                  <Link href={`/reset-password?token=${encodeURIComponent(devResetToken)}`} onClick={onClose}>
                    Reset password now
                  </Link>
                </p>
              )}
            </div>
          )}

          <button type="submit" className="btn-primary full-width" disabled={busy}>
            {busy
              ? 'Please wait…'
              : mode === 'login'
                ? 'Sign in'
                : mode === 'signup'
                  ? 'Create account'
                  : 'Send reset link'}
          </button>
        </form>

        <p className="modal-note">
          Public signups always join as <strong>fan</strong> accounts. Predictions are bragging rights only — zero stakes.
        </p>
      </div>
    </div>
  );
}
