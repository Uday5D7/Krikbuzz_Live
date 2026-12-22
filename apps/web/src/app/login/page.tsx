'use client';

import { Suspense, useEffect, useState, type FormEvent } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { api, loadStoredAuth, saveStoredAuth } from '@/lib/api';
import { useToast } from '@/components/ToastProvider';
import { ThemeToggle } from '@/components/ThemeToggle';

type Mode = 'login' | 'signup' | 'forgot';

function passwordStrength(pw: string): { score: number; label: string; color: string } {
  if (!pw) return { score: 0, label: '', color: '#e2e8f0' };
  let score = 0;
  if (pw.length >= 8) score += 1;
  if (/[A-Z]/.test(pw) && /[a-z]/.test(pw)) score += 1;
  if (/\d/.test(pw)) score += 1;
  if (/[^A-Za-z0-9]/.test(pw)) score += 1;
  if (score <= 1) return { score: 1, label: 'Weak', color: '#dc2626' };
  if (score === 2) return { score: 2, label: 'Fair', color: '#d97706' };
  if (score === 3) return { score: 3, label: 'Good', color: '#2563eb' };
  return { score: 4, label: 'Strong', color: '#007a5e' };
}

function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const { notify } = useToast();
  const signedOut = params.get('signedOut') === '1';
  const accountDeleted = params.get('deleted') === '1';
  const nextUrl = params.get('next');

  const [mode, setMode] = useState<Mode>('login');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(
    accountDeleted
      ? 'Your account has been permanently deleted.'
      : signedOut
        ? 'You have been signed out safely.'
        : null,
  );
  const [devResetToken, setDevResetToken] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (signedOut || accountDeleted) return;
    const { token, user } = loadStoredAuth();
    if (token && user) {
      const safeNext = nextUrl && nextUrl.startsWith('/') && !nextUrl.startsWith('//') ? nextUrl : '/';
      router.replace(safeNext);
    }
  }, [signedOut, accountDeleted, nextUrl, router]);

  const strength = passwordStrength(password);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setInfo(null);
    setDevResetToken(null);
    setBusy(true);

    try {
      const safeNext = nextUrl && nextUrl.startsWith('/') && !nextUrl.startsWith('//') ? nextUrl : '/';
      if (mode === 'login') {
        const res = await api.login(email, password);
        saveStoredAuth(res.token, res.user);
        notify(`Welcome back, ${res.user.name.split(' ')[0]}!`, 'success');
        router.replace(safeNext);
      } else if (mode === 'signup') {
        const res = await api.signup(email, password, name);
        saveStoredAuth(res.token, res.user);
        notify(`Account created! Welcome, ${res.user.name.split(' ')[0]}.`, 'success');
        router.replace(safeNext);
      } else {
        const res = await api.forgotPassword(email);
        setInfo(res.message);
        if (res.devResetToken) setDevResetToken(res.devResetToken);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login-shell">
      <div className="login-theme-corner">
        <ThemeToggle variant="surface" />
      </div>
      <div className="login-layout">
        {/* Friendly Feature Showcase Panel */}
        <aside className="login-hero">
          <div className="login-brand-hero">
            <span className="brand-ball" aria-hidden="true" />
            krikbuzz<span>live</span>
          </div>
          <h2>Every over, every wicket, right on time.</h2>
          <p>
            Your clean, fast cricket companion built for fans on mobile and desktop.
          </p>
          <ul className="login-features">
            <li>
              <span className="lf-dot" aria-hidden="true">◉</span>
              Live scores, scorecards &amp; instant wicket alerts
            </li>
            <li>
              <span className="lf-dot" aria-hidden="true">⚡</span>
              One-line ball-by-ball commentary that never lags
            </li>
            <li>
              <span className="lf-dot" aria-hidden="true">★</span>
              Pin favourite matches &amp; predict upcoming overs
            </li>
            <li>
              <span className="lf-dot" aria-hidden="true">💬</span>
              Moderated live fan chat &amp; instant match Q&amp;A
            </li>
          </ul>
        </aside>

        {/* Auth Form Card */}
        <div className="login-card">
          <div className="login-brand-row login-mobile-only">
            <span className="login-brand">
              <span className="login-brand-ball" aria-hidden="true" />
              krikbuzz<span>live</span>
            </span>
          </div>

          <h1 className="login-title">
            {mode === 'login'
              ? 'Welcome back'
              : mode === 'signup'
                ? 'Join Krikbuzz Live'
                : 'Reset password'}
          </h1>
          <p className="login-subtitle">
            {mode === 'login'
              ? 'Sign in to access live scores and the match centre.'
              : mode === 'signup'
                ? 'Create your free account in seconds.'
                : 'Enter your email and we will generate a reset link.'}
          </p>

          <div className="modal-tabs" role="tablist" aria-label="Account options">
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
                  placeholder="How should fans see you?"
                  autoComplete="name"
                />
              </label>
            )}

            <label className="field">
              <span>Email address</span>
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
              <div className="field">
                <span>Password</span>
                <div className="password-wrap">
                  <input
                    type={showPassword ? 'text' : 'password'}
                    required
                    minLength={mode === 'signup' ? 8 : 1}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={mode === 'signup' ? 'At least 8 characters' : 'Enter your password'}
                    autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
                  />
                  <button
                    type="button"
                    className="pw-toggle"
                    onClick={() => setShowPassword((s) => !s)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                  >
                    {showPassword ? 'Hide' : 'Show'}
                  </button>
                </div>

                {mode === 'signup' && password.length > 0 && (
                  <div className="pw-strength">
                    <div className="pw-bars">
                      {[1, 2, 3, 4].map((lvl) => (
                        <span
                          key={lvl}
                          style={{
                            background: strength.score >= lvl ? strength.color : 'var(--border)',
                          }}
                        />
                      ))}
                    </div>
                    <small style={{ color: strength.color }}>{strength.label}</small>
                  </div>
                )}
              </div>
            )}

            {error && <p className="alert-error" role="alert">{error}</p>}
            {info && (
              <div className="alert-info" role="status">
                <p style={{ margin: 0 }}>{info}</p>
                {devResetToken && (
                  <p style={{ margin: '6px 0 0' }}>
                    Reset link:{' '}
                    <Link href={`/reset-password?token=${encodeURIComponent(devResetToken)}`}>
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
                    ? 'Create free account'
                    : 'Send reset link'}
            </button>
          </form>

          <div className="login-footer">
            <span>Free fan predictions — no stakes, bragging rights only.</span>
            <div className="login-legal-links">
              <Link href="/privacy">Privacy</Link>
              <span>•</span>
              <Link href="/terms">Terms</Link>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense fallback={<div className="auth-gate-shell"><div className="auth-gate-card"><div className="auth-gate-spinner" /><p>Loading…</p></div></div>}>
      <LoginForm />
    </Suspense>
  );
}
