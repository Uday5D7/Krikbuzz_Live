'use client';

import Link from 'next/link';
import type { LiveWorldMatch } from '@/lib/api';
import { TeamCrest } from './TeamCrest';

function formatLocalKickoff(dateTimeGMT: string | null, fallbackDate: string): string | null {
  if (dateTimeGMT) {
    const parsed = new Date(dateTimeGMT.endsWith('Z') ? dateTimeGMT : `${dateTimeGMT}Z`);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed.toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
    }
  }
  return fallbackDate || null;
}

function findTeamScores(match: LiveWorldMatch, teamName: string) {
  const lower = teamName.toLowerCase();
  return match.score.filter((s) => s.inning.toLowerCase().includes(lower));
}

export function LiveWorldCard({
  match,
  pinned,
  onTogglePin,
}: {
  match: LiveWorldMatch;
  pinned?: boolean;
  onTogglePin?: (id: string) => void;
}) {
  const badgeClass =
    match.state === 'live'
      ? 'world-badge-live'
      : match.state === 'upcoming'
        ? 'world-badge-upcoming'
        : 'world-badge-recent';

  const badgeLabel =
    match.state === 'live' ? 'LIVE' : match.state === 'upcoming' ? 'UPCOMING' : 'RESULT';

  const teamRows = match.teams.length > 0 ? match.teams.slice(0, 2) : [];
  const kickoff = formatLocalKickoff(match.dateTimeGMT, match.date);

  return (
    <Link href={`/live/${encodeURIComponent(match.id)}`} className={`world-card ${pinned ? 'card-pinned' : ''}`}>
      <div className="world-card-top">
        <span className="world-format">{match.matchType}</span>
        <span className="world-series" title={match.seriesName}>
          {match.seriesName}
        </span>
        <span className={`world-badge ${badgeClass}`}>
          {match.state === 'live' && <span className="tiny-pulse" aria-hidden="true" />}
          {badgeLabel}
        </span>
        {onTogglePin && (
          <button
            type="button"
            className={`pin-btn ${pinned ? 'pinned' : ''}`}
            aria-label={pinned ? `Unpin ${match.name}` : `Pin ${match.name}`}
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

      <p className="world-venue">
        {match.venue}
        {kickoff ? ` • ${kickoff}` : ''}
      </p>

      <div className="world-teams">
        {teamRows.length === 0 ? (
          <p className="world-fallback-name">{match.name}</p>
        ) : (
          teamRows.map((team) => {
            const scores = findTeamScores(match, team.name);
            return (
              <div key={team.name} className="world-team-row">
                <div className="world-team-id">
                  <TeamCrest
                    name={team.name}
                    shortName={team.shortName}
                    img={team.img}
                    size={32}
                  />
                  <span className="world-team-name">{team.name}</span>
                </div>
                <div className="world-team-score tabular">
                  {scores.length > 0 ? (
                    scores.map((s, idx) => (
                      <div key={idx} className="score-line">
                        <strong>
                          {s.runs}/{s.wickets}
                        </strong>
                        <small>({s.overs} ov)</small>
                      </div>
                    ))
                  ) : (
                    <small className="yet-to-bat">
                      {match.state === 'upcoming' ? '—' : 'Yet to bat'}
                    </small>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>

      <p className={`world-status state-${match.state}`}>{match.status}</p>
    </Link>
  );
}
