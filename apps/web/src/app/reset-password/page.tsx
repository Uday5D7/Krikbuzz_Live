'use client';

import { Suspense, useState, type FormEvent } from 'react';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { Navbar } from '@/components/Navbar';
import { api } from '@/lib/api';

function ResetForm() {
  const params = useSearchParams();
  const initialToken = params.get('token') ?? '';
  const [token, setToken] = useState(initialToken);
  const [password, setPassword] = useState('');
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setStatus(null);
    setBusy(true);
    try {
      await api.resetPassword(token, password);
      setStatus('Your password has been updated. You can now sign in with your new password.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reset password');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="panel auth-form narrow-panel" onSubmit={handleSubmit}>
      <h1>Reset password</h1>
      <label className="field">
        <span>Reset token</span>
        <input
          type="text"
          required
          value={token}
          onChange={(e) => setToken(e.target.value)}
          placeholder="Paste reset token"
        />
      </label>
      <label className="field">
        <span>New password</span>
        <input
          type="password"
          required
          minLength={8}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder="At least 8 characters"
        />
      </label>
      {error && <p className="alert-error" role="alert">{error}</p>}
      {status && (
        <div className="alert-info" role="status">
          <p>{status}</p>
          <p><Link href="/">Return to Live Scores</Link></p>
        </div>
      )}
      <button type="submit" className="btn-primary" disabled={busy}>
        {busy ? 'Updating…' : 'Update password'}
      </button>
    </form>
  );
}

export default function ResetPasswordPage() {
  return (
    <div className="page-shell">
      <Navbar />
      <main className="page-container">
        <Suspense fallback={<p className="empty-panel">Loading…</p>}>
          <ResetForm />
        </Suspense>
      </main>
    </div>
  );
}
