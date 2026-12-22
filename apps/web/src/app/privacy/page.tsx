import Link from 'next/link';
import { Navbar } from '@/components/Navbar';

export default function PrivacyPage() {
  return (
    <div className="page-shell">
      <Navbar />
      <main className="page-container">
        <article className="panel legal-page">
          <span className="world-badge world-badge-upcoming">DRAFT — PENDING LEGAL REVIEW</span>
          <h1>Privacy Policy</h1>
          <p>
            Krikbuzz Live collects only the account information you provide (display name, email
            address, and securely hashed password) along with your predictions and chat messages to
            deliver real-time cricket match centre features.
          </p>
          <h2>Data Storage &amp; Deletion</h2>
          <p>
            Passwords are hashed using Argon2id. Sessions use expiring access tokens and rotating
            refresh cookies. You can permanently delete and anonymize your account at any time from
            the top navigation bar once signed in.
          </p>
          <h2>No Real-Money Data</h2>
          <p>
            Krikbuzz Live does not collect payment details, offer wagering, or award cash prizes.
          </p>
          <p>
            <Link href="/" className="btn-ghost-sm">← Back to Live Scores</Link>
          </p>
        </article>
      </main>
    </div>
  );
}
