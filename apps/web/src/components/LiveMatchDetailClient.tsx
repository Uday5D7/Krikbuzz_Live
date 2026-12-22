'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  api,
  type LiveScorecardResponse,
  type LiveWorldMatch,
} from '@/lib/api';
import { Navbar } from './Navbar';
import { TeamCrest } from './TeamCrest';
import { RequireAuth } from './RequireAuth';

type Tab = 'overview' | 'scorecard';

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
  const [match, setMatch] = useState<LiveWorldMatch | null>(null);
  const [tab, setTab] = useState<Tab>('overview');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [scorecard, setScorecard] = useState<LiveScorecardResponse | null>(null);
  const [scLoading, setScLoading] = useState(false);
  const [copied, setCopied] = useState(false);

  const loadDetail = useCallback(async () => {
    try {
      const data = await api.getLiveMatch(matchId);
      setMatch(data.match);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load match');
    } finally {
      setLoading(false);
    }
  }, [matchId]);

  useEffect(() => {
    void loadDetail();
    const id = setInterval(() => void loadDetail(), 30_000);
    return () => clearInterval(id);
  }, [loadDetail]);

  async function loadScorecard(force = false) {
    setScLoading(true);
    try {
      const sc = await api.getLiveScorecard(matchId, force);
      setScorecard(sc);
    } finally {
      setScLoading(false);
    }
  }

  function handleTabChange(next: Tab) {
    setTab(next);
    if (next === 'scorecard' && !scorecard && !scLoading) {
      void loadScorecard(false);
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
            <button type="button" className="btn-ghost-sm" onClick={() => void handleShare()}>
              {copied ? 'Link copied!' : 'Share'}
            </button>
            <span className={`world-badge world-badge-${match.state}`}>
              {match.state === 'live' && <span className="tiny-pulse" aria-hidden="true" />}
              {badgeLabel}
            </span>
          </div>
        </div>

        <section className="scoreboard-hero" aria-live="polite">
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

        {tab === 'scorecard' && (
          <section className="panel">
            <div className="section-heading" style={{ marginBottom: 14 }}>
              <h3 style={{ margin: 0 }}>Scorecard</h3>
              <button
                type="button"
                className="btn-ghost-sm"
                onClick={() => void loadScorecard(true)}
                disabled={scLoading}
              >
                {scLoading ? 'Loading…' : 'Refresh'}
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
              scorecard.innings.map((inn, i) => (
                <div key={i} className="sc-inning-block">
                  <div className="sc-inning-head">
                    <h4>{inn.inning}</h4>
                    {inn.totals && (
                      <strong className="tabular">
                        {inn.totals.r}/{inn.totals.w} ({inn.totals.o} ov)
                      </strong>
                    )}
                  </div>

                  {inn.batting.length > 0 && (
                    <div className="table-wrap">
                      <table className="stats-table tabular">
                        <thead>
                          <tr>
                            <th>Batter</th>
                            <th>R</th>
                            <th>B</th>
                            <th>4s</th>
                            <th>6s</th>
                            <th>SR</th>
                          </tr>
                        </thead>
                        <tbody>
                          {inn.batting.map((b, bi) => (
                            <tr key={bi}>
                              <td>
                                <strong>{b.name}</strong>
                                <small className="dismissal-text">{b.dismissal}</small>
                              </td>
                              <td><strong>{b.runs}</strong></td>
                              <td>{b.balls}</td>
                              <td>{b.fours}</td>
                              <td>{b.sixes}</td>
                              <td>{b.strikeRate.toFixed(1)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}

                  <p className="extras-line tabular">
                    Extras: <strong>{inn.extras.r}</strong> (b {inn.extras.b}, lb {inn.extras.lb}, w{' '}
                    {inn.extras.w}, nb {inn.extras.nb}, p {inn.extras.p})
                  </p>

                  {inn.bowling.length > 0 && (
                    <div className="table-wrap">
                      <table className="stats-table tabular">
                        <thead>
                          <tr>
                            <th>Bowler</th>
                            <th>O</th>
                            <th>M</th>
                            <th>R</th>
                            <th>W</th>
                            <th>ECO</th>
                          </tr>
                        </thead>
                        <tbody>
                          {inn.bowling.map((bw, bwi) => (
                            <tr key={bwi}>
                              <td><strong>{bw.name}</strong></td>
                              <td>{bw.overs}</td>
                              <td>{bw.maidens}</td>
                              <td>{bw.runs}</td>
                              <td><strong>{bw.wickets}</strong></td>
                              <td>{bw.economy.toFixed(2)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              ))}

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
