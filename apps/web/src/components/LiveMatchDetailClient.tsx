'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import {
  api,
  getWsBase,
  type LiveScorecardResponse,
  type LiveScoreEvent,
  type LiveWorldMatch,
} from '@/lib/api';
import { Navbar } from './Navbar';
import { TeamCrest } from './TeamCrest';
import { RequireAuth } from './RequireAuth';
import { useToast } from './ToastProvider';

const PINS_KEY = 'krikbuzz_pinned_matches';

function isTracked(matchId: string): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const raw = window.localStorage.getItem(PINS_KEY);
    const list = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(list) && list.includes(matchId);
  } catch {
    return false;
  }
}

function setTracked(matchId: string, on: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    const raw = window.localStorage.getItem(PINS_KEY);
    const list = raw ? (JSON.parse(raw) as unknown) : [];
    const cur = Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : [];
    const next = on ? (cur.includes(matchId) ? cur : [matchId, ...cur]) : cur.filter((x) => x !== matchId);
    window.localStorage.setItem(PINS_KEY, JSON.stringify(next));
  } catch {
    // ignore storage errors
  }
}

type Tab = 'overview' | 'scorecard';

function readInitialTab(): Tab {
  if (typeof window === 'undefined') return 'overview';
  const t = new URLSearchParams(window.location.search).get('tab');
  return t === 'scorecard' ? 'scorecard' : 'overview';
}

