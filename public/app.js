/**
 * Krikbuzz Live — Browser client (zero-build ES module).
 * Features:
 * - Race-free WebSocket reconnect with ?matchId=<id>&since=<lastSeq> replay
 * - Offline scorecard caching (Service Worker + localStorage snapshot)
 * - Predictions (0-5, 6-10, 11+) & live leaderboard
 * - Moderated realtime fan chat (handles 429 rate-limit & 422 AI moderation)
 * - Grounded AI "Ask the match" with Web Speech voice input + read-aloud
 * - Opt-in wicket push notifications
 */

const STORAGE_KEYS = {
  token: 'krikbuzz_token',
  user: 'krikbuzz_user',
  alerts: 'krikbuzz_wicket_alerts',
  snapshotPrefix: 'krikbuzz_snapshot_',
};

const state = {
  token: localStorage.getItem(STORAGE_KEYS.token) || '',
  user: (() => {
    try {
      return JSON.parse(localStorage.getItem(STORAGE_KEYS.user) || 'null');
    } catch {
      return null;
    }
  })(),
  matches: [],
  activeMatchId: 'demo',
  scoreboard: null,
  ballsBySeq: new Map(),
  lastSeq: 0,
  summaries: [],
  selectedInnings: 1,
  chatMessages: [],
  leaderboard: [],
  myPredictions: [],
  alertsEnabled: localStorage.getItem(STORAGE_KEYS.alerts) === '1',
  authMode: 'login',
  ws: null,
  reconnectAttempt: 0,
  reconnectTimer: null,
  manuallyClosed: false,
  recognition: null,
};

const $ = (id) => document.getElementById(id);

function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function chipClass(chip) {
  if (!chip) return 'chip-0';
  if (chip === 'W') return 'chip-W';
  if (chip === '6') return 'chip-6';
  if (chip === '4') return 'chip-4';
  if (chip.includes('Wd') || chip.includes('Nb') || chip.includes('B') || chip.includes('Lb')) return 'chip-extra';
  if (chip === '0') return 'chip-0';
  return 'chip-run';
}

function showToast(text, kind = '') {
  const root = $('toast-root');
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = text;
  root.appendChild(el);
  setTimeout(() => {
    el.remove();
  }, 4200);
}

function showInlineAlert(el, text, kind = 'info') {
  el.hidden = false;
  el.textContent = text;
  el.className = 'inline-alert';
  if (kind === 'error') el.classList.add('alert-error');
  if (kind === 'warn') el.classList.add('alert-warn');
}

function setConnStatus(mode, label) {
  const pill = $('conn-pill');
  pill.className = `conn-pill ${mode}`;
  $('conn-label').textContent = label;
}

