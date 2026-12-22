'use client';

import Link from 'next/link';
import { formatBallBadge, type MatchSummary } from '@krikbuzz/shared';

function badgeTone(label: string): string {
  if (label.startsWith('W')) return 'ball-wicket';
  if (label === '6') return 'ball-six';
  if (label === '4') return 'ball-four';
  if (label.includes('wd') || label.includes('nb') || label.includes('b')) return 'ball-extra';
  if (label === '•') return 'ball-dot';
  return 'ball-run';
}

export function MatchCard({
  summary,
  flashSeq,
  pinned,
  onTogglePin,
}: {
  summary: MatchSummary;
  flashSeq?: number;
  pinned?: boolean;
  onTogglePin?: (id: string) => void;
}) {
  const { match, scoreboard } = summary;
  const inn1 = scoreboard.innings[0];
  const inn2 = scoreboard.innings[1];
  const activeInn = scoreboard.innings[scoreboard.innings.length - 1];
  const lastBalls = activeInn ? activeInn.recentBalls.slice(0, 6).reverse() : [];

  return (
    <Link
      href={`/matches/${encodeURIComponent(match.id)}`}
      className={`match-card ${flashSeq ? 'card-flash' : ''} ${pinned ? 'card-pinned' : ''}`}
    >
      <div className="world-card-top">
        <span className="world-format">{match.format}</span>
        <span className="world-series">{match.competition}</span>
        <span className="world-badge world-badge-live">
          <span className="tiny-pulse" aria-hidden="true" />
          LIVE
        </span>
        {onTogglePin && (
          <button
            type="button"
            className={`pin-btn ${pinned ? 'pinned' : ''}`}
            aria-label={pinned ? `Unpin ${match.title}` : `Pin ${match.title}`}
            aria-pressed={Boolean(pinned)}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              onTogglePin(match.id);
            }}
          >
            {pinned ? '★' : '☆'}
          </button>
        )}
      </div>
      <p className="world-venue">{match.venue}</p>

      <div className="teams">
        <div className="team-row">
          <div className="world-team-id">
            <span className="team-crest-fallback" style={{ width: 32, height: 32 }}>
              {match.teamA.shortName}
            </span>
            <span className="team-name">{match.teamA.name}</span>
          </div>
          <span className="team-score tabular">
            <strong>{inn1 ? `${inn1.runs}/${inn1.wickets}` : '0/0'}</strong>
            <small>{inn1 ? `${inn1.overs} ov` : 'Yet to bat'}</small>
          </span>
        </div>

        <div className="team-row">
          <div className="world-team-id">
            <span className="team-crest-fallback" style={{ width: 32, height: 32 }}>
              {match.teamB.shortName}
            </span>
            <span className="team-name">{match.teamB.name}</span>
          </div>
          <span className="team-score tabular">
            <strong>{inn2 ? `${inn2.runs}/${inn2.wickets}` : 'Yet to bat'}</strong>
            {inn2 && <small>{inn2.overs} ov</small>}
          </span>
        </div>
      </div>

      {lastBalls.length > 0 && (
        <div className="card-balls" aria-label="Recent deliveries">
          {lastBalls.map((ball) => {
            const label = formatBallBadge(ball);
            return (
              <span key={ball.seq} className={`ball-pill ${badgeTone(label)}`}>
                {label}
              </span>
            );
          })}
          {activeInn && (
            <span className="card-crr tabular">CRR {activeInn.runRate.toFixed(2)}</span>
          )}
        </div>
      )}

      <p className="match-update">{scoreboard.statusText}</p>
    </Link>
  );
}
