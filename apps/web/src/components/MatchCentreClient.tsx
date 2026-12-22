'use client';

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from 'react';
import Link from 'next/link';
import {
  formatBallBadge,
  PREDICTION_BUCKETS,
  type ChatMessage,
  type Delivery,
  type InningsSummary,
  type LeaderboardEntry,
  type MatchDetail,
  type PredictionBucket,
  type PredictionRecord,
  type UserPublic,
  type WsServerMessage,
} from '@krikbuzz/shared';
import {
  api,
  getWsBase,
  loadMatchSnapshot,
  loadStoredAuth,
  saveMatchSnapshot,
  type AskResponse,
  type SquadPlayer,
} from '@/lib/api';
import { Navbar } from './Navbar';
import { RequireAuth } from './RequireAuth';
import { useToast } from './ToastProvider';

type TabKey = 'live' | 'scorecard' | 'predict' | 'chat' | 'ask';
const TABS: Array<{ key: TabKey; label: string }> = [
  { key: 'live', label: 'Live Feed' },
  { key: 'scorecard', label: 'Scorecard' },
  { key: 'predict', label: 'Predictions' },
  { key: 'chat', label: 'Fan Chat' },
  { key: 'ask', label: 'Ask AI' },
];

function ballTone(label: string): string {
  if (label.startsWith('W')) return 'ball-wicket';
  if (label === '6') return 'ball-six';
  if (label === '4') return 'ball-four';
  if (label.includes('wd') || label.includes('nb') || label.includes('b')) return 'ball-extra';
  if (label === '•') return 'ball-dot';
  return 'ball-run';
}