async function apiFetch(path, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  if (state.token) headers.Authorization = `Bearer ${state.token}`;
  const res = await fetch(path, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

function saveOfflineSnapshot() {
  if (!state.scoreboard) return;
  try {
    localStorage.setItem(
      `${STORAGE_KEYS.snapshotPrefix}${state.activeMatchId}`,
      JSON.stringify({
        savedAt: Date.now(),
        lastSeq: state.lastSeq,
        scoreboard: state.scoreboard,
        summaries: state.summaries,
        balls: [...state.ballsBySeq.values()].sort((a, b) => b.seq - a.seq).slice(0, 40),
      })
    );
  } catch {
    // Ignore storage quota errors
  }
}

function loadOfflineSnapshot(matchId) {
  try {
    const raw = localStorage.getItem(`${STORAGE_KEYS.snapshotPrefix}${matchId}`);
    if (!raw) return false;
    const snap = JSON.parse(raw);
    if (!snap?.scoreboard) return false;
    state.scoreboard = snap.scoreboard;
    state.lastSeq = snap.lastSeq || 0;
    state.summaries = snap.summaries || [];
    state.ballsBySeq.clear();
    for (const b of snap.balls || []) state.ballsBySeq.set(b.seq, b);
    renderScoreboard(state.scoreboard);
    renderBallFeed();
    renderSummaries();
    renderScorecard();
    return true;
  } catch {
    return false;
  }
}

// --- Auth UI ---
function updateAuthUI() {
  const authBtn = $('auth-btn');
  const adminControls = $('admin-controls');
  if (state.user) {
    authBtn.textContent = state.user.name.split(' ')[0];
    authBtn.title = `Signed in as ${state.user.email} (${state.user.role})`;
    adminControls.hidden = state.user.role !== 'admin';
  } else {
    authBtn.textContent = 'Sign in';
    authBtn.title = 'Sign in or create an account';
    adminControls.hidden = true;
  }
  updateAuthModalView();
}

function updateAuthModalView() {
  const loggedIn = Boolean(state.user);
  $('auth-logged-in').hidden = !loggedIn;
  $('auth-forms').hidden = loggedIn;
  if (loggedIn) {
    $('auth-dialog-title').textContent = 'Your account';
    $('profile-name').textContent = state.user.name;
    $('profile-role').textContent = state.user.role;
    $('profile-email').textContent = state.user.email;
  } else {
    const isSignup = state.authMode === 'signup';
    $('auth-dialog-title').textContent = isSignup ? 'Join Krikbuzz Live' : 'Sign in to Krikbuzz Live';
    $('name-field').hidden = !isSignup;
    $('auth-name').required = isSignup;
    $('auth-submit-btn').textContent = isSignup ? 'Create account' : 'Log in';
    document.querySelectorAll('[data-auth-mode]').forEach((btn) => {
      const active = btn.dataset.authMode === state.authMode;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    });
  }
}

function setSession(token, user) {
  state.token = token;
  state.user = user;
  localStorage.setItem(STORAGE_KEYS.token, token);
  localStorage.setItem(STORAGE_KEYS.user, JSON.stringify(user));
  updateAuthUI();
  loadUserPredictions();
}

function clearSession() {
  state.token = '';
  state.user = null;
  state.myPredictions = [];
  localStorage.removeItem(STORAGE_KEYS.token);
  localStorage.removeItem(STORAGE_KEYS.user);
  updateAuthUI();
  renderMyPredictions();
}

// --- Rendering ---
function renderMatchStrip() {
  const strip = $('match-strip');
  if (!state.matches.length) {
    strip.innerHTML = '';
    return;
  }
  strip.innerHTML = state.matches
    .map((m) => {
      const active = m.id === state.activeMatchId ? 'active' : '';
      return `<button type="button" class="match-pill ${active}" data-match-id="${escapeHtml(m.id)}">
        <span>${escapeHtml(m.teamACode)} v ${escapeHtml(m.teamBCode)}</span>
        <span class="pill-score">${escapeHtml(m.score || '0/0')}</span>
      </button>`;
    })
    .join('');
}

function renderScoreboard(sb, flash = false) {
  if (!sb) return;
  $('hero-skeleton').hidden = true;
  $('hero-content').hidden = false;

  const badge = $('status-badge');
  badge.className = 'live-badge';
  if (sb.status === 'completed') {
    badge.textContent = 'FINAL';
    badge.classList.add('completed');
  } else if (sb.status === 'innings_break') {
    badge.textContent = 'BREAK';
    badge.classList.add('break');
  } else if (sb.status === 'upcoming') {
    badge.textContent = 'SOON';
    badge.classList.add('break');
  } else {
    badge.textContent = 'LIVE';
  }

  $('format-chip').textContent = sb.format || `T${sb.oversPerInnings || 10}`;
  $('match-title').textContent = sb.title;
  $('match-venue').textContent = sb.resultText ? `${sb.venue} · ${sb.resultText}` : sb.venue;
  $('match-selector-label').textContent = `${sb.battingCode} vs ${sb.bowlingCode}`;
  $('batting-code').textContent = sb.battingCode;
  $('batting-team').textContent = sb.battingTeam;

  const digits = $('score-digits');
  digits.textContent = sb.score;
  if (flash) {
    digits.classList.remove('flash');
    void digits.offsetWidth;
    digits.classList.add('flash');
  }

  $('overs-digits').textContent = `(${sb.overs})`;
  $('run-rate').textContent = Number(sb.runRate || 0).toFixed(2);
  $('extras-total').textContent = String(sb.extras?.total || 0);

  const targetMeta = $('target-meta');
  if (sb.target !== null && sb.status !== 'completed') {
    targetMeta.hidden = false;
    targetMeta.innerHTML = `Target <strong>${sb.target}</strong> · Need <strong>${sb.runsNeeded}</strong> (${sb.ballsRemaining}b)`;
  } else if (sb.target !== null) {
    targetMeta.hidden = false;
    targetMeta.innerHTML = `Target <strong>${sb.target}</strong>`;
  } else {
    targetMeta.hidden = true;
  }

  // Last ball event card
  if (sb.lastBall) {
    const lb = sb.lastBall;
    const chipEl = $('last-event-chip');
    chipEl.className = `last-event-chip ${chipClass(lb.chip)}`;
    chipEl.textContent = lb.chip;
    $('last-event-label').textContent = `${lb.displayOver} · ${lb.bowler} to ${lb.batter}`;
    $('last-event-comm').textContent = lb.commentary || `${lb.runs} run(s) on this delivery`;
  }

  // Active batters
  const battersEl = $('current-batters');
  if (sb.currentBatters && sb.currentBatters.length) {
    battersEl.innerHTML = sb.currentBatters
      .map((b, i) => `<span>${escapeHtml(b.name)}${i === 0 ? '*' : ''} <strong>${b.runs}</strong>(${b.balls})</span>`)
      .join('');
  } else {
    battersEl.textContent = 'Waiting for openers';
  }

  // Current bowler
  const bowlerEl = $('current-bowler');
  if (sb.currentBowler) {
    const bw = sb.currentBowler;
    bowlerEl.textContent = `${bw.name} ${bw.wickets}/${bw.runs} (${bw.overs})`;
  } else {
    bowlerEl.textContent = '—';
  }

  // Partnership
  $('partnership-mini').textContent = `${sb.partnership?.runs || 0} (${sb.partnership?.balls || 0})`;

  // This over balls
  const strip = $('this-over-strip');
  const thisOver = sb.thisOver || [];
  if (thisOver.length === 0) {
    strip.innerHTML = '<span class="muted small">New over starting…</span>';
  } else {
    strip.innerHTML = thisOver
      .map((b) => `<span role="listitem" class="ball-dot ${chipClass(b.chip)}" title="${escapeHtml(b.chip)}">${escapeHtml(b.chip)}</span>`)
      .join('');
  }

  // Update prediction target over badge
  const predBadge = $('predict-over-badge');
  if (sb.openPredictionOver) {
    predBadge.textContent = `Inn ${sb.openPredictionOver.innings} · Over ${sb.openPredictionOver.over}`;
  } else {
    predBadge.textContent = 'Locked';
  }

  $('seq-indicator').textContent = `seq #${state.lastSeq}`;

  // Sync match strip score pill
  const matchRef = state.matches.find((m) => m.id === sb.matchId);
  if (matchRef) {
    matchRef.score = sb.score;
    renderMatchStrip();
  }

  $('score-announcer').textContent = `${sb.battingCode} ${sb.score} in ${sb.overs} overs`;
}

function renderSummaries() {
  const root = $('summary-container');
  if (!state.summaries.length) {
    root.innerHTML = '';
    return;
  }
  root.innerHTML = state.summaries
    .map(
      (s) => `<article class="card summary-card">
        <div class="hero-top">
          <span class="badge-soft">Innings ${s.innings} Summary · 3 Highlights</span>
          <span class="muted tiny">${escapeHtml(s.source === 'gemini-verified' ? 'Gemini AI (verified)' : 'Grounded AI')}</span>
        </div>
        <h3>${escapeHtml(s.headline)}</h3>
        <ul class="summary-list">
          ${(s.highlights || []).map((h) => `<li>${escapeHtml(h)}</li>`).join('')}
        </ul>
      </article>`
    )
    .join('');
}

function renderBallFeed() {
  const feed = $('ball-feed');
  const sorted = [...state.ballsBySeq.values()].sort((a, b) => b.seq - a.seq).slice(0, 60);
  if (!sorted.length) {
    feed.innerHTML = '<div class="empty-state">No deliveries recorded yet.</div>';
    return;
  }
  feed.innerHTML = sorted
    .map((b) => {
      const chip = b.wicket
        ? 'W'
        : b.extra === 'wide'
          ? (b.totalRuns > 1 ? `${b.totalRuns}Wd` : 'Wd')
          : b.extra === 'noball'
            ? (b.runs > 0 ? `${b.runs}Nb` : 'Nb')
            : b.extra === 'bye'
              ? `${b.runs}B`
              : b.extra === 'legbye'
                ? `${b.runs}Lb`
                : String(b.runs);
      const comm = b.commentary || 'Generating AI commentary…';
      const tag = b.commentarySource === 'gemini' ? 'Gemini AI' : b.commentary ? 'AI' : '…';
      return `<article class="feed-item" data-seq="${b.seq}">
        <div class="feed-left">
          <span class="feed-over">${escapeHtml(b.displayOver)}</span>
          <span class="feed-badge ${chipClass(chip)}">${escapeHtml(chip)}</span>
        </div>
        <div>
          <div class="feed-meta">
            <span>${escapeHtml(b.bowler)} to ${escapeHtml(b.batter)}</span>
            <span class="ai-tag">${escapeHtml(tag)}</span>
          </div>
          <div class="feed-comm">${escapeHtml(comm)}</div>
        </div>
      </article>`;
    })
    .join('');
}

function renderScorecard() {
  const body = $('scorecard-body');
  if (!state.scoreboard) {
    body.innerHTML = '<div class="empty-state">Scorecard loading…</div>';
    return;
  }
  const inn = state.scoreboard.innings[(state.selectedInnings || 1) - 1];
  document.querySelectorAll('[data-innings]').forEach((btn) => {
    btn.classList.toggle('active', Number(btn.dataset.innings) === state.selectedInnings);
  });
  if (!inn || inn.totalDeliveries === 0) {
    body.innerHTML = `<div class="empty-state">Innings ${state.selectedInnings} has not started yet.</div>`;
    return;
  }

  const battingRows = inn.batters
    .map(
      (b) => `<tr>
        <td><strong>${escapeHtml(b.name)}${!b.out ? '*' : ''}</strong><span class="dismissal">${escapeHtml(b.dismissal)}</span></td>
        <td class="num"><strong>${b.runs}</strong></td>
        <td class="num">${b.balls}</td>
        <td class="num">${b.fours}</td>
        <td class="num">${b.sixes}</td>
        <td class="num">${b.strikeRate.toFixed(1)}</td>
      </tr>`
    )
    .join('');

  const bowlingRows = inn.bowlers
    .map(
      (bw) => `<tr>
        <td><strong>${escapeHtml(bw.name)}</strong></td>
        <td class="num">${bw.overs}</td>
        <td class="num">${bw.runs}</td>
        <td class="num"><strong>${bw.wickets}</strong></td>
        <td class="num">${bw.economy.toFixed(2)}</td>
      </tr>`
    )
    .join('');

  const fowText = inn.fallOfWickets.length
    ? inn.fallOfWickets.map((f) => `${f.runs}/${f.wicket} (${escapeHtml(f.batter)}, ${f.overs})`).join(' · ')
    : 'No wickets fallen yet';

  body.innerHTML = `
    <div class="table-wrap">
      <table>
        <thead>
          <tr><th>Batter</th><th class="num">R</th><th class="num">B</th><th class="num">4s</th><th class="num">6s</th><th class="num">SR</th></tr>
        </thead>
        <tbody>${battingRows}</tbody>
      </table>
    </div>
    <p class="small muted" style="margin:8px 0 0;">
      Extras: <strong>${inn.extras.total}</strong> (w ${inn.extras.wides}, nb ${inn.extras.noballs}, b ${inn.extras.byes}, lb ${inn.extras.legbyes})
      · Total: <strong>${inn.runs}/${inn.wickets}</strong> (${inn.overs} ov, RR ${inn.runRate.toFixed(2)})
    </p>
    <div class="section-spacer table-wrap">
      <table>
        <thead>
          <tr><th>Bowler</th><th class="num">O</th><th class="num">R</th><th class="num">W</th><th class="num">Econ</th></tr>
        </thead>
        <tbody>${bowlingRows}</tbody>
      </table>
    </div>
    <div class="section-spacer">
      <div class="mini-label">Fall of wickets</div>
      <div class="fow-list">${fowText}</div>
    </div>
  `;
}

function renderLeaderboard() {
  const root = $('leaderboard-body');
  if (!state.leaderboard.length) {
    root.innerHTML = '<div class="empty-state small">No predictions scored yet — be the first!</div>';
    return;
  }
  const rows = state.leaderboard
    .map(
      (entry) => `<tr>
        <td>#${entry.rank}</td>
        <td><strong>${escapeHtml(entry.name)}</strong></td>
        <td class="num">${entry.exactHits}/${entry.nearHits}</td>
        <td class="num"><strong>${entry.points}</strong></td>
      </tr>`
    )
    .join('');
  root.innerHTML = `<div class="table-wrap">
    <table>
      <thead><tr><th>Rank</th><th>Fan</th><th class="num" title="Exact / Adjacent hits">E/N</th><th class="num">Pts</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
  </div>`;
}

function renderMyPredictions() {
  const wrap = $('my-preds-wrap');
  const list = $('my-preds-list');
  if (!state.user || !state.myPredictions.length) {
    wrap.hidden = true;
    return;
  }
  wrap.hidden = false;
  list.innerHTML = state.myPredictions
    .slice(0, 6)
    .map((p) => {
      let badge = '<span class="muted">Pending</span>';
      if (p.outcome === 'exact') badge = `<span class="pts-exact">+${p.points} Exact (${p.actualRuns}r)</span>`;
      else if (p.outcome === 'near') badge = `<span class="pts-near">+${p.points} Close (${p.actualRuns}r)</span>`;
      else if (p.outcome === 'miss') badge = `<span class="pts-miss">0 pts (${p.actualRuns}r)</span>`;
      return `<li class="pred-row">
        <span>Inn ${p.innings} · Over ${p.over} → <strong>${escapeHtml(p.bucket)}</strong></span>
        ${badge}
      </li>`;
    })
    .join('');
}

function renderChat() {
  const box = $('chat-messages');
  if (!state.chatMessages.length) {
    box.innerHTML = '<div class="empty-state small">Be the first fan to cheer!</div>';
    return;
  }
  box.innerHTML = state.chatMessages
    .map((m) => {
      const time = new Date(m.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      const roleClass = m.userRole === 'admin' ? 'admin' : '';
      return `<div class="chat-msg">
        <div class="chat-msg-head">
          <span class="chat-author ${roleClass}">${escapeHtml(m.userName)}${m.userRole === 'admin' ? ' ★' : ''}</span>
          <span class="chat-time">${time}</span>
        </div>
        <div>${escapeHtml(m.text)}</div>
      </div>`;
    })
    .join('');
  box.scrollTop = box.scrollHeight;
}

// --- Data Loaders ---
async function loadMatches() {
  const res = await apiFetch('/api/matches');
  if (res.ok && Array.isArray(res.data.matches)) {
    state.matches = res.data.matches;
    renderMatchStrip();
  }
}

async function loadLeaderboard() {
  const res = await apiFetch(`/api/matches/${encodeURIComponent(state.activeMatchId)}/leaderboard`);
  if (res.ok) {
    state.leaderboard = res.data.leaderboard || [];
    renderLeaderboard();
  }
}

async function loadChat() {
  const res = await apiFetch(`/api/matches/${encodeURIComponent(state.activeMatchId)}/chat?limit=50`);
  if (res.ok) {
    state.chatMessages = res.data.messages || [];
    renderChat();
  }
}

async function loadUserPredictions() {
  if (!state.token) {
    state.myPredictions = [];
    renderMyPredictions();
    return;
  }
  const res = await apiFetch(`/api/matches/${encodeURIComponent(state.activeMatchId)}/predictions`);
  if (res.ok) {
    state.myPredictions = res.data.predictions || [];
    renderMyPredictions();
  } else if (res.status === 401) {
    clearSession();
  }
}

// --- Wicket Push Notifications (Bonus) ---
async function triggerWicketAlert(ball) {
  const msg = `WICKET! ${ball.bowler} dismisses ${ball.batter} (${ball.wicketType || 'out'}) at ${ball.displayOver}`;
  $('wicket-announcer').textContent = msg;
  showToast(msg, 'wicket');

  if (!state.alertsEnabled) return;
  if ('Notification' in window && Notification.permission === 'granted') {
    try {
      const reg = await navigator.serviceWorker?.getRegistration();
      if (reg && reg.showNotification) {
        await reg.showNotification('WICKET! Krikbuzz Live', {
          body: msg,
          icon: '/icon.svg',
          badge: '/icon.svg',
          tag: `wicket-${ball.seq}`,
          renotify: true,
        });
      } else {
        new Notification('WICKET! Krikbuzz Live', { body: msg, icon: '/icon.svg' });
      }
    } catch {
      // Ignore notification denial/errors
    }
  }
}

function updateNotifyButton() {
  const btn = $('notify-btn');
  btn.setAttribute('aria-pressed', String(state.alertsEnabled));
  btn.title = state.alertsEnabled ? 'Wicket alerts ON (click to disable)' : 'Enable wicket push alerts';
}

// --- WebSocket with Race-Free Replay ---
function disconnectWs() {
  state.manuallyClosed = true;
  if (state.reconnectTimer) {
    clearTimeout(state.reconnectTimer);
    state.reconnectTimer = null;
  }
  if (state.ws) {
    try {
      state.ws.close();
    } catch {
      // ignore
    }
    state.ws = null;
  }
}

function connectWs(matchId, useSince = false) {
  disconnectWs();
  state.manuallyClosed = false;

  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const params = new URLSearchParams({ matchId });
  if (useSince && state.lastSeq > 0) {
    params.set('since', String(state.lastSeq));
    setConnStatus('', 'Syncing…');
  } else {
    setConnStatus('', 'Connecting');
  }

  const ws = new WebSocket(`${proto}//${location.host}/ws?${params.toString()}`);
  state.ws = ws;

  ws.addEventListener('open', () => {
    state.reconnectAttempt = 0;
    $('offline-banner').hidden = true;
    setConnStatus('live', 'Live');
  });

  ws.addEventListener('message', (event) => {
    let msg;
    try {
      msg = JSON.parse(event.data);
    } catch {
      return;
    }

    if (msg.type === 'connected') {
      state.scoreboard = msg.scoreboard;
      state.lastSeq = msg.latestSeq || 0;
      state.summaries = msg.summaries || [];
      state.ballsBySeq.clear();
      for (const b of msg.recentBalls || []) state.ballsBySeq.set(b.seq, b);
      $('viewer-count').textContent = String(msg.viewers || 1);
      renderScoreboard(state.scoreboard);
      renderSummaries();
      renderBallFeed();
      renderScorecard();
      saveOfflineSnapshot();
      return;
    }

    if (msg.type === 'sync_complete') {
      state.scoreboard = msg.scoreboard;
      state.summaries = msg.summaries || state.summaries;
      if ((msg.lastSeq || 0) > state.lastSeq) state.lastSeq = msg.lastSeq;
      $('viewer-count').textContent = String(msg.viewers || 1);
      renderScoreboard(state.scoreboard);
      renderSummaries();
      renderBallFeed();
      renderScorecard();
      if (msg.replayedCount > 0) {
        showToast(`Synced ${msg.replayedCount} missed ball${msg.replayedCount === 1 ? '' : 's'}!`, 'success');
      }
      saveOfflineSnapshot();
      return;
    }

    if (msg.type === 'ball') {
      const ball = msg.ball || msg;
      // Strict sequence deduplication
      if (state.ballsBySeq.has(ball.seq) && !msg.replayed) return;
      // Handle cycle loop cleanly: keep latest 60 balls displayed
      state.ballsBySeq.set(ball.seq, ball);
      if (ball.seq > state.lastSeq) state.lastSeq = ball.seq;
      if (msg.scoreboard) {
        state.scoreboard = msg.scoreboard;
        if (state.scoreboard.activeInnings === 2 && state.scoreboard.innings[1].totalDeliveries === 1) {
          state.selectedInnings = 2;
        }
        renderScoreboard(state.scoreboard, !msg.replayed);
        renderScorecard();
      }
      renderBallFeed();
      if (ball.wicket && !msg.replayed) {
        triggerWicketAlert(ball);
      }
      saveOfflineSnapshot();
      return;
    }

    if (msg.type === 'commentary') {
      const existing = state.ballsBySeq.get(msg.seq);
      if (existing) {
        existing.commentary = msg.commentary;
        existing.commentarySource = msg.source;
        state.ballsBySeq.set(msg.seq, existing);
        renderBallFeed();
      }
      if (state.scoreboard?.lastBall?.seq === msg.seq) {
        state.scoreboard.lastBall.commentary = msg.commentary;
        $('last-event-comm').textContent = msg.commentary;
      }
      saveOfflineSnapshot();
      return;
    }

    if (msg.type === 'chat' && msg.message) {
      if (!state.chatMessages.some((m) => m.id === msg.message.id)) {
        state.chatMessages.push(msg.message);
        if (state.chatMessages.length > 80) state.chatMessages.shift();
        renderChat();
      }
      return;
    }

    if (msg.type === 'leaderboard') {
      state.leaderboard = msg.leaderboard || [];
      renderLeaderboard();
      loadUserPredictions();
      if (msg.scoredOver?.scoredCount > 0) {
        showToast(
          `Over ${msg.scoredOver.over} scored (${msg.scoredOver.actualRuns} runs → ${msg.scoredOver.actualBucket})!`,
          'success'
        );
      }
      return;
    }

    if (msg.type === 'innings_summary' && msg.summary) {
      state.summaries = state.summaries.filter((s) => s.innings !== msg.summary.innings);
      state.summaries.push(msg.summary);
      state.summaries.sort((a, b) => a.innings - b.innings);
      renderSummaries();
      showToast(`Innings ${msg.summary.innings} complete — AI highlights ready!`);
      return;
    }

    if (msg.type === 'viewers') {
      $('viewer-count').textContent = String(msg.count || 1);
    }
  });

  ws.addEventListener('close', () => {
    if (state.manuallyClosed) return;
    setConnStatus('offline', 'Reconnecting');
    if (!navigator.onLine) $('offline-banner').hidden = false;
    const delay = Math.min(8000, 600 * 2 ** state.reconnectAttempt);
    state.reconnectAttempt += 1;
    state.reconnectTimer = setTimeout(() => connectWs(state.activeMatchId, true), delay);
  });

  ws.addEventListener('error', () => {
    // Close event handles retry
  });
}

async function switchMatch(matchId) {
  state.activeMatchId = matchId;
  state.lastSeq = 0;
  state.ballsBySeq.clear();
  state.summaries = [];
  state.scoreboard = null;
  $('hero-skeleton').hidden = false;
  $('hero-content').hidden = true;
  renderMatchStrip();
  loadOfflineSnapshot(matchId);
  connectWs(matchId, false);
  await Promise.all([loadLeaderboard(), loadChat(), loadUserPredictions()]);
}

// --- Voice "Ask the match" (Bonus) ---
function setupVoiceAsk() {
  const voiceBtn = $('voice-btn');
  const statusEl = $('voice-status');
  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;

  if (!SpeechRec) {
    voiceBtn.title = 'Voice input not supported in this browser';
    voiceBtn.addEventListener('click', () => {
      statusEl.hidden = false;
      statusEl.textContent = 'Voice input requires Chrome/Edge/Safari with SpeechRecognition support.';
    });
    return;
  }

  voiceBtn.addEventListener('click', () => {
    if (state.recognition) {
      state.recognition.stop();
      return;
    }
    const rec = new SpeechRec();
    rec.lang = 'en-IN';
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    state.recognition = rec;

    voiceBtn.classList.add('listening');
    statusEl.hidden = false;
    statusEl.textContent = 'Listening… ask your question about the match.';

    let finalTranscript = '';
    rec.onresult = (event) => {
      let interim = '';
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const text = event.results[i][0].transcript;
        if (event.results[i].isFinal) finalTranscript += text;
        else interim += text;
      }
      $('ask-input').value = (finalTranscript || interim).trim();
    };
    rec.onerror = (ev) => {
      statusEl.textContent = `Voice error: ${ev.error}. Try typing your question.`;
    };
    rec.onend = () => {
      voiceBtn.classList.remove('listening');
      state.recognition = null;
      if (finalTranscript.trim()) {
        statusEl.textContent = 'Heard! Fetching grounded answer…';
        submitAskQuestion(finalTranscript.trim());
      } else {
        statusEl.hidden = true;
      }
    };
    rec.start();
  });
}

async function submitAskQuestion(question) {
  const input = $('ask-input');
  const btn = $('ask-submit-btn');
  if (!question) return;

  btn.disabled = true;
  btn.textContent = '…';
  const res = await apiFetch(`/api/matches/${encodeURIComponent(state.activeMatchId)}/ask`, {
    method: 'POST',
    body: JSON.stringify({ question }),
  });
  btn.disabled = false;
  btn.textContent = 'Ask';
  $('voice-status').hidden = true;

  const history = $('ask-history');
  const card = document.createElement('div');
  if (!res.ok) {
    card.className = 'qa-card refused';
    card.innerHTML = `<div class="qa-q">${escapeHtml(question)}</div><div class="qa-a">${escapeHtml(res.data.error || 'Could not answer right now.')}</div>`;
  } else {
    const answerText = res.data.answer || 'No answer available.';
    card.className = `qa-card ${res.data.refused ? 'refused' : ''}`;
    const badge = res.data.refused
      ? 'Out of scope (refused)'
      : res.data.source === 'gemini-verified'
        ? 'Gemini AI · verified'
        : 'Grounded match stats';
    card.innerHTML = `
      <div class="qa-q">${escapeHtml(question)}</div>
      <div class="qa-a">${escapeHtml(answerText)}</div>
      <div class="qa-foot">
        <span>${escapeHtml(badge)}</span>
        <button type="button" class="link-btn speak-btn">Listen</button>
      </div>
    `;
    const speakBtn = card.querySelector('.speak-btn');
    if ('speechSynthesis' in window) {
      speakBtn.addEventListener('click', () => {
        window.speechSynthesis.cancel();
        const utter = new SpeechSynthesisUtterance(answerText);
        utter.lang = 'en-IN';
        window.speechSynthesis.speak(utter);
      });
    } else {
      speakBtn.hidden = true;
    }
  }
  history.prepend(card);
  input.value = '';
}

// --- Event Listeners ---
function bindEvents() {
  // Mobile tabs (with keyboard arrow support)
  const tabs = [...document.querySelectorAll('[role="tab"][id^="tab-"]')];
  const activateTab = (tab) => {
    tabs.forEach((t) => {
      const active = t === tab;
      t.classList.toggle('active', active);
      t.setAttribute('aria-selected', String(active));
      const panel = $(t.getAttribute('aria-controls'));
      if (panel) panel.classList.toggle('active', active);
    });
  };
  tabs.forEach((tab, idx) => {
    tab.addEventListener('click', () => activateTab(tab));
    tab.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowRight') {
        const next = tabs[(idx + 1) % tabs.length];
        next.focus();
        activateTab(next);
      } else if (e.key === 'ArrowLeft') {
        const prev = tabs[(idx - 1 + tabs.length) % tabs.length];
        prev.focus();
        activateTab(prev);
      }
    });
  });

  // Match switcher
  $('match-strip').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-match-id]');
    if (btn && btn.dataset.matchId !== state.activeMatchId) {
      switchMatch(btn.dataset.matchId);
    }
  });

  // Innings switch
  document.querySelectorAll('[data-innings]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.selectedInnings = Number(btn.dataset.innings);
      renderScorecard();
    });
  });

  // Auth modal
  const dialog = $('auth-dialog');
  $('auth-btn').addEventListener('click', () => {
    $('auth-error').hidden = true;
    updateAuthModalView();
    dialog.showModal();
  });
  $('auth-close-btn').addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', (e) => {
    if (e.target === dialog) dialog.close();
  });

  document.querySelectorAll('[data-auth-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.authMode = btn.dataset.authMode;
      $('auth-error').hidden = true;
      updateAuthModalView();
    });
  });

  $('auth-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errorEl = $('auth-error');
    errorEl.hidden = true;
    const isSignup = state.authMode === 'signup';
    const payload = {
      email: $('auth-email').value.trim(),
      password: $('auth-password').value,
    };
    if (isSignup) payload.name = $('auth-name').value.trim();

    const endpoint = isSignup ? '/api/auth/signup' : '/api/auth/login';
    const res = await apiFetch(endpoint, { method: 'POST', body: JSON.stringify(payload) });
    if (!res.ok) {
      showInlineAlert(errorEl, res.data.error || 'Authentication failed.', 'error');
      return;
    }
    setSession(res.data.token, res.data.user);
    dialog.close();
    showToast(`Welcome, ${res.data.user.name}!`, 'success');
  });

  $('logout-btn').addEventListener('click', () => {
    clearSession();
    dialog.close();
    showToast('Signed out.');
  });

  // Admin simulate button
  $('simulate-btn').addEventListener('click', async () => {
    const btn = $('simulate-btn');
    btn.disabled = true;
    const res = await apiFetch(`/api/matches/${encodeURIComponent(state.activeMatchId)}/simulate`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    btn.disabled = false;
    if (!res.ok) {
      showToast(res.data.error || 'Simulate failed.', 'wicket');
    } else {
      showToast(`Simulated ball #${res.data.ball.seq} (${res.data.ball.displayOver})`, 'success');
    }
  });

  // Predictions
  document.querySelectorAll('.bucket-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const fb = $('predict-feedback');
      if (!state.token) {
        showInlineAlert(fb, 'Please sign in to submit a prediction.', 'warn');
        $('auth-dialog').showModal();
        return;
      }
      const target = state.scoreboard?.openPredictionOver;
      if (!target) {
        showInlineAlert(fb, 'All overs in this match are locked right now.', 'warn');
        return;
      }
      const bucket = btn.dataset.bucket;
      const res = await apiFetch(`/api/matches/${encodeURIComponent(state.activeMatchId)}/predictions`, {
        method: 'POST',
        body: JSON.stringify({ innings: target.innings, over: target.over, bucket }),
      });
      if (!res.ok) {
        showInlineAlert(fb, res.data.error || 'Could not save prediction.', res.status === 409 ? 'warn' : 'error');
        return;
      }
      showInlineAlert(fb, `Locked in ${bucket} runs for Innings ${target.innings}, Over ${target.over}!`);
      await Promise.all([loadUserPredictions(), loadLeaderboard()]);
    });
  });

  $('refresh-lb-btn').addEventListener('click', loadLeaderboard);

  // Fan chat
  $('chat-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = $('chat-input');
    const alertEl = $('chat-alert');
    alertEl.hidden = true;
    const text = input.value.trim();
    if (!text) return;
    if (!state.token) {
      showInlineAlert(alertEl, 'Sign in to join the fan chat.', 'warn');
      $('auth-dialog').showModal();
      return;
    }
    const res = await apiFetch(`/api/matches/${encodeURIComponent(state.activeMatchId)}/chat`, {
      method: 'POST',
      body: JSON.stringify({ text }),
    });
    if (!res.ok) {
      if (res.status === 422) {
        showInlineAlert(alertEl, `Blocked by AI moderation: ${res.data.reason || 'Keep it respectful!'}`, 'error');
      } else if (res.status === 429) {
        showInlineAlert(alertEl, res.data.error || 'Slow down — max 5 messages per 10 seconds.', 'warn');
      } else {
        showInlineAlert(alertEl, res.data.error || 'Failed to send message.', 'error');
      }
      return;
    }
    input.value = '';
    if (res.data.message && !state.chatMessages.some((m) => m.id === res.data.message.id)) {
      state.chatMessages.push(res.data.message);
      renderChat();
    }
  });

  // Ask the match
  $('ask-form').addEventListener('submit', (e) => {
    e.preventDefault();
    submitAskQuestion($('ask-input').value.trim());
  });
  document.querySelectorAll('.chip-prompt').forEach((chip) => {
    chip.addEventListener('click', () => {
      $('ask-input').value = chip.dataset.q;
      submitAskQuestion(chip.dataset.q);
    });
  });

  // Push alerts toggle
  $('notify-btn').addEventListener('click', async () => {
    if (!('Notification' in window)) {
      showToast('Browser notifications are not supported on this device.');
      return;
    }
    if (state.alertsEnabled) {
      state.alertsEnabled = false;
      localStorage.setItem(STORAGE_KEYS.alerts, '0');
      updateNotifyButton();
      showToast('Wicket alerts turned off.');
      return;
    }
    const perm = await Notification.requestPermission();
    if (perm === 'granted') {
      state.alertsEnabled = true;
      localStorage.setItem(STORAGE_KEYS.alerts, '1');
      updateNotifyButton();
      showToast('Wicket alerts enabled! We will alert you when a wicket falls.', 'success');
    } else {
      showToast('Notification permission denied in browser settings.');
    }
  });

  // Online/offline listeners
  window.addEventListener('online', () => {
    $('offline-banner').hidden = true;
    connectWs(state.activeMatchId, true);
  });
  window.addEventListener('offline', () => {
    $('offline-banner').hidden = false;
    setConnStatus('offline', 'Offline');
  });
}

async function init() {
  updateAuthUI();
  updateNotifyButton();
  bindEvents();
  setupVoiceAsk();

  // Register Service Worker for offline PWA scorecard
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }

  // Restore offline snapshot immediately for instant paint
  loadOfflineSnapshot(state.activeMatchId);
  if (!navigator.onLine) $('offline-banner').hidden = false;

  // Validate stored token if present
  if (state.token) {
    const me = await apiFetch('/api/auth/me');
    if (me.ok && me.data.user) {
      state.user = me.data.user;
      localStorage.setItem(STORAGE_KEYS.user, JSON.stringify(me.data.user));
      updateAuthUI();
    } else if (me.status === 401) {
      clearSession();
    }
  }

  await loadMatches();
  connectWs(state.activeMatchId, false);
  await Promise.all([loadLeaderboard(), loadChat(), loadUserPredictions()]);
}

init();
