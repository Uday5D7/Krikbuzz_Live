'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { api, type TeamSummary } from '@/lib/api';
import { Navbar } from './Navbar';
import { RequireAuth } from './RequireAuth';

type CatTab = 'all' | 'international' | 'women' | 'franchise';

function TeamsContent() {
  const [teams, setTeams] = useState<TeamSummary[]>([]);
  const [counts, setCounts] = useState({ all: 0, international: 0, women: 0, franchise: 0 });
  const [category, setCategory] = useState<CatTab>('all');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await api.listTeams(category, search.trim());
      setTeams(res.teams);
      setCounts(res.counts);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load teams');
    } finally {
      setLoading(false);
    }
  }, [category, search]);

  useEffect(() => {
    const t = setTimeout(() => void load(), search ? 150 : 0);
    return () => clearTimeout(t);
  }, [load, search]);

  return (
    <div className="page-shell">
      <Navbar connectionStatus="live" />

      <main className="page-container">
        <section className="page-intro">
          <div>
            <h1 className="page-heading">Cricket Teams &amp; Squads</h1>
            <p className="page-subheading">
              Browse international men&apos;s, women&apos;s, and premier league teams with full
              player rosters grouped by role.
            </p>
          </div>
        </section>

        <div className="cric-tabs" role="tablist" aria-label="Team categories">
          {(
            [
              ['all', 'All Teams', counts.all],
              ['international', 'International', counts.international],
              ['women', 'Women', counts.women],
              ['franchise', 'India (IPL)', counts.franchise],
            ] as const
          ).map(([key, label, count]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={category === key}
              className={`cric-tab ${category === key ? 'active' : ''}`}
              onClick={() => setCategory(key)}
            >
              {label}
              <span className="tab-count tabular">{count}</span>
            </button>
          ))}
        </div>

        <div className="toolbar-row">
          <div className="search-wrap">
            <input
              type="search"
              className="search-input"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search team or player name (e.g. Kohli, Bumrah, Cummins)…"
              aria-label="Search teams or players"
            />
          </div>
          {search && (
            <button type="button" className="btn-link" onClick={() => setSearch('')}>
              Clear search
            </button>
          )}
        </div>

        {loading && (
          <div className="match-list" aria-busy="true">
            {[1, 2, 3, 4, 5, 6].map((i) => (
              <div key={i} className="skeleton-card skeleton-block" style={{ minHeight: 150 }} />
            ))}
          </div>
        )}

        {!loading && error && (
          <div className="error-panel" role="alert">
            <p>{error}</p>
            <button type="button" className="btn-primary-sm" onClick={() => void load()}>
              Try again
            </button>
          </div>
        )}

        {!loading && !error && teams.length === 0 && (
          <div className="empty-panel">
            <p>No teams or players matched &ldquo;{search}&rdquo;.</p>
            <button type="button" className="btn-primary-sm" onClick={() => setSearch('')}>
              Show all teams
            </button>
          </div>
        )}

        {!loading && !error && teams.length > 0 && (
          <div className="match-list">
            {teams.map((team) => (
              <Link
                key={team.slug}
                href={`/teams/${encodeURIComponent(team.slug)}`}
                className="team-dir-card"
              >
                <div className="team-dir-top">
                  <span
                    className="team-dir-badge"
                    style={{
                      background: `${team.color}18`,
                      borderColor: `${team.color}55`,
                      color: team.color,
                    }}
                  >
                    {team.shortName}
                  </span>
                  <div className="team-dir-info">
                    <h2>{team.name}</h2>
                    <span className="team-cat-pill">
                      {team.category === 'international'
                        ? 'International'
                        : team.category === 'women'
                          ? 'Women'
                          : 'India (IPL)'}
                    </span>
                  </div>
                </div>

                <div className="team-dir-meta">
                  <span>Captain: <strong>{team.captain}</strong></span>
                  <span className="tabular"><strong>{team.playerCount}</strong> players</span>
                </div>
                {team.captainNote && (
                  <p className="team-cap-note">{team.captainNote}</p>
                )}

                {team.matchedPlayers.length > 0 && (
                  <p className="team-dir-match">
                    Matching players: <strong>{team.matchedPlayers.join(', ')}</strong>
                  </p>
                )}

                <p className="team-dir-ground">{team.homeGround}</p>
              </Link>
            ))}
          </div>
        )}
      </main>

      <footer className="site-footer-shell">
        <div className="site-footer-inner">
          <p>© 2026 Krikbuzz Live — Live Cricket Scores &amp; Match Centre</p>
          <div className="footer-links">
            <Link href="/privacy">Privacy Policy</Link>
            <Link href="/terms">Terms of Service</Link>
          </div>
        </div>
      </footer>
    </div>
  );
}

export function TeamsClient() {
  return (
    <RequireAuth>
      <TeamsContent />
    </RequireAuth>
  );
}