function MatchCentreContent({ matchId }: { matchId: string }) {
  const { notify } = useToast();
  const [detail, setDetail] = useState<MatchDetail | null>(null);
  const [balls, setBalls] = useState<Delivery[]>([]);
  const [commFilter, setCommFilter] = useState<'all' | 'wickets' | 'boundaries'>('all');
  const [summaries, setSummaries] = useState<InningsSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [connectionStatus, setConnectionStatus] = useState<'live' | 'syncing' | 'offline'>('syncing');
  const [activeTab, setActiveTab] = useState<TabKey>('live');
  const [selectedInnings, setSelectedInnings] = useState<1 | 2>(1);
  const [viewedSquadSlug, setViewedSquadSlug] = useState<string | null>(null);
  const [viewedSquadPlayers, setViewedSquadPlayers] = useState<SquadPlayer[]>([]);
  const [alertBanner, setAlertBanner] = useState<{ text: string; tone: 'wicket' | 'six' | 'info' } | null>(null);

  const [user, setUser] = useState<UserPublic | null>(null);
  const [token, setToken] = useState<string | null>(null);

  // Predictions state
  const [myPredictions, setMyPredictions] = useState<PredictionRecord[]>([]);
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [predOver, setPredOver] = useState<number>(1);
  const [predBucket, setPredBucket] = useState<PredictionBucket>('6-10');
  const [predFeedback, setPredFeedback] = useState<string | null>(null);

  // Chat state
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [chatInput, setChatInput] = useState('');
  const [chatFeedback, setChatFeedback] = useState<string | null>(null);
  const [sendingChat, setSendingChat] = useState(false);

  // Ask AI state
  const [askInput, setAskInput] = useState('');
  const [askResult, setAskResult] = useState<AskResponse | null>(null);
  const [asking, setAsking] = useState(false);
  const [listening, setListening] = useState(false);

  const lastSeqRef = useRef(0);
  const seenSeqsRef = useRef<Set<number>>(new Set());
  const wsRef = useRef<WebSocket | null>(null);
  const retryRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const syncAuth = () => {
      const auth = loadStoredAuth();
      setUser(auth.user);
      setToken(auth.token);
    };
    syncAuth();
    window.addEventListener('krikbuzz-auth-changed', syncAuth);
    return () => window.removeEventListener('krikbuzz-auth-changed', syncAuth);
  }, []);

  const flashBanner = useCallback((text: string, tone: 'wicket' | 'six' | 'info') => {
    setAlertBanner({ text, tone });
    setTimeout(() => {
      setAlertBanner((curr) => (curr?.text === text ? null : curr));
    }, 3800);
  }, []);

  const hydrate = useCallback(async () => {
    const cached = loadMatchSnapshot(matchId);
    if (cached && !detail) {
      setDetail(cached);
      setBalls(cached.recentBalls);
      setSummaries(cached.summaries);
      lastSeqRef.current = cached.match.lastSeq;
    }

    try {
      const [fresh, lb, chat] = await Promise.all([
        api.getMatch(matchId),
        api.getLeaderboard(matchId),
        api.getChat(matchId, loadStoredAuth().token),
      ]);
      setDetail(fresh);
      setBalls(fresh.recentBalls);
      setSummaries(fresh.summaries);
      setSelectedInnings(fresh.scoreboard.currentInnings);
      setLeaderboard(lb.entries);
      setMessages(chat.messages);
      lastSeqRef.current = fresh.match.lastSeq;
      for (const b of fresh.recentBalls) seenSeqsRef.current.add(b.seq);
      saveMatchSnapshot(fresh);

      const currentInn = fresh.scoreboard.innings[fresh.scoreboard.innings.length - 1];
      const nextOpenOver = Math.min(
        fresh.match.oversPerInnings,
        Math.floor((currentInn?.legalBalls ?? 0) / 6) + 2,
      );
      setPredOver(Math.max(1, nextOpenOver));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load match');
    } finally {
      setLoading(false);
    }
  }, [matchId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    void hydrate();
  }, [hydrate]);

  useEffect(() => {
    if (!token) {
      setMyPredictions([]);
      return;
    }
    void api
      .getMyPredictions(matchId, token)
      .then((res) => setMyPredictions(res.predictions))
      .catch(() => {});
    void api
      .getChat(matchId, token)
      .then((res) => setMessages(res.messages))
      .catch(() => {});
  }, [matchId, token]);

  // WebSocket with zero-gap reconnect replay (?since=<lastSeq>)
  useEffect(() => {
    let closed = false;
    let attempt = 0;

    const connect = () => {
      if (closed) return;
      setConnectionStatus('syncing');
      const since = lastSeqRef.current;
      const ws = new WebSocket(
        `${getWsBase()}/ws?matchId=${encodeURIComponent(matchId)}&since=${since}`,
      );
      wsRef.current = ws;

      ws.onopen = () => {
        attempt = 0;
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(String(event.data)) as WsServerMessage;
          if (msg.type === 'sync_complete') {
            setConnectionStatus('live');
            if (msg.lastSeq > lastSeqRef.current) lastSeqRef.current = msg.lastSeq;
            return;
          }

          if (msg.type === 'ball') {
            if (seenSeqsRef.current.has(msg.seq)) return;
            seenSeqsRef.current.add(msg.seq);
            lastSeqRef.current = Math.max(lastSeqRef.current, msg.seq);

            setBalls((prev) => [msg.data, ...prev].slice(0, 60));
            if (msg.scoreboard) {
              setDetail((prev) => {
                if (!prev) return prev;
                const updated: MatchDetail = {
                  ...prev,
                  match: { ...prev.match, lastSeq: msg.seq },
                  scoreboard: msg.scoreboard,
                };
                saveMatchSnapshot(updated);
                return updated;
              });
              setSelectedInnings(msg.scoreboard.currentInnings);
            } else {
              void api.getMatch(matchId).then((fresh) => {
                setDetail(fresh);
                saveMatchSnapshot(fresh);
              });
            }

            if (msg.data.wicket) {
              flashBanner(`WICKET! ${msg.data.playerOut ?? msg.data.batter} is out!`, 'wicket');
            } else if (msg.data.runs === 6) {
              flashBanner(`MAXIMUM! Six by ${msg.data.batter}!`, 'six');
            }
            return;
          }

          if (msg.type === 'commentary') {
            setBalls((prev) =>
              prev.map((b) =>
                b.seq === msg.seq
                  ? { ...b, commentary: msg.commentary, commentarySource: msg.source }
                  : b,
              ),
            );
            return;
          }

          if (msg.type === 'leaderboard') {
            setLeaderboard(msg.entries);
            const auth = loadStoredAuth();
            if (auth.token) {
              void api
                .getMyPredictions(matchId, auth.token)
                .then((res) => setMyPredictions(res.predictions))
                .catch(() => {});
            }
            return;
          }

          if (msg.type === 'chat') {
            setMessages((prev) =>
              prev.some((m) => m.id === msg.message.id) ? prev : [...prev, msg.message].slice(-100),
            );
            return;
          }

          if (msg.type === 'chat_deleted') {
            setMessages((prev) => prev.filter((m) => m.id !== msg.messageId));
            return;
          }

          if (msg.type === 'summary') {
            setSummaries((prev) =>
              prev.some((s) => s.innings === msg.summary.innings)
                ? prev
                : [...prev, msg.summary],
            );
            flashBanner(`Innings ${msg.summary.innings} summary ready!`, 'info');
            return;
          }

          if (msg.type === 'cycle_reset') {
            lastSeqRef.current = msg.lastSeq;
            setBalls([]);
            setSummaries([]);
            setMyPredictions([]);
            void hydrate();
            flashBanner(`New simulated match cycle #${msg.cycleNumber} started!`, 'info');
          }
        } catch {
          // ignore malformed frames
        }
      };

      ws.onclose = () => {
        if (closed) return;
        setConnectionStatus('offline');
        const delay = Math.min(10_000, 1000 * 2 ** attempt);
        attempt += 1;
        retryRef.current = setTimeout(connect, delay);
      };

      ws.onerror = () => ws.close();
    };

    connect();
    return () => {
      closed = true;
      if (retryRef.current) clearTimeout(retryRef.current);
      wsRef.current?.close();
    };
  }, [matchId, flashBanner, hydrate]);

  function handleTabKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    const idx = TABS.findIndex((t) => t.key === activeTab);
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      setActiveTab(TABS[(idx + 1) % TABS.length]!.key);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      setActiveTab(TABS[(idx - 1 + TABS.length) % TABS.length]!.key);
    }
  }

  async function handlePredict(e: FormEvent) {
    e.preventDefault();
    if (!token || !detail) return;
    setPredFeedback(null);
    try {
      const res = await api.submitPrediction(matchId, token, {
        innings: detail.scoreboard.currentInnings,
        over: predOver,
        bucket: predBucket,
      });
      setMyPredictions((prev) => [...prev, res.prediction]);
      setPredFeedback(`Locked in ${predBucket} runs for Over ${predOver}!`);
      notify(`Prediction locked for Over ${predOver}!`, 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Prediction rejected';
      setPredFeedback(msg);
      notify(msg, 'error');
    }
  }

  async function handleChatSend(e: FormEvent) {
    e.preventDefault();
    if (!token || !chatInput.trim()) return;
    setSendingChat(true);
    setChatFeedback(null);
    try {
      await api.postChat(matchId, token, chatInput.trim());
      setChatInput('');
    } catch (err) {
      setChatFeedback(err instanceof Error ? err.message : 'Message blocked');
    } finally {
      setSendingChat(false);
    }
  }

  async function handleReport(messageId: string) {
    if (!token) return;
    try {
      await api.reportChat(messageId, token, 'Abusive or spam content');
      setChatFeedback('Message reported to moderators.');
      notify('Message reported.', 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not report';
      setChatFeedback(msg);
      notify(msg, 'error');
    }
  }

  async function handleBlock(userId: string) {
    if (!token) return;
    try {
      await api.blockUser(userId, token);
      setMessages((prev) => prev.filter((m) => m.userId !== userId));
      setChatFeedback('User blocked from your chat feed.');
      notify('User blocked.', 'info');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not block user';
      setChatFeedback(msg);
      notify(msg, 'error');
    }
  }

  async function handleAsk(questionText?: string) {
    const q = (questionText ?? askInput).trim();
    if (!q) return;
    setAskInput(q);
    setAsking(true);
    try {
      const res = await api.askMatch(matchId, q);
      setAskResult(res);
    } catch (err) {
      setAskResult({
        answer: err instanceof Error ? err.message : 'Failed to answer question',
        grounded: false,
        refused: true,
        source: 'refusal-gate',
      });
    } finally {
      setAsking(false);
    }
  }

  function handleVoiceAsk() {
    const win = window as unknown as {
      SpeechRecognition?: new () => {
        lang: string;
        start: () => void;
        onresult: (ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
        onerror: () => void;
        onend: () => void;
      };
      webkitSpeechRecognition?: new () => {
        lang: string;
        start: () => void;
        onresult: (ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
        onerror: () => void;
        onend: () => void;
      };
    };
    const SR = win.SpeechRecognition ?? win.webkitSpeechRecognition;
    if (!SR) {
      setAskResult({
        answer: 'Voice input is not supported in this browser.',
        grounded: true,
        refused: true,
        source: 'refusal-gate',
      });
      return;
    }
    const recognition = new SR();
    recognition.lang = 'en-IN';
    setListening(true);
    recognition.onresult = (ev) => {
      const transcript = ev.results[0]?.[0]?.transcript ?? '';
      if (transcript) void handleAsk(transcript);
    };
    recognition.onerror = () => setListening(false);
    recognition.onend = () => setListening(false);
    recognition.start();
  }

  async function handleAdminSim(body: { count?: number; runs?: number; wicket?: boolean; extra?: string }) {
    if (!token) return;
    try {
      await api.adminSimulate(matchId, token, body);
    } catch (err) {
      flashBanner(err instanceof Error ? err.message : 'Simulation failed', 'info');
    }
  }

  const activeInn = useMemo(() => {
    if (!detail) return null;
    return detail.scoreboard.innings[detail.scoreboard.innings.length - 1] ?? null;
  }, [detail]);

  const viewedInn = useMemo(() => {
    if (!detail) return null;
    return (
      detail.scoreboard.innings.find((i) => i.innings === selectedInnings) ??
      detail.scoreboard.innings[detail.scoreboard.innings.length - 1] ??
      null
    );
  }, [detail, selectedInnings]);

  const viewedTeamName = viewedInn?.battingTeam.name ?? '';
  const viewedTeamShort = viewedInn?.battingTeam.shortName ?? '';

  useEffect(() => {
    if (!viewedTeamName && !viewedTeamShort) return;
    let cancelled = false;
    api
      .listTeams('all')
      .then((res) => {
        const match = res.teams.find(
          (t) =>
            t.name.toLowerCase() === viewedTeamName.toLowerCase() ||
            t.shortName.toLowerCase() === viewedTeamShort.toLowerCase(),
        );
        if (!match) {
          if (!cancelled) {
            setViewedSquadSlug(null);
            setViewedSquadPlayers([]);
          }
          return null;
        }
        return api.getTeam(match.slug);
      })
      .then((teamRes) => {
        if (!cancelled && teamRes?.team) {
          setViewedSquadSlug(teamRes.team.slug);
          setViewedSquadPlayers(teamRes.team.players);
        }
      })
      .catch(() => {
        // ignore optional squad lookup failures
      });
    return () => {
      cancelled = true;
    };
  }, [viewedTeamName, viewedTeamShort]);

  if (loading && !detail) {
    return (
      <div className="page-shell">
        <Navbar connectionStatus={connectionStatus} />
        <main className="page-container">
          <div className="skeleton-card skeleton-block" style={{ height: 260, marginTop: 24 }} aria-busy="true" />
          <div className="skeleton-card skeleton-block" style={{ height: 320, marginTop: 16 }} />
        </main>
      </div>
    );
  }

  if (error && !detail) {
    return (
      <div className="page-shell">
        <Navbar connectionStatus="offline" />
        <main className="page-container">
          <div className="error-panel" role="alert" style={{ marginTop: 24 }}>
            <p>{error}</p>
            <Link href="/" className="btn-primary-sm">← Back to matches</Link>
          </div>
        </main>
      </div>
    );
  }

  if (!detail || !activeInn) return null;
  const { match, scoreboard } = detail;

  return (
    <div className="page-shell">
      <Navbar connectionStatus={connectionStatus} />

      <main className="page-container">
        {alertBanner && (
          <div
            className={`event-toast toast-${alertBanner.tone}`}
            role="alert"
            aria-live="assertive"
          >
            {alertBanner.text}
          </div>
        )}

        <div className="breadcrumb">
          <Link href="/">← All matches</Link>
          <span className="world-badge world-badge-live">
            <span className="tiny-pulse" aria-hidden="true" />
            LIVE
          </span>
        </div>

      {/* Live Scoreboard Hero */}
      <section className="scoreboard-hero" aria-live="polite">
        <div className="sb-top">
          <div>
            <p className="eyebrow">{match.competition} • {match.venue}</p>
            <h1 className="sb-title">{match.title}</h1>
          </div>
          <div className="sb-seq tabular">
            <span>SEQ #{match.lastSeq}</span>
            <button type="button" className="btn-ghost-sm" onClick={() => void hydrate()}>
              Sync
            </button>
          </div>
        </div>

        <div className="sb-main">
          <div className="sb-score-block">
            <span className="sb-team-label">{activeInn.battingTeam.name}</span>
            <div className="sb-runs tabular">
              {activeInn.runs}/{activeInn.wickets}
              <span className="sb-overs">({activeInn.overs} / {match.oversPerInnings} ov)</span>
            </div>
            <p className="sb-status">{scoreboard.statusText}</p>
          </div>

          <div className="sb-rates tabular">
            <div className="rate-chip">
              <span>CRR</span>
              <strong>{activeInn.runRate.toFixed(2)}</strong>
            </div>
            {scoreboard.target !== null && (
              <div className="rate-chip">
                <span>TARGET</span>
                <strong>{scoreboard.target}</strong>
              </div>
            )}
            {scoreboard.requiredRunRate !== null && scoreboard.requiredRunRate > 0 && (
              <div className="rate-chip rate-accent">
                <span>RRR</span>
                <strong>{scoreboard.requiredRunRate.toFixed(2)}</strong>
              </div>
            )}
          </div>
        </div>

        {/* Crease summary */}
        <div className="crease-grid">
          <div className="crease-card">
            <p className="crease-label">AT THE CREASE</p>
            {[scoreboard.activeStriker, scoreboard.activeNonStriker]
              .filter(Boolean)
              .map((b) => (
                <div key={b!.name} className="crease-row tabular">
                  <span className="player-name">
                    {b!.name} {b!.onStrike ? '*' : ''}
                  </span>
                  <span>
                    <strong>{b!.runs}</strong> ({b!.balls}) • {b!.fours}×4 {b!.sixes}×6 • SR {b!.strikeRate}
                  </span>
                </div>
              ))}
          </div>

          <div className="crease-card">
            <p className="crease-label">BOWLER &amp; PARTNERSHIP</p>
            {scoreboard.activeBowler && (
              <div className="crease-row tabular">
                <span className="player-name">{scoreboard.activeBowler.name}</span>
                <span>
                  <strong>{scoreboard.activeBowler.wickets}/{scoreboard.activeBowler.runsConceded}</strong>{' '}
                  ({scoreboard.activeBowler.overs}) • ECON {scoreboard.activeBowler.economy}
                </span>
              </div>
            )}
            {activeInn.currentPartnership && (
              <p className="partnership-line tabular">
                Partnership: <strong>{activeInn.currentPartnership.runs}</strong> runs ({activeInn.currentPartnership.balls} balls)
              </p>
            )}
          </div>
        </div>

        {/* This Over pills */}
        <div className="this-over-row">
          <span className="crease-label">THIS OVER</span>
          <div className="ball-strip">
            {activeInn.currentOverBalls.length === 0 ? (
              <span className="muted-sm">New over about to begin</span>
            ) : (
              activeInn.currentOverBalls.map((label, idx) => (
                <span key={`${idx}-${label}`} className={`ball-pill ${ballTone(label)}`}>
                  {label}
                </span>
              ))
            )}
          </div>
        </div>
      </section>

      {/* Innings Summary Highlight Card */}
      {summaries.length > 0 && (
        <section className="summary-strip" aria-label="Innings summaries">
          {summaries.map((sum) => (
            <article key={sum.innings} className="summary-card">
              <p className="eyebrow">INNINGS {sum.innings} SUMMARY</p>
              <h3>{sum.headline}</h3>
              <ul>
                {sum.highlights.map((h, i) => (
                  <li key={i}>{h}</li>
                ))}
              </ul>
            </article>
          ))}
        </section>
      )}

      {/* Admin quick simulate bar */}
      {user?.role === 'admin' && (
        <div className="admin-bar">
          <span>ADMIN CONTROLS:</span>
          <button type="button" className="btn-ghost-sm" onClick={() => void handleAdminSim({ count: 1 })}>
            +1 Ball
          </button>
          <button type="button" className="btn-ghost-sm" onClick={() => void handleAdminSim({ runs: 4 })}>
            Four
          </button>
          <button type="button" className="btn-ghost-sm" onClick={() => void handleAdminSim({ runs: 6 })}>
            Six
          </button>
          <button type="button" className="btn-ghost-sm btn-danger-text" onClick={() => void handleAdminSim({ wicket: true })}>
            Wicket
          </button>
          <button type="button" className="btn-ghost-sm" onClick={() => void handleAdminSim({ extra: 'wide' })}>
            Wide
          </button>
          <button type="button" className="btn-ghost-sm" onClick={() => void handleAdminSim({ count: 6 })}>
            +1 Over
          </button>
        </div>
      )}

      {/* Accessible Tabs */}
      <div
        className="section-tabs"
        role="tablist"
        aria-label="Match views"
        onKeyDown={handleTabKeyDown}
      >
        {TABS.map((tab) => (
          <button
            key={tab.key}
            type="button"
            role="tab"
            id={`tab-${tab.key}`}
            aria-selected={activeTab === tab.key}
            aria-controls={`panel-${tab.key}`}
            className={activeTab === tab.key ? 'active' : ''}
            onClick={() => setActiveTab(tab.key)}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* LIVE FEED */}
      {activeTab === 'live' && (
        <section id="panel-live" role="tabpanel" aria-labelledby="tab-live" className="panel">
          <div className="comm-filter-bar" role="group" aria-label="Filter commentary">
            {(
              [
                ['all', 'All Balls'],
                ['wickets', 'Wickets'],
                ['boundaries', 'Boundaries (4s & 6s)'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                className={`filter-pill ${commFilter === key ? 'active' : ''}`}
                onClick={() => setCommFilter(key)}
              >
                {label}
              </button>
            ))}
          </div>

          {(() => {
            const shown = balls.filter((b) => {
              if (commFilter === 'wickets') return b.wicket;
              if (commFilter === 'boundaries') return b.runs === 4 || b.runs === 6;
              return true;
            });
            if (shown.length === 0) {
              return (
                <p className="empty-panel">
                  {balls.length === 0
                    ? 'Waiting for the first ball…'
                    : 'No deliveries match this filter yet.'}
                </p>
              );
            }
            return (
              <ul className="commentary-list">
                {shown.map((ball) => {
                  const badge = formatBallBadge(ball);
                  return (
                    <li key={ball.seq} className={`commentary-row ${ball.wicket ? 'row-wicket' : ''}`}>
                      <span className="comm-over tabular">{ball.displayOver}</span>
                      <span className={`ball-pill ${ballTone(badge)}`}>{badge}</span>
                      <div className="comm-body">
                        <p>{ball.commentary}</p>
                        <small className="muted-sm">
                          {ball.bowler} to {ball.batter}
                          {ball.commentarySource === 'gemini' ? ' • Live' : ''}
                        </small>
                      </div>
                    </li>
                  );
                })}
              </ul>
            );
          })()}
        </section>
      )}

      {/* SCORECARD */}
      {activeTab === 'scorecard' && viewedInn && (
        <section id="panel-scorecard" role="tabpanel" aria-labelledby="tab-scorecard" className="panel">
          {scoreboard.innings.length > 1 && (
            <div className="innings-switch">
              {scoreboard.innings.map((inn) => (
                <button
                  key={inn.innings}
                  type="button"
                  className={`filter-pill ${selectedInnings === inn.innings ? 'active' : ''}`}
                  onClick={() => setSelectedInnings(inn.innings)}
                >
                  {inn.battingTeam.shortName} ({inn.runs}-{inn.wickets})
                </button>
              ))}
            </div>
          )}

          {(() => {
            return (
              <div className="cbz-inning-block">
                <div className="cbz-inning-head">
                  <span>{viewedInn.battingTeam.name}</span>
                  <strong className="tabular">
                    {viewedInn.runs}-{viewedInn.wickets} ({viewedInn.overs} Ov)
                  </strong>
                </div>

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
                      {viewedInn.batters.map((b) => (
                        <tr key={b.name}>
                          <td className="cbz-col-name">
                            <span className="cbz-player-link">
                              {b.name}
                              {b.onStrike ? ' *' : ''}
                            </span>
                          </td>
                          <td className="cbz-col-dismissal">
                            {b.out ? b.dismissal : 'batting'}
                          </td>
                          <td><strong>{b.runs}</strong></td>
                          <td>{b.balls}</td>
                          <td>{b.fours}</td>
                          <td>{b.sixes}</td>
                          <td>{b.strikeRate.toFixed(2)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="cbz-kv-row tabular">
                  <span className="cbz-kv-label">Extras</span>
                  <span className="cbz-kv-value">
                    <strong>{viewedInn.extras.total}</strong> (b {viewedInn.extras.byes}, lb{' '}
                    {viewedInn.extras.legByes}, w {viewedInn.extras.wides}, nb{' '}
                    {viewedInn.extras.noBalls}, p 0)
                  </span>
                </div>

                <div className="cbz-kv-row cbz-total-row tabular">
                  <span className="cbz-kv-label">Total</span>
                  <span className="cbz-kv-value">
                    <strong>
                      {viewedInn.runs}-{viewedInn.wickets}
                    </strong>{' '}
                    ({viewedInn.overs} Overs, RR: {viewedInn.runRate.toFixed(2)})
                  </span>
                </div>

                {viewedInn.batters.length > 0 && viewedSquadPlayers.length > 0 && (() => {
                  const battedSet = new Set(viewedInn.batters.map((b) => b.name.toLowerCase()));
                  const remaining = viewedSquadPlayers.filter(
                    (pl) => !battedSet.has(pl.name.toLowerCase()),
                  );
                  if (remaining.length === 0) return null;
                  return (
                    <div className="cbz-yet-row">
                      <span className="cbz-kv-label">Yet to bat</span>
                      <span className="cbz-yet-list">
                        {remaining.map((pl, idx) => {
                          const suffix =
                            pl.tag === 'C/WK'
                              ? ' (c & wk)'
                              : pl.tag === 'C'
                                ? ' (c)'
                                : pl.tag === 'WK'
                                  ? ' (wk)'
                                  : '';
                          return (
                            <span key={pl.name}>
                              {viewedSquadSlug ? (
                                <Link href={`/teams/${viewedSquadSlug}`} className="cbz-player-link">
                                  {pl.name}
                                  {suffix}
                                </Link>
                              ) : (
                                <span className="cbz-player-link">
                                  {pl.name}
                                  {suffix}
                                </span>
                              )}
                              {idx < remaining.length - 1 ? ', ' : ''}
                            </span>
                          );
                        })}
                      </span>
                    </div>
                  );
                })()}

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
                      {viewedInn.bowlers.map((b) => (
                        <tr key={b.name}>
                          <td className="cbz-col-bowler">
                            <span className="cbz-player-link">{b.name}</span>
                          </td>
                          <td>{b.overs}</td>
                          <td>{b.maidens}</td>
                          <td>{b.runsConceded}</td>
                          <td><strong>{b.wickets}</strong></td>
                          <td>{b.noBalls}</td>
                          <td>{b.wides}</td>
                          <td>{b.economy.toFixed(2)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {viewedInn.fallOfWickets.length > 0 && (
                  <div className="fow-box">
                    <h4>Fall of Wickets</h4>
                    <p className="tabular">
                      {viewedInn.fallOfWickets
                        .map((f) => `${f.wicketNumber}-${f.score} (${f.playerOut}, ${f.overs})`)
                        .join(' • ')}
                    </p>
                  </div>
                )}
              </div>
            );
          })()}
        </section>
      )}

      {/* PREDICTIONS */}
      {activeTab === 'predict' && (
        <section id="panel-predict" role="tabpanel" aria-labelledby="tab-predict" className="panel two-col">
          <div>
            <h3>Predict Upcoming Over</h3>
            <p className="muted-sm">
              Bragging rights only (zero stakes): <strong>+10 exact</strong>,{' '}
              <strong>+3 adjacent</strong>, 0 miss. Locks as soon as the over starts.
            </p>
            {!user ? (
              <p className="empty-panel">Sign in from the top bar to submit over predictions.</p>
            ) : (
              <form className="predict-form" onSubmit={handlePredict}>
                <label className="field">
                  <span>Innings {scoreboard.currentInnings} Over (max {match.oversPerInnings})</span>
                  <input
                    type="number"
                    min={1}
                    max={match.oversPerInnings}
                    value={predOver}
                    onChange={(e) => setPredOver(Number(e.target.value))}
                  />
                </label>

                <div className="bucket-grid">
                  {PREDICTION_BUCKETS.map((bucket) => (
                    <button
                      key={bucket}
                      type="button"
                      className={`bucket-btn ${predBucket === bucket ? 'active' : ''}`}
                      onClick={() => setPredBucket(bucket)}
                    >
                      {bucket} runs
                    </button>
                  ))}
                </div>

                <button type="submit" className="btn-primary">Lock Prediction</button>
                {predFeedback && <p className="alert-info">{predFeedback}</p>}
              </form>
            )}

            {myPredictions.length > 0 && (
              <div className="my-preds">
                <h4>Your Picks</h4>
                <ul>
                  {myPredictions.map((p) => (
                    <li key={p.id} className="tabular">
                      <span>Inn {p.innings} Ov {p.over}: <strong>{p.bucket}</strong></span>
                      <span className={`outcome-badge outcome-${p.outcome}`}>
                        {p.outcome === 'pending'
                          ? 'PENDING'
                          : `${p.outcome.toUpperCase()} (+${p.points})`}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>

          <div>
            <h3>Live Leaderboard</h3>
            {leaderboard.length === 0 ? (
              <p className="empty-panel">No settled predictions yet in this cycle.</p>
            ) : (
              <table className="stats-table tabular">
                <thead>
                  <tr>
                    <th>#</th>
                    <th>Fan</th>
                    <th>Exact</th>
                    <th>Pts</th>
                  </tr>
                </thead>
                <tbody>
                  {leaderboard.map((entry) => (
                    <tr key={entry.userId}>
                      <td>{entry.rank}</td>
                      <td>{entry.name}</td>
                      <td>{entry.exact}</td>
                      <td><strong>{entry.points}</strong></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </section>
      )}

      {/* FAN CHAT */}
      {activeTab === 'chat' && (
        <section id="panel-chat" role="tabpanel" aria-labelledby="tab-chat" className="panel">
          <div className="chat-stream" role="log" aria-live="polite">
            {messages.length === 0 ? (
              <p className="empty-panel">Be the first fan to cheer on the match!</p>
            ) : (
              messages.map((m) => (
                <div key={m.id} className="chat-msg">
                  <div className="chat-msg-head">
                    <strong>
                      {m.userName}
                      {m.userRole === 'admin' && <span className="role-badge"> ADMIN</span>}
                    </strong>
                    <div className="chat-msg-actions">
                      {user && user.id !== m.userId && (
                        <>
                          <button type="button" className="btn-link" onClick={() => void handleReport(m.id)}>
                            Report
                          </button>
                          <button type="button" className="btn-link" onClick={() => void handleBlock(m.userId)}>
                            Block
                          </button>
                        </>
                      )}
                      {user?.role === 'admin' && (
                        <button
                          type="button"
                          className="btn-link btn-danger-text"
                          onClick={() => void api.adminDeleteMessage(m.id, token!)}
                        >
                          Delete
                        </button>
                      )}
                    </div>
                  </div>
                  <p>{m.text}</p>
                </div>
              ))
            )}
          </div>

          {!user ? (
            <p className="muted-sm">Sign in to post in live fan chat (5 messages / 10s, AI-moderated).</p>
          ) : (
            <form className="chat-form" onSubmit={handleChatSend}>
              <input
                type="text"
                maxLength={280}
                value={chatInput}
                onChange={(e) => setChatInput(e.target.value)}
                placeholder="Share your reaction…"
                aria-label="Chat message"
              />
              <button type="submit" className="btn-primary" disabled={sendingChat}>
                Send
              </button>
            </form>
          )}
          {chatFeedback && <p className="alert-info">{chatFeedback}</p>}
        </section>
      )}

      {/* ASK AI */}
      {activeTab === 'ask' && (
        <section id="panel-ask" role="tabpanel" aria-labelledby="tab-ask" className="panel">
          <h3>Ask the Match</h3>
          <p className="muted-sm">
            Answers are strictly grounded in live read-only match stats. Off-topic or speculative questions are refused.
          </p>

          <div className="prompt-chips">
            {[
              'What is the current score and run rate?',
              'Who are the top scorers?',
              'How many extras have been conceded?',
              'What are the bowling figures?',
              'What happened on the last ball?',
            ].map((q) => (
              <button
                key={q}
                type="button"
                className="filter-pill"
                onClick={() => void handleAsk(q)}
              >
                {q}
              </button>
            ))}
          </div>

          <form
            className="chat-form"
            onSubmit={(e) => {
              e.preventDefault();
              void handleAsk();
            }}
          >
            <input
              type="text"
              maxLength={300}
              value={askInput}
              onChange={(e) => setAskInput(e.target.value)}
              placeholder="Ask about score, batters, wickets, extras…"
              aria-label="Ask a question about this match"
            />
            <button
              type="button"
              className="btn-ghost-sm"
              onClick={handleVoiceAsk}
              title="Voice question"
            >
              {listening ? 'Listening…' : 'Mic'}
            </button>
            <button type="submit" className="btn-primary" disabled={asking}>
              {asking ? 'Checking…' : 'Ask'}
            </button>
          </form>

          {askResult && (
            <div className={`ask-answer ${askResult.refused ? 'ask-refused' : ''}`} role="status">
              <div className="ask-meta">
                <span className={askResult.refused ? 'demo-pill' : 'live-pill'}>
                  {askResult.refused ? 'REFUSED • OFF-TOPIC' : `GROUNDED • ${askResult.source.toUpperCase()}`}
                </span>
                {typeof window !== 'undefined' && 'speechSynthesis' in window && (
                  <button
                    type="button"
                    className="btn-link"
                    onClick={() => {
                      window.speechSynthesis.cancel();
                      window.speechSynthesis.speak(new SpeechSynthesisUtterance(askResult.answer));
                    }}
                  >
                    Read aloud
                  </button>
                )}
              </div>
              <p>{askResult.answer}</p>
            </div>
          )}
        </section>
      )}
      </main>
    </div>
  );
}

export function MatchCentreClient({ matchId }: { matchId: string }) {
  return (
    <RequireAuth>
      <MatchCentreContent matchId={matchId} />
    </RequireAuth>
  );
}
