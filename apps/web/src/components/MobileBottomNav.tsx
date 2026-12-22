'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

export function MobileBottomNav() {
  const pathname = usePathname();
  if (pathname === '/login' || pathname === '/reset-password') return null;

  const isHome = pathname === '/';
  const isTeams = pathname.startsWith('/teams');
  const isCentre = pathname.startsWith('/matches/');
  const isLive = pathname.startsWith('/live/');

  return (
    <nav className="mobile-bottom-nav mobile-bottom-nav-4" aria-label="Mobile navigation">
      <Link href="/" className={`mbn-item ${isHome ? 'active' : ''}`}>
        <span className="mbn-icon" aria-hidden="true">◉</span>
        <span>Scores</span>
      </Link>
      <Link href="/teams" className={`mbn-item ${isTeams ? 'active' : ''}`}>
        <span className="mbn-icon" aria-hidden="true">◈</span>
        <span>Teams</span>
      </Link>
      <Link href="/matches/demo" className={`mbn-item ${isCentre ? 'active' : ''}`}>
        <span className="mbn-icon" aria-hidden="true">⚡</span>
        <span>Centre</span>
      </Link>
      <Link href="/?tab=upcoming" className={`mbn-item ${isLive ? 'active' : ''}`}>
        <span className="mbn-icon" aria-hidden="true">◷</span>
        <span>Schedule</span>
      </Link>
    </nav>
  );
}
