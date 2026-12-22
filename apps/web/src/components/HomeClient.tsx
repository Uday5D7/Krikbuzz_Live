'use client';

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import type { MatchSummary, UserPublic, WsServerMessage } from '@krikbuzz/shared';
import { api, getWsBase, loadStoredAuth, type LiveWorldMatch } from '@/lib/api';
import { Navbar } from './Navbar';
import { MatchCard } from './MatchCard';
import { LiveWorldCard } from './LiveWorldCard';
import { TeamCrest } from './TeamCrest';
import { RequireAuth } from './RequireAuth';
import { useToast } from './ToastProvider';

type MainTab = 'all' | 'live' | 'upcoming' | 'recent' | 'centre';
type FormatFilter = 'ALL' | 'T20' | 'ODI' | 'TEST';

const PINS_KEY = 'krikbuzz_pinned_matches';

function loadPins(): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(PINS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function HomeContent() {
  const { notify } = useToast();
  const searchParams = useSearchParams();
  const requestedTab = searchParams.get('tab') as MainTab | null;

  const [user, setUser] = useState<UserPublic | null>(null);
  const [worldMatches, setWorldMatches] = useState<LiveWorldMatch[]>([]);
  const [simMatches, setSimMatches] = useState<MatchSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastUpdated, setLastUpdated] = useState<string | null>(null);

  const [mainTab, setMainTab] = useState<MainTab>('all');
  const [formatFilter, setFormatFilter] = useState<FormatFilter>('ALL');
  const [search, setSearch] = useState('');
  const [pinnedIds, setPinnedIds] = useState<string[]>([]);

  const [connectionStatus, setConnectionStatus] = useState<'live' | 'syncing' | 'offline'>('syncing');
  const [flashMap, setFlashMap] = useState<Record<string, number>>({});
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setUser(loadStoredAuth().user);
    setPinnedIds(loadPins());
  }, []);

  useEffect(() => {
    if (requestedTab && ['all', 'live', 'upcoming', 'recent', 'centre'].includes(requestedTab)) {
      setMainTab(requestedTab);
    }
  }, [requestedTab]);

  const togglePin = useCallback(
    (id: string) => {
      setPinnedIds((prev) => {
        const exists = prev.includes(id);
        const next = exists ? prev.filter((x) => x !== id) : [id, ...prev];
        try {
          window.localStorage.setItem(PINS_KEY, JSON.stringify(next));
        } catch {
          // ignore storage errors
        }
        notify(exists ? 'Removed from pinned matches.' : 'Pinned to the top of your feed!', 'info');
        return next;
      });
    },
    [notify],
  );

  const loadAll = useCallback(async (manual = false) => {
    if (manual) setRefreshing(true);
    try {
      const [simRes, worldRes] = await Promise.all([
        api.listMatches(),
        (manual ? api.refreshLiveFeed() : api.getLiveFeed()).catch(() => null),
      ]);
      setSimMatches(simRes.matches);
      if (worldRes) {
        setWorldMatches(worldRes.matches);
      }
      setLastUpdated(
        new Date().toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }),
      );
      setError(null);
      if (manual) notify('Scores updated.', 'success');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reach server');
      if (manual) notify('Could not refresh right now.', 'error');
    } finally {
      setLoading(false);
      if (manual) setRefreshing(false);
    }
  }, [notify]);

  useEffect(() => {
    void loadAll(false);
    const pollId = setInterval(() => void loadAll(false), 30_000);
    return () => clearInterval(pollId);
  }, [loadAll]);

  useEffect(() => {
    let closed = false;
    let ws: WebSocket | null = null;
    let attempt = 0;

    const connect = () => {
      if (closed) return;
      setConnectionStatus('syncing');
      try {
        ws = new WebSocket(`${getWsBase()}/ws?matchId=*`);
      } catch {
        setConnectionStatus('offline');
        return;
      }

      ws.onopen = () => {
        attempt = 0;
        setConnectionStatus('live');
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(String(event.data)) as WsServerMessage;
          if (msg.type === 'ball') {
            setSimMatches((prev) =>
              prev.map((item) =>
                item.match.id === msg.data.matchId
                  ? { match: { ...item.match, lastSeq: msg.seq }, scoreboard: msg.scoreboard }
                  : item,
              ),
            );
            setFlashMap((prev) => ({ ...prev, [msg.data.matchId]: msg.seq }));
            setTimeout(() => {
              setFlashMap((prev) => {
                if (prev[msg.data.matchId] !== msg.seq) return prev;
                const copy = { ...prev };
                delete copy[msg.data.matchId];
                return copy;
              });
            }, 900);
          }
        } catch {
          // ignore malformed frame
        }
      };

      ws.onclose = () => {
        if (closed) return;
        setConnectionStatus('offline');
        const delay = Math.min(10_000, 1000 * 2 ** attempt);
        attempt += 1;
        retryTimerRef.current = setTimeout(connect, delay);
      };

      ws.onerror = () => ws?.close();
    };

    connect();
    return () => {
      closed = true;
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
      ws?.close();
    };
  }, []);

  const query = search.trim().toLowerCase();
  const hasActiveFilters = query.length > 0 || formatFilter !== 'ALL';

  const clearFilters = () => {
    setSearch('');
    setFormatFilter('ALL');
  };

  const matchesWorldFilter = useCallback(
    (m: LiveWorldMatch) => {
      if (formatFilter !== 'ALL' && m.matchType !== formatFilter) return false;
      if (query) {
        const hay = `${m.name} ${m.seriesName} ${m.venue} ${m.status}`.toLowerCase();
        if (!hay.includes(query)) return false;
      }
      return true;
    },
    [formatFilter, query],
  );

  const matchesSimFilter = useCallback(
    (s: MatchSummary) => {
      if (formatFilter !== 'ALL' && s.match.format !== formatFilter) return false;
      if (query) {
        const hay = `${s.match.title} ${s.match.competition} ${s.match.venue}`.toLowerCase();
        if (!hay.includes(query)) return false;
      }
      return true;
    },
    [formatFilter, query],
  );

  const liveWorld = useMemo(
    () => worldMatches.filter((m) => m.state === 'live' && matchesWorldFilter(m)),
    [worldMatches, matchesWorldFilter],
  );
  const upcomingWorld = useMemo(
    () => worldMatches.filter((m) => m.state === 'upcoming' && matchesWorldFilter(m)),
    [worldMatches, matchesWorldFilter],
  );
  const recentWorld = useMemo(
    () => worldMatches.filter((m) => m.state === 'recent' && matchesWorldFilter(m)),
    [worldMatches, matchesWorldFilter],
  );
  const filteredSim = useMemo(
    () => simMatches.filter(matchesSimFilter),
    [simMatches, matchesSimFilter],
  );

  const pinnedWorld = useMemo(
    () => worldMatches.filter((m) => pinnedIds.includes(m.id)),
    [worldMatches, pinnedIds],
  );
  const pinnedSim = useMemo(
    () => simMatches.filter((s) => pinnedIds.includes(s.match.id)),
    [simMatches, pinnedIds],
  );

  const counts = useMemo(
    () => ({
      all: worldMatches.length > 0 ? worldMatches.length : simMatches.length,
      live:
        worldMatches.length > 0
          ? worldMatches.filter((m) => m.state === 'live').length
          : simMatches.filter((s) => s.scoreboard.status === 'live').length,
      upcoming: worldMatches.filter((m) => m.state === 'upcoming').length,
      recent: worldMatches.filter((m) => m.state === 'recent').length,
      centre: simMatches.length,
    }),
    [worldMatches, simMatches],
  );

  const tickerItems = useMemo(() => {
    const live = worldMatches.filter((m) => m.state === 'live');
    const upcoming = worldMatches.filter((m) => m.state === 'upcoming').slice(0, 2);
    const recent = worldMatches.filter((m) => m.state === 'recent').slice(0, 4);
    return [...live, ...upcoming, ...recent].slice(0, 8);
  }, [worldMatches]);

  const firstName = user?.name?.split(' ')[0] ?? null;

  return (
    <div className="page-shell">
      <Navbar connectionStatus={connectionStatus} />

      <main className="page-container">
        {/* Top Live Scoreboard Strip */}
        <section className="ticker-section" aria-label="Featured matches">
          {loading ? (
            <div className="ticker-ribbon" aria-busy="true" aria-label="Loading featured matches">
              {[1, 2, 3, 4].map((i) => (
                <div key={i} className="ticker-card skeleton-block" style={{ height: 96 }} />
              ))}
            </div>
          ) : tickerItems.length > 0 ? (
            <div className="ticker-ribbon">
              {tickerItems.map((m) => (
                <Link
                  key={m.id}
                  href={`/live/${encodeURIComponent(m.id)}`}
                  className="ticker-card"
                >
                  <div className="ticker-head">
                    <span className="world-format">{m.matchType}</span>
                    <span className={`world-badge world-badge-${m.state}`}>
                      {m.state === 'live' && <span className="tiny-pulse" aria-hidden="true" />}
                      {m.state === 'live' ? 'LIVE' : m.state === 'upcoming' ? 'UPCOMING' : 'RESULT'}
                    </span>
                  </div>
                  <div className="ticker-teams tabular">
                    {m.teams.slice(0, 2).map((t) => {
                      const sc = m.score.find((s) =>
                        s.inning.toLowerCase().includes(t.name.toLowerCase()),
                      );
                      return (
                        <div key={t.name} className="ticker-team-row">
                          <span className="ticker-team-left">
                            <TeamCrest
                              name={t.name}
                              shortName={t.shortName}
                              img={t.img}
                              size={18}
                            />
                            <span>{t.shortName}</span>
                          </span>
                          <strong>{sc ? `${sc.runs}/${sc.wickets} (${sc.overs})` : '—'}</strong>
                        </div>
                      );
                    })}
                  </div>
                  <p className="ticker-status">{m.status}</p>
                </Link>
              ))}
            </div>
          ) : null}
        </section>

        {/* Page Title & Friendly Actions */}
        <section className="page-intro">
          <div>
            {firstName && <p className="greeting-line">Welcome back, {firstName}</p>}
            <h1 className="page-heading">Live Cricket Scores</h1>
            <p className="page-subheading">
              Real-time scores, upcoming fixtures, results, and instant ball-by-ball action.
            </p>
          </div>
          <div className="intro-actions">
            {lastUpdated && (
              <span className="updated-chip tabular">Updated {lastUpdated}</span>
            )}
            <button
              type="button"
              className="btn-ghost-sm"
              onClick={() => void loadAll(true)}
              disabled={refreshing}
            >
              {refreshing ? 'Updating…' : '↻ Refresh'}
            </button>
            <Link href="/matches/demo" className="btn-primary">
              Open Live Centre →
            </Link>
          </div>
        </section>

        {/* Pinned / Favourite Matches */}
        {!loading && (pinnedWorld.length > 0 || pinnedSim.length > 0) && (
          <section className="pinned-section" aria-label="Pinned matches">
            <div className="group-header">
              <h2>
                <span className="pin-star-heading" aria-hidden="true">★</span>
                Pinned Matches
              </h2>
              <span className="group-count">{pinnedWorld.length + pinnedSim.length} saved</span>
            </div>
            <div className="match-list">
              {pinnedWorld.map((match) => (
                <LiveWorldCard
                  key={`pin-${match.id}`}
                  match={match}
                  pinned
                  onTogglePin={togglePin}
                />
              ))}
              {pinnedSim.map((summary) => (
                <MatchCard
                  key={`pin-${summary.match.id}`}
                  summary={summary}
                  flashSeq={flashMap[summary.match.id]}
                  pinned
                  onTogglePin={togglePin}
                />
              ))}
            </div>
          </section>
        )}

        {/* Category Tabs */}
        <div className="cric-tabs" role="tablist" aria-label="Match categories">
          {(
            [
              ['all', 'All Matches', counts.all],
              ['live', 'Live Now', counts.live],
              ['upcoming', 'Upcoming', counts.upcoming],
              ['recent', 'Recent Results', counts.recent],
              ['centre', 'Ball-by-Ball', counts.centre],
            ] as const
          ).map(([key, label, count]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={mainTab === key}
              className={`cric-tab ${mainTab === key ? 'active' : ''}`}
              onClick={() => setMainTab(key)}
            >
              {key === 'live' && count > 0 && <span className="tiny-pulse" aria-hidden="true" />}
              {label}
              <span className="tab-count tabular">{count}</span>
            </button>
          ))}
        </div>

        {/* Search + Format Toolbar */}
        <div className="toolbar-row">
          <div className="search-wrap">
            <input
              type="search"
              className="search-input"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search team, series, or stadium…"
              aria-label="Search matches"
            />
          </div>
          <div className="filter-bar" role="group" aria-label="Filter by format">
            {(['ALL', 'T20', 'ODI', 'TEST'] as const).map((fmt) => (
              <button
                key={fmt}
                type="button"
                className={`filter-pill ${formatFilter === fmt ? 'active' : ''}`}
                onClick={() => setFormatFilter(fmt)}
              >
                {fmt === 'ALL' ? 'All Formats' : fmt}
              </button>
            ))}
            {hasActiveFilters && (
              <button type="button" className="btn-link" onClick={clearFilters}>
                Clear filters
              </button>
            )}
          </div>
        </div>

        {loading && (
          <div className="match-list" aria-busy="true" aria-label="Loading matches">
            {[1, 2, 3, 4, 5, 6].map((i) => (
              <div key={i} className="skeleton-card skeleton-block" />
            ))}
          </div>
        )}

        {!loading && error && (
          <div className="error-panel" role="alert">
            <p style={{ margin: '0 0 10px' }}>
              Unable to load live scores right now. Please check your connection and try again.
            </p>
            <button type="button" className="btn-primary-sm" onClick={() => void loadAll(true)}>
              Try again
            </button>
          </div>
        )}

        {/* ALL MATCHES */}
        {!loading && !error && mainTab === 'all' && (
          liveWorld.length + upcomingWorld.length + recentWorld.length === 0 ? (
            filteredSim.length > 0 ? (
              <div className="grouped-sections">
                <section className="group-block">
                  <div className="group-header">
                    <h2>
                      <span className="group-dot dot-live" aria-hidden="true" />
                      Live Match Centre
                    </h2>
                    <span className="group-count">
                      {filteredSim.length} {filteredSim.length === 1 ? 'match' : 'matches'}
                    </span>
                  </div>
                  <div className="match-list">
                    {filteredSim.map((summary) => (
                      <MatchCard
                        key={summary.match.id}
                        summary={summary}
                        flashSeq={flashMap[summary.match.id]}
                        pinned={pinnedIds.includes(summary.match.id)}
                        onTogglePin={togglePin}
                      />
                    ))}
                  </div>
                </section>
              </div>
            ) : (
              <div className="empty-panel">
                <p>No matches found matching your filter.</p>
                {hasActiveFilters && (
                  <button type="button" className="btn-primary-sm" onClick={clearFilters}>
                    Clear filters
                  </button>
                )}
              </div>
            )
          ) : (
            <div className="grouped-sections">
              {liveWorld.length > 0 && (
                <section className="group-block">
                  <div className="group-header">
                    <h2>
                      <span className="group-dot dot-live" aria-hidden="true" />
                      Currently Running
                    </h2>
                    <span className="group-count">
                      {liveWorld.length} {liveWorld.length === 1 ? 'match' : 'matches'}
                    </span>
                  </div>
                  <div className="match-list">
                    {liveWorld.map((match) => (
                      <LiveWorldCard
                        key={match.id}
                        match={match}
                        pinned={pinnedIds.includes(match.id)}
                        onTogglePin={togglePin}
                      />
                    ))}
                  </div>
                </section>
              )}

              {upcomingWorld.length > 0 && (
                <section className="group-block">
                  <div className="group-header">
                    <h2>
                      <span className="group-dot dot-upcoming" aria-hidden="true" />
                      Upcoming Fixtures
                    </h2>
                    <span className="group-count">
                      {upcomingWorld.length} {upcomingWorld.length === 1 ? 'match' : 'matches'}
                    </span>
                  </div>
                  <div className="match-list">
                    {upcomingWorld.map((match) => (
                      <LiveWorldCard
                        key={match.id}
                        match={match}
                        pinned={pinnedIds.includes(match.id)}
                        onTogglePin={togglePin}
                      />
                    ))}
                  </div>
                </section>
              )}

              {recentWorld.length > 0 && (
                <section className="group-block">
                  <div className="group-header">
                    <h2>
                      <span className="group-dot dot-recent" aria-hidden="true" />
                      Recent Results
                    </h2>
                    <span className="group-count">
                      {recentWorld.length} {recentWorld.length === 1 ? 'match' : 'matches'}
                    </span>
                  </div>
                  <div className="match-list">
                    {recentWorld.map((match) => (
                      <LiveWorldCard
                        key={match.id}
                        match={match}
                        pinned={pinnedIds.includes(match.id)}
                        onTogglePin={togglePin}
                      />
                    ))}
                  </div>
                </section>
              )}
            </div>
          )
        )}

        {!loading && !error && mainTab === 'live' && (
          liveWorld.length === 0 ? (
            worldMatches.length === 0 && filteredSim.length > 0 ? (
              <div className="match-list">
                {filteredSim.map((summary) => (
                  <MatchCard
                    key={summary.match.id}
                    summary={summary}
                    flashSeq={flashMap[summary.match.id]}
                    pinned={pinnedIds.includes(summary.match.id)}
                    onTogglePin={togglePin}
                  />
                ))}
              </div>
            ) : (
              <div className="empty-panel">
                <p>No live matches match right now.</p>
                <button
                  type="button"
                  className="btn-primary-sm"
                  onClick={() => (hasActiveFilters ? clearFilters() : setMainTab('centre'))}
                >
                  {hasActiveFilters ? 'Clear filters' : 'Open Ball-by-Ball Centre'}
                </button>
              </div>
            )
          ) : (
            <div className="match-list">
              {liveWorld.map((match) => (
                <LiveWorldCard
                  key={match.id}
                  match={match}
                  pinned={pinnedIds.includes(match.id)}
                  onTogglePin={togglePin}
                />
              ))}
            </div>
          )
        )}

        {!loading && !error && mainTab === 'upcoming' && (
          upcomingWorld.length === 0 ? (
            <div className="empty-panel">
              <p>No upcoming fixtures scheduled right now.</p>
              <button
                type="button"
                className="btn-primary-sm"
                onClick={() => (hasActiveFilters ? clearFilters() : setMainTab('all'))}
              >
                {hasActiveFilters ? 'Clear filters' : 'View All Matches'}
              </button>
            </div>
          ) : (
            <div className="match-list">
              {upcomingWorld.map((match) => (
                <LiveWorldCard
                  key={match.id}
                  match={match}
                  pinned={pinnedIds.includes(match.id)}
                  onTogglePin={togglePin}
                />
              ))}
            </div>
          )
        )}

        {!loading && !error && mainTab === 'recent' && (
          recentWorld.length === 0 ? (
            <div className="empty-panel">
              <p>No recent results match your filter.</p>
              {hasActiveFilters && (
                <button type="button" className="btn-primary-sm" onClick={clearFilters}>
                  Clear filters
                </button>
              )}
            </div>
          ) : (
            <div className="match-list">
              {recentWorld.map((match) => (
                <LiveWorldCard
                  key={match.id}
                  match={match}
                  pinned={pinnedIds.includes(match.id)}
                  onTogglePin={togglePin}
                />
              ))}
            </div>
          )
        )}

        {!loading && !error && mainTab === 'centre' && (
          filteredSim.length === 0 ? (
            <div className="empty-panel">
              <p>No matches match your search or format filter.</p>
              <button type="button" className="btn-primary-sm" onClick={clearFilters}>
                Clear filters
              </button>
            </div>
          ) : (
            <div className="match-list">
              {filteredSim.map((summary) => (
                <MatchCard
                  key={summary.match.id}
                  summary={summary}
                  flashSeq={flashMap[summary.match.id]}
                  pinned={pinnedIds.includes(summary.match.id)}
                  onTogglePin={togglePin}
                />
              ))}
            </div>
          )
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

export function HomeClient() {
  return (
    <RequireAuth>
      <Suspense fallback={<div className="auth-gate-shell"><div className="auth-gate-card"><div className="auth-gate-spinner" /><p>Loading scores…</p></div></div>}>
        <HomeContent />
      </Suspense>
    </RequireAuth>
  );
}