function formatUpdatedTime(iso: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function formatKickoff(dateTimeGMT: string | null, fallbackDate: string): string {
  if (dateTimeGMT) {
    const parsed = new Date(dateTimeGMT.endsWith('Z') ? dateTimeGMT : `${dateTimeGMT}Z`);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed.toLocaleString(undefined, {
        weekday: 'short',
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
    }
  }
  return fallbackDate || 'Schedule TBA';
}

function LiveMatchDetailContent({ matchId }: { matchId: string }) {
  const { notify } = useToast();
  const [match, setMatch] = useState<LiveWorldMatch | null>(null);
  const [tab, setTab] = useState<Tab>('overview');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [scorecard, setScorecard] = useState<LiveScorecardResponse | null>(null);
  const [timeline, setTimeline] = useState<LiveScoreEvent[]>([]);
  const [scLoading, setScLoading] = useState(false);
  const [scSyncing, setScSyncing] = useState(false);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [tracking, setTracking] = useState(false);
  const [scoreFlash, setScoreFlash] = useState(false);

  const lastScoreSigRef = useRef<string>('');
  const scInFlightRef = useRef(false);

  const loadScorecard = useCallback(
    async (force = false, silent = false) => {
      if (scInFlightRef.current) return;
      scInFlightRef.current = true;
      if (silent) setScSyncing(true);
      else setScLoading(true);
      try {
        const sc = await api.getLiveScorecard(matchId, force);
        setScorecard(sc);
        setLastUpdatedAt(new Date().toISOString());
      } catch {
        // preserve existing scorecard data on transient poll errors
      } finally {
        scInFlightRef.current = false;
        setScLoading(false);
        setScSyncing(false);
      }
    },
    [matchId],
  );

  // Isolate state per match and honor ?tab=scorecard deep link
  useEffect(() => {
    setMatch(null);
    setScorecard(null);
    setTimeline([]);
    setLastUpdatedAt(null);
    setError(null);
    setLoading(true);
    setTracking(isTracked(matchId));
    lastScoreSigRef.current = '';
    const initial = readInitialTab();
    setTab(initial);
    if (initial === 'scorecard') {
      void loadScorecard(false, false);
    }
    api
      .getLiveTimeline(matchId)
      .then((res) => setTimeline(res.events))
      .catch(() => {});
  }, [matchId, loadScorecard]);

  // Real-time WebSocket push for instant live score tracking updates
  useEffect(() => {
    let closed = false;
    let ws: WebSocket | null = null;
    try {
      ws = new WebSocket(`${getWsBase()}/ws?matchId=*`);
    } catch {
      return;
    }
    ws.onmessage = (ev) => {
      if (closed) return;
      try {
        const msg = JSON.parse(String(ev.data)) as {
          type?: string;
          matchId?: string;
          event?: LiveScoreEvent;
        };
        if (msg.type === 'world_score_diff' && msg.matchId === matchId && msg.event) {
          setTimeline((prev) =>
            prev.some((e) => e.id === msg.event!.id) ? prev : [msg.event!, ...prev].slice(0, 40),
          );
          setScoreFlash(true);
          setTimeout(() => setScoreFlash(false), 1200);
          notify(msg.event.summary, msg.event.deltaWickets > 0 ? 'error' : 'info');
          if (
            tracking &&
            typeof Notification !== 'undefined' &&
            Notification.permission === 'granted'
          ) {
            new Notification('Krikbuzz Live Score', { body: msg.event.summary });
          }
          void loadDetail();
          if (tab === 'scorecard') void loadScorecard(false, true);
        } else if (msg.type === 'world_update') {
          void loadDetail();
        }
      } catch {
        // ignore malformed frame
      }
    };
    return () => {
      closed = true;
      ws?.close();
    };
  }, [matchId, tab, tracking, notify, loadScorecard]);

  const loadDetail = useCallback(async () => {
    try {
      const data = await api.getLiveMatch(matchId);
      setMatch(data.match);
      setError(null);
      setLastUpdatedAt(new Date().toISOString());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load match');
    } finally {
      setLoading(false);
    }
  }, [matchId]);

  useEffect(() => {
    void loadDetail();
    const isLive = match?.state === 'live';
    const intervalMs = isLive ? 20_000 : 60_000;
    const id = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void loadDetail();
    }, intervalMs);
    return () => clearInterval(id);
  }, [loadDetail, match?.state]);

  // Auto-refresh this match's scorecard whenever the live score changes
  useEffect(() => {
    if (!match) return;
    const sig = match.score.map((s) => `${s.inning}:${s.runs}/${s.wickets}:${s.overs}`).join('|');
    const prev = lastScoreSigRef.current;
    lastScoreSigRef.current = sig;
    if (prev && prev !== sig && tab === 'scorecard') {
      void loadScorecard(false, true);
    }
  }, [match, tab, loadScorecard]);

  // Periodic background scorecard auto-update while tracking a live match
  useEffect(() => {
    if (tab !== 'scorecard' || match?.state !== 'live') return;
    const id = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void loadScorecard(false, true);
    }, 30_000);
    return () => clearInterval(id);
  }, [tab, match?.state, loadScorecard]);

  function handleTabChange(next: Tab) {
    setTab(next);
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      if (next === 'scorecard') url.searchParams.set('tab', 'scorecard');
      else url.searchParams.delete('tab');
      window.history.replaceState({}, '', url.pathname + url.search);
    }
    if (next === 'scorecard' && !scorecard && !scInFlightRef.current) {
      void loadScorecard(false, false);
    }
  }

  function handleToggleTrack() {
    const next = !tracking;
    setTracking(next);
    setTracked(matchId, next);
    if (next) {
      if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
        void Notification.requestPermission().catch(() => {});
      }
      notify('Live tracking enabled — you will get instant score & wicket alerts.', 'success');
    } else {
      notify('Live tracking turned off for this match.', 'info');
    }
  }

  async function handleShare() {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // ignore clipboard errors
    }
  }

  if (loading) {
    return (
      <div className="page-shell">
        <Navbar connectionStatus="syncing" />
        <main className="page-container">
          <div className="skeleton-card skeleton-block" style={{ height: 220, marginTop: 24 }} />
          <div className="skeleton-card skeleton-block" style={{ height: 260, marginTop: 16 }} />
        </main>
      </div>
    );
  }

  if (error || !match) {
    return (
      <div className="page-shell">
        <Navbar connectionStatus="offline" />
        <main className="page-container">
          <div className="error-panel" role="alert" style={{ marginTop: 24 }}>
            <p>{error || 'Match not found.'}</p>
            <Link href="/" className="btn-primary-sm">← Back to Live Scores</Link>
          </div>
        </main>
      </div>
    );
  }

  const badgeLabel =
    match.state === 'live' ? 'LIVE NOW' : match.state === 'upcoming' ? 'UPCOMING' : 'RESULT';

  return (
    <div className="page-shell">
      <Navbar connectionStatus={match.state === 'live' ? 'live' : 'syncing'} />

      <main className="page-container">
        <div className="breadcrumb">
          <Link href="/">← All matches</Link>
          <div className="crumb-actions">
            <button
              type="button"
              className={tracking ? 'btn-primary-sm' : 'btn-ghost-sm'}
              onClick={handleToggleTrack}
              aria-pressed={tracking}
            >
              {tracking ? '★ Tracking' : '☆ Track Live'}
            </button>
            <button type="button" className="btn-ghost-sm" onClick={() => void handleShare()}>
              {copied ? 'Link copied!' : 'Share'}
            </button>
            <span className={`world-badge world-badge-${match.state}`}>
              {match.state === 'live' && <span className="tiny-pulse" aria-hidden="true" />}
              {badgeLabel}
            </span>
          </div>
        </div>

        <section className={`scoreboard-hero ${scoreFlash ? 'card-flash' : ''}`} aria-live="polite">
          <div className="sb-top">
            <div>
              <p className="eyebrow">
                {match.matchType} • {match.seriesName}
              </p>
              <h1 className="sb-title">{match.name}</h1>
              <p className="world-hero-venue">
                {match.venue} • {formatKickoff(match.dateTimeGMT, match.date)}
              </p>
            </div>
          </div>

          <div className="world-detail-scores">
            {match.score.length === 0 ? (
              <div className="world-detail-teams-row">
                {match.teams.map((t) => (
                  <div key={t.name} className="world-hero-team">
                    <TeamCrest name={t.name} shortName={t.shortName} img={t.img} size={46} />
                    <div>
                      <strong>{t.name}</strong>
                      <small>{t.shortName}</small>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="inning-summary-grid">
                {match.score.map((s, idx) => (
                  <div key={idx} className="inning-tile">
                    <span className="inning-tile-name">{s.inning}</span>
                    <div className="inning-tile-score tabular">
                      <strong>
                        {s.runs}/{s.wickets}
                      </strong>
                      <span>({s.overs} ov)</span>
                    </div>
                    <small className="tabular">Run rate {s.runRate.toFixed(2)}</small>
                  </div>
                ))}
              </div>
            )}
          </div>

          <p className="sb-status">{match.status}</p>
        </section>

        <div className="cric-tabs" role="tablist" aria-label="Match sections" style={{ marginTop: 18 }}>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'overview'}
            className={`cric-tab ${tab === 'overview' ? 'active' : ''}`}
            onClick={() => handleTabChange('overview')}
          >
            Match Info
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'scorecard'}
            className={`cric-tab ${tab === 'scorecard' ? 'active' : ''}`}
            onClick={() => handleTabChange('scorecard')}
          >
            Scorecard
          </button>
        </div>

        {tab === 'overview' && (
          <section className="panel two-col">
            <div>
              <h3>Match Details</h3>
              <dl className="fact-list">
                <div>
                  <dt>Series</dt>
                  <dd>{match.seriesName}</dd>
                </div>
                <div>
                  <dt>Format</dt>
                  <dd>{match.matchType}</dd>
                </div>
                <div>
                  <dt>Venue</dt>
                  <dd>{match.venue}</dd>
                </div>
                <div>
                  <dt>Start Time (Local)</dt>
                  <dd>{formatKickoff(match.dateTimeGMT, match.date)}</dd>
                </div>
                {(scorecard?.tossWinner || match.tossWinner) && (
                  <div>
                    <dt>Toss</dt>
                    <dd>
                      {scorecard?.tossWinner ?? match.tossWinner}{' '}
                      {(scorecard?.tossChoice ?? match.tossChoice)
                        ? `opted to ${scorecard?.tossChoice ?? match.tossChoice}`
                        : ''}
                    </dd>
                  </div>
                )}
                {(scorecard?.matchWinner || match.matchWinner) && (
                  <div>
                    <dt>Winner</dt>
                    <dd>{scorecard?.matchWinner ?? match.matchWinner}</dd>
                  </div>
                )}
              </dl>
            </div>

            <div>
              <h3>Teams</h3>
              <div className="world-detail-teams-col">
                {match.teams.map((t) => (
                  <div key={t.name} className="world-hero-team">
                    <TeamCrest name={t.name} shortName={t.shortName} img={t.img} size={42} />
                    <div>
                      <strong>{t.name}</strong>
                      <small>{t.shortName}</small>
                    </div>
                  </div>
                ))}
              </div>
              <button
                type="button"
                className="btn-primary-sm"
                style={{ marginTop: 18 }}
                onClick={() => handleTabChange('scorecard')}
              >
                View Full Scorecard →
              </button>
            </div>
          </section>
        )}

        {tab === 'overview' && timeline.length > 0 && (
          <section className="panel" style={{ marginTop: 16 }}>
            <div className="section-heading" style={{ marginBottom: 10 }}>
              <h3 style={{ margin: 0 }}>Live Score Tracker</h3>
              <small className="muted-sm">{timeline.length} recorded updates</small>
            </div>
            <ul className="commentary-list">
              {timeline.slice(0, 12).map((ev) => (
                <li
                  key={ev.id}
                  className={`commentary-row ${ev.deltaWickets > 0 ? 'row-wicket' : ''}`}
                >
                  <span className="comm-over tabular">{ev.overs}</span>
                  <span className={`ball-pill ${ev.deltaWickets > 0 ? 'ball-wicket' : ev.deltaRuns >= 4 ? 'ball-four' : 'ball-run'}`}>
                    {ev.deltaWickets > 0 ? 'W' : ev.deltaRuns > 0 ? `+${ev.deltaRuns}` : '•'}
                  </span>
                  <div className="comm-body">
                    <p>{ev.summary}</p>
                    <small className="muted-sm tabular">
                      {ev.inning} • RR {ev.runRate.toFixed(2)} •{' '}
                      {new Date(ev.at).toLocaleTimeString(undefined, {
                        hour: '2-digit',
                        minute: '2-digit',
                        second: '2-digit',
                      })}
                    </small>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )}

        {tab === 'scorecard' && (
          <section className="panel">
            <div className="section-heading" style={{ marginBottom: 14 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <h3 style={{ margin: 0 }}>Scorecard</h3>
                {match.state === 'live' && (
                  <span className="world-badge world-badge-live" style={{ fontSize: '0.68rem' }}>
                    <span className="tiny-pulse" aria-hidden="true" />
                    {scSyncing ? 'Updating…' : 'Auto-updating'}
                  </span>
                )}
                {formatUpdatedTime(lastUpdatedAt) && (
                  <small className="muted-sm tabular">
                    Updated {formatUpdatedTime(lastUpdatedAt)}
                  </small>
                )}
              </div>
              <button
                type="button"
                className="btn-ghost-sm"
                onClick={() => void loadScorecard(true, Boolean(scorecard))}
                disabled={scLoading || scSyncing}
              >
                {scLoading || scSyncing ? 'Updating…' : 'Refresh'}
              </button>
            </div>

            {/* Real-time Innings Summary (always shown whenever match scores exist) */}
            {(() => {
              const fallbackSummary =
                scorecard?.summary && scorecard.summary.length > 0
                  ? scorecard.summary
                  : match.score.map((s) => {
                      const maxOvers =
                        match.matchType === 'T20' ? 20 : match.matchType === 'ODI' ? 50 : null;
                      const whole = Math.floor(s.overs);
                      const frac = Math.round((s.overs - whole) * 10);
                      const legalBalls = whole * 6 + Math.min(5, Math.max(0, frac));
                      const progressPct = maxOvers
                        ? Math.min(100, Math.round((legalBalls / (maxOvers * 6)) * 100))
                        : null;
                      return {
                        inning: s.inning,
                        runs: s.runs,
                        wickets: s.wickets,
                        overs: s.overs,
                        legalBalls,
                        maxOvers,
                        progressPct,
                        runRate: s.runRate,
                        wicketsLeft: Math.max(0, 10 - s.wickets),
                      };
                    });

              return (
                <>
                  {fallbackSummary.length > 0 && (
                    <div className="sc-summary-grid">
                      {fallbackSummary.map((s, idx) => (
                        <div key={idx} className="sc-summary-card">
                          <div className="sc-summary-top">
                            <span className="inning-tile-name">{s.inning}</span>
                            <span className="sc-rr-pill tabular">RR {s.runRate.toFixed(2)}</span>
                          </div>
                          <div className="sc-summary-score tabular">
                            <strong>
                              {s.runs}/{s.wickets}
                            </strong>
                            <span>
                              ({s.overs}
                              {s.maxOvers ? ` / ${s.maxOvers}` : ''} ov)
                            </span>
                          </div>
                          {s.progressPct !== null && (
                            <div
                              className="sc-progress-track"
                              role="progressbar"
                              aria-valuenow={s.progressPct}
                              aria-valuemin={0}
                              aria-valuemax={100}
                              aria-label={`${s.inning} overs progress`}
                            >
                              <div
                                className="sc-progress-fill"
                                style={{ width: `${s.progressPct}%` }}
                              />
                            </div>
                          )}
                          <div className="sc-summary-meta tabular">
                            <span>{s.wicketsLeft} wickets in hand</span>
                            {s.maxOvers && (
                              <span>
                                {Math.max(0, s.maxOvers * 6 - s.legalBalls)} balls remaining
                              </span>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="sc-facts-strip">
                    <div>
                      <small>Format</small>
                      <strong>{match.matchType}</strong>
                    </div>
                    <div>
                      <small>Venue</small>
                      <strong>{match.venue}</strong>
                    </div>
                    {(scorecard?.tossWinner || match.tossWinner) && (
                      <div>
                        <small>Toss</small>
                        <strong>
                          {scorecard?.tossWinner ?? match.tossWinner}
                          {(scorecard?.tossChoice ?? match.tossChoice)
                            ? ` (${scorecard?.tossChoice ?? match.tossChoice})`
                            : ''}
                        </strong>
                      </div>
                    )}
                    <div>
                      <small>Status</small>
                      <strong>{scorecard?.matchWinner ?? match.matchWinner ?? match.status}</strong>
                    </div>
                  </div>
                </>
              );
            })()}

            {scLoading && (
              <div
                className="skeleton-card skeleton-block"
                style={{ height: 180, marginTop: 16 }}
                aria-busy="true"
              />
            )}

            {!scLoading && scorecard && !scorecard.available && (
              <div className="sc-notice" role="status">
                <span>
                  {scorecard.message ||
                    'Detailed batting and bowling lines are not published for this fixture yet. Showing live innings summary and available squads.'}
                </span>
                <Link href="/matches/demo" className="btn-ghost-sm">
                  Live Ball-by-Ball Centre →
                </Link>
              </div>
            )}

            {!scLoading &&
              scorecard?.available &&
              scorecard.innings.map((inn, i) => {
                const totalRuns = inn.totals?.r ?? 0;
                const totalWkts = inn.totals?.w ?? 0;
                const totalOvers = inn.totals?.o ?? 0;
                const rr =
                  typeof inn.totals?.rr === 'number'
                    ? inn.totals.rr
                    : (() => {
                        const w = Math.floor(totalOvers);
                        const b = Math.round((totalOvers - w) * 10);
                        const balls = w * 6 + Math.min(5, Math.max(0, b));
                        return balls > 0 ? (totalRuns * 6) / balls : 0;
                      })();
                const teamLabel = inn.inning.replace(/\s+Innings?\s*\d*$/i, '').trim() || inn.inning;
                const squadForLinks =
                  inn.teamSlug && scorecard.squads
                    ? scorecard.squads.find((sq) => sq.slug === inn.teamSlug)
                    : undefined;

                return (
                  <div key={i} className="cbz-inning-block">
                    <div className="cbz-inning-head">
                      <span>{teamLabel}</span>
                      {inn.totals && (
                        <strong className="tabular">
                          {totalRuns}-{totalWkts} ({totalOvers} Ov)
                        </strong>
                      )}
                    </div>

                    {inn.batting.length > 0 && (
                      <div className="table-wrap">
                        <table className="cbz-table tabular">
                          <thead>
                            <tr>
                              <th className="cbz-col-name">Batter</th>
                              <th className="cbz-col-dismissal" aria-label="Dismissal" />
                              <th>R</th>
                              <th>B</th>
                              <th>4s</th>
                              <th>6s</th>
                              <th>SR</th>
                            </tr>
                          </thead>
                          <tbody>
                            {inn.batting.map((b, bi) => {
                              const tagMatch = squadForLinks?.players.find(
                                (p) => p.name.toLowerCase() === b.name.toLowerCase(),
                              );
                              const suffix =
                                tagMatch?.tag === 'C/WK'
                                  ? ' (c & wk)'
                                  : tagMatch?.tag === 'C'
                                    ? ' (c)'
                                    : tagMatch?.tag === 'WK'
                                      ? ' (wk)'
                                      : '';
                              return (
                                <tr key={bi}>
                                  <td className="cbz-col-name">
                                    {inn.teamSlug ? (
                                      <Link href={`/teams/${inn.teamSlug}`} className="cbz-player-link">
                                        {b.name}
                                        {suffix}
                                      </Link>
                                    ) : (
                                      <span className="cbz-player-link">
                                        {b.name}
                                        {suffix}
                                      </span>
                                    )}
                                  </td>
                                  <td className="cbz-col-dismissal">{b.dismissal}</td>
                                  <td><strong>{b.runs}</strong></td>
                                  <td>{b.balls}</td>
                                  <td>{b.fours}</td>
                                  <td>{b.sixes}</td>
                                  <td>{b.strikeRate.toFixed(2)}</td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    )}

                    <div className="cbz-kv-row tabular">
                      <span className="cbz-kv-label">Extras</span>
                      <span className="cbz-kv-value">
                        <strong>{inn.extras.r}</strong> (b {inn.extras.b}, lb {inn.extras.lb}, w{' '}
                        {inn.extras.w}, nb {inn.extras.nb}, p {inn.extras.p})
                      </span>
                    </div>

                    {inn.totals && (
                      <div className="cbz-kv-row cbz-total-row tabular">
                        <span className="cbz-kv-label">Total</span>
                        <span className="cbz-kv-value">
                          <strong>
                            {totalRuns}-{totalWkts}
                          </strong>{' '}
                          ({totalOvers} Overs, RR: {rr.toFixed(2)})
                        </span>
                      </div>
                    )}

                    {inn.yetToBat && inn.yetToBat.length > 0 && (
                      <div className="cbz-yet-row">
                        <span className="cbz-kv-label">Yet to bat</span>
                        <span className="cbz-yet-list">
                          {inn.yetToBat.map((name, yi) => (
                            <span key={name}>
                              {inn.teamSlug ? (
                                <Link href={`/teams/${inn.teamSlug}`} className="cbz-player-link">
                                  {name}
                                </Link>
                              ) : (
                                <span className="cbz-player-link">{name}</span>
                              )}
                              {yi < inn.yetToBat!.length - 1 ? ', ' : ''}
                            </span>
                          ))}
                        </span>
                      </div>
                    )}

                    {inn.bowling.length > 0 && (
                      <div className="table-wrap" style={{ marginTop: 10 }}>
                        <table className="cbz-table tabular">
                          <thead>
                            <tr>
                              <th className="cbz-col-bowler">Bowler</th>
                              <th>O</th>
                              <th>M</th>
                              <th>R</th>
                              <th>W</th>
                              <th>NB</th>
                              <th>WD</th>
                              <th>ECO</th>
                            </tr>
                          </thead>
                          <tbody>
                            {inn.bowling.map((bw, bwi) => (
                              <tr key={bwi}>
                                <td className="cbz-col-bowler">
                                  <span className="cbz-player-link">{bw.name}</span>
                                </td>
                                <td>{bw.overs}</td>
                                <td>{bw.maidens}</td>
                                <td>{bw.runs}</td>
                                <td><strong>{bw.wickets}</strong></td>
                                <td>{bw.noBalls}</td>
                                <td>{bw.wides}</td>
                                <td>{bw.economy.toFixed(2)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                );
              })}

            {/* Matched Team Squads (real 2026 rosters) */}
            {!scLoading && scorecard?.squads && scorecard.squads.length > 0 && (
              <div className="sc-squads-section">
                <div className="section-heading" style={{ marginBottom: 12 }}>
                  <h4 style={{ margin: 0 }}>Team Squads</h4>
                  <small className="muted-sm">Updated {scorecard.squads[0]?.updatedAt}</small>
                </div>
                <div className="sc-squad-grid">
                  {scorecard.squads.map((sq) => (
                    <div key={sq.slug} className="sc-squad-card">
                      <div className="sc-squad-head" style={{ borderTopColor: sq.color }}>
                        <div>
                          <strong>{sq.name}</strong>
                          <small>Captain: {sq.captain}</small>
                        </div>
                        <Link href={`/teams/${sq.slug}`} className="btn-ghost-sm">
                          Full squad
                        </Link>
                      </div>
                      <ul className="sc-player-list">
                        {sq.players.map((pl) => (
                          <li key={pl.name} className="sc-player-row">
                            <div>
                              <strong>{pl.name}</strong>
                              {pl.tag && <span className="sc-tag">{pl.tag}</span>}
                            </div>
                            <span className="muted-sm">{pl.role}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </section>
        )}
      </main>
    </div>
  );
}

export function LiveMatchDetailClient({ matchId }: { matchId: string }) {
  return (
    <RequireAuth>
      <LiveMatchDetailContent matchId={matchId} />
    </RequireAuth>
  );
}
