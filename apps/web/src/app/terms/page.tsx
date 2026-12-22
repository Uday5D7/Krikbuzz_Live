import Link from 'next/link';
import { Navbar } from '@/components/Navbar';

export default function TermsPage() {
  return (
    <div className="page-shell">
      <Navbar />
      <main className="page-container">
        <article className="panel legal-page">
          <span className="world-badge world-badge-upcoming">DRAFT — PENDING LEGAL REVIEW</span>
          <h1>Terms of Service</h1>
          <p>
            By using Krikbuzz Live, you agree to keep fan chat respectful, avoid abusive or spam
            content, and follow community moderation rules.
          </p>
          <h2>Scores &amp; Predictions</h2>
          <p>
            Over-by-over predictions are strictly for entertainment and leaderboard points only,
            with zero monetary stakes, wallets, or cash-value payouts.
          </p>
          <p>
            <Link href="/" className="btn-ghost-sm">← Back to Live Scores</Link>
          </p>
        </article>
      </main>
    </div>
  );
}
