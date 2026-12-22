'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { api, type SquadPlayer, type TeamDetail } from '@/lib/api';
import { Navbar } from './Navbar';
import { RequireAuth } from './RequireAuth';

const ROLE_ORDER: Array<{ key: SquadPlayer['role']; heading: string }> = [
  { key: 'Batter', heading: 'Batters' },
  { key: 'Wicket-Keeper', heading: 'Wicket-Keepers' },
  { key: 'All-Rounder', heading: 'All-Rounders' },
  { key: 'Bowler', heading: 'Bowlers' },
];

function initials(name: string): string {
  const parts = name.trim().split(/\s+/);
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return `${parts[0]![0] ?? ''}${parts[parts.length - 1]![0] ?? ''}`.toUpperCase();
}

function TeamDetailContent({ slug }: { slug: string }) {
  const [team, setTeam] = useState<TeamDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [roleFilter, setRoleFilter] = useState<'ALL' | SquadPlayer['role']>('ALL');
  const [search, setSearch] = useState('');

  useEffect(() => {
    let active = true;
    api
      .getTeam(slug)
      .then((res) => {
        if (!active) return;
        setTeam(res.team);
        setError(null);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : 'Unable to load team');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [slug]);

  const filteredPlayers = useMemo(() => {
    if (!team) return [];
    const q = search.trim().toLowerCase();
    return team.players.filter((pl) => {
      if (roleFilter !== 'ALL' && pl.role !== roleFilter) return false;
      if (q && !`${pl.name} ${pl.battingStyle} ${pl.bowlingStyle}`.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [team, roleFilter, search]);

  if (loading) {
    return (
      <div className="page-shell">
        <Navbar connectionStatus="syncing" />
        <main className="page-container">
          <div className="skeleton-card skeleton-block" style={{ height: 180, marginTop: 20 }} />
          <div className="skeleton-card skeleton-block" style={{ height: 320, marginTop: 16 }} />
        </main>
      </div>
    );
  }

  if (error || !team) {
    return (
      <div className="page-shell">
        <Navbar connectionStatus="offline" />
        <main className="page-container">
          <div className="error-panel" role="alert" style={{ marginTop: 24 }}>
            <p>{error || 'Team not found.'}</p>
            <Link href="/teams" className="btn-primary-sm">← Back to Teams</Link>
          </div>
        </main>
      </div>
    );
  }

  return (
    <div className="page-shell">
      <Navbar connectionStatus="live" />

      <main className="page-container">
        <div className="breadcrumb">
          <Link href="/teams">← All teams</Link>
          <span className="team-cat-pill">
            {team.category === 'international'
              ? 'International'
              : team.category === 'women'
                ? 'Women'
                : 'India (IPL)'}
          </span>
        </div>

        <section
          className="team-hero"
          style={{ borderTopColor: team.color }}
        >
          <span
            className="team-hero-crest"
            style={{
              background: `${team.color}18`,
              borderColor: `${team.color}66`,
              color: team.color,
            }}
          >
            {team.shortName}
          </span>
          <div>
            <h1>{team.name}</h1>
            <p className="team-hero-meta">
              Captain: <strong>{team.captain}</strong> • Home: <strong>{team.homeGround}</strong> •{' '}
              <span className="tabular"><strong>{team.players.length}</strong> squad players</span>
            </p>
            {team.captainNote && (
              <p className="team-cap-note" style={{ marginTop: 6 }}>
                {team.captainNote}
                {team.updatedAt ? ` • Updated ${team.updatedAt}` : ''}
              </p>
            )}
          </div>
        </section>

        <div className="toolbar-row" style={{ marginTop: 18 }}>
          <div className="search-wrap">
            <input
              type="search"
              className="search-input"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={`Search ${team.name} players…`}
              aria-label={`Search ${team.name} players`}
            />
          </div>
          <div className="filter-bar" role="group" aria-label="Filter by role">
            <button
              type="button"
              className={`filter-pill ${roleFilter === 'ALL' ? 'active' : ''}`}
              onClick={() => setRoleFilter('ALL')}
            >
              All ({team.players.length})
            </button>
            {ROLE_ORDER.map(({ key, heading }) => {
              const count = team.players.filter((pl) => pl.role === key).length;
              if (count === 0) return null;
              return (
                <button
                  key={key}
                  type="button"
                  className={`filter-pill ${roleFilter === key ? 'active' : ''}`}
                  onClick={() => setRoleFilter(key)}
                >
                  {heading} ({count})
                </button>
              );
            })}
          </div>
        </div>

        {filteredPlayers.length === 0 ? (
          <div className="empty-panel">
            <p>No players match your filter.</p>
            <button
              type="button"
              className="btn-primary-sm"
              onClick={() => {
                setSearch('');
                setRoleFilter('ALL');
              }}
            >
              Show full squad
            </button>
          </div>
        ) : (
          <div className="grouped-sections">
            {ROLE_ORDER.map(({ key, heading }) => {
              const list = filteredPlayers.filter((pl) => pl.role === key);
              if (list.length === 0) return null;
              return (
                <section key={key} className="group-block">
                  <div className="group-header">
                    <h2>{heading}</h2>
                    <span className="group-count">{list.length}</span>
                  </div>
                  <div className="player-grid">
                    {list.map((pl) => (
                      <article key={pl.name} className="player-card">
                        <div className="player-card-left">
                          <span
                            className="player-avatar"
                            style={{ background: `${team.color}18`, color: team.color }}
                            aria-hidden="true"
                          >
                            {initials(pl.name)}
                          </span>
                          <div className="player-info">
                            <div className="player-name-row">
                              <strong>{pl.name}</strong>
                              {pl.tag && (
                                <span className={`player-tag tag-${pl.tag.replace('/', '').toLowerCase()}`}>
                                  {pl.tag}
                                </span>
                              )}
                            </div>
                            <small className="player-style">
                              {pl.battingStyle}
                              {pl.bowlingStyle !== '—' ? ` • ${pl.bowlingStyle}` : ''}
                            </small>
                          </div>
                        </div>
                        {pl.jerseyNumber !== undefined && (
                          <span className="jersey-num tabular">#{pl.jerseyNumber}</span>
                        )}
                      </article>
                    ))}
                  </div>
                </section>
              );
            })}
          </div>
        )}
      </main>
    </div>
  );
}

export function TeamDetailClient({ slug }: { slug: string }) {
  return (
    <RequireAuth>
      <TeamDetailContent slug={slug} />
    </RequireAuth>
  );
}
