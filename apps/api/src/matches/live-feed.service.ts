import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Inject, Injectable, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { config } from '../config.js';
import { StoreService } from '../db/store.js';

const CURRENT_DIR = dirname(fileURLToPath(import.meta.url));

export type LiveMatchState = 'live' | 'upcoming' | 'recent';

export interface LiveTeamInfo {
  name: string;
  shortName: string;
  img: string | null;
}

export interface LiveInningScore {
  runs: number;
  wickets: number;
  overs: number;
  inning: string;
  runRate: number;
}

export interface LiveWorldMatch {
  id: string;
  name: string;
  seriesName: string;
  matchType: 'T20' | 'ODI' | 'TEST';
  state: LiveMatchState;
  status: string;
  venue: string;
  date: string;
  dateTimeGMT: string | null;
  teams: LiveTeamInfo[];
  score: LiveInningScore[];
  seriesId: string | null;
  bbbEnabled: boolean;
  hasSquad: boolean;
  matchStarted: boolean;
  matchEnded: boolean;
  tossWinner: string | null;
  tossChoice: string | null;
  matchWinner: string | null;
}

export interface LiveFeedMeta {
  configured: boolean;
  provider: 'cricapi' | 'none';
  lastSyncedAt: string | null;
  nextAutoRefreshSec: number | null;
  hitsToday: number | null;
  hitsLimit: number | null;
  totalMatchesAvailable: number;
  error: string | null;
  stale: boolean;
}

export interface LiveFeedResponse {
  matches: LiveWorldMatch[];
  series: string[];
  counts: { all: number; live: number; upcoming: number; recent: number };
  meta: LiveFeedMeta;
}

export interface ScorecardBatter {
  name: string;
  dismissal: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  strikeRate: number;
}

export interface ScorecardBowler {
  name: string;
  overs: number;
  maidens: number;
  runs: number;
  wickets: number;
  noBalls: number;
  wides: number;
  economy: number;
}

export interface LiveScorecardInning {
  inning: string;
  batting: ScorecardBatter[];
  bowling: ScorecardBowler[];
  extras: { r: number; b: number; lb: number; w: number; nb: number; p: number };
  totals: { r: number; w: number; o: number } | null;
}

export interface LiveScorecardResponse {
  matchId: string;
  available: boolean;
  message: string | null;
  innings: LiveScorecardInning[];
  tossWinner: string | null;
  tossChoice: string | null;
  matchWinner: string | null;
  cachedAt: string | null;
  hitsToday: number | null;
  hitsLimit: number | null;
}

interface RawCricApiMatch {
  id?: string;
  name?: string;
  matchType?: string;
  status?: string;
  venue?: string;
  date?: string;
  dateTimeGMT?: string;
  teams?: string[];
  teamInfo?: Array<{ name?: string; shortname?: string; img?: string }>;
  score?: Array<{ r?: number; w?: number; o?: number; inning?: string }>;
  series_id?: string;
  bbbEnabled?: boolean;
  hasSquad?: boolean;
  matchStarted?: boolean;
  matchEnded?: boolean;
  tossWinner?: string;
  tossChoice?: string;
  matchWinner?: string;
}

interface CachedFeedPayload {
  matches: LiveWorldMatch[];
  hitsToday: number | null;
  hitsLimit: number | null;
  totalRows: number;
}

const FEED_CACHE_KEY = 'live_world_matches_v3';
const SCORECARD_CACHE_PREFIX = 'live_scorecard_v1:';
const DEFAULT_TTL_MS = Math.max(60_000, Number(process.env.LIVE_FEED_TTL_MS ?? 20 * 60 * 1000) || 20 * 60 * 1000);
const MAX_CURRENT_MATCH_PAGES = 5;
const MANUAL_COOLDOWN_MS = 60_000;
const SCORECARD_LIVE_TTL_MS = 2 * 60 * 1000;

function extractShortName(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 1) return words[0]!.slice(0, 4).toUpperCase();
  return words.map((w) => w[0]!).join('').slice(0, 4).toUpperCase();
}

function extractSeriesName(matchName: string): string {
  const parts = matchName.split(',').map((p) => p.trim()).filter(Boolean);
  if (parts.length >= 3) return parts.slice(2).join(', ');
  if (parts.length === 2) return parts[1]!;
  return 'International Cricket';
}

function normalizeOversToBalls(overs: number): number {
  const whole = Math.floor(overs);
  const frac = Math.round((overs - whole) * 10);
  return whole * 6 + Math.min(5, Math.max(0, frac));
}

function isPlaceholderMatch(name: string, teams: readonly string[]): boolean {
  if (/^\s*tb[cd]\s+vs\s+tb[cd]\b/i.test(name)) return true;
  if (teams.length > 0 && teams.every((t) => /^\s*tb[cd]\s*$/i.test(t))) return true;
  return false;
}

function normalizeMatch(raw: RawCricApiMatch): LiveWorldMatch | null {
  if (!raw.id || !raw.name) return null;
  const rawTeams = Array.isArray(raw.teams) ? raw.teams : [];
  if (isPlaceholderMatch(raw.name, rawTeams)) return null;

  const rawType = (raw.matchType ?? 't20').toUpperCase();
  const matchType: 'T20' | 'ODI' | 'TEST' =
    rawType === 'ODI' ? 'ODI' : rawType === 'TEST' ? 'TEST' : 'T20';

  const hasScores = Array.isArray(raw.score) && raw.score.length > 0;
  const started = Boolean(raw.matchStarted) || hasScores;
  const ended = Boolean(raw.matchEnded);
  const state: LiveMatchState = ended ? 'recent' : started ? 'live' : 'upcoming';

  const infoMap = new Map<string, { shortName: string; img: string | null }>();
  for (const ti of raw.teamInfo ?? []) {
    if (ti.name) {
      infoMap.set(ti.name.toLowerCase(), {
        shortName: (ti.shortname || extractShortName(ti.name)).toUpperCase(),
        img: ti.img || null,
      });
    }
  }

  const teams: LiveTeamInfo[] = rawTeams.map((name) => {
    const info = infoMap.get(name.toLowerCase());
    return {
      name,
      shortName: info?.shortName ?? extractShortName(name),
      img: info?.img ?? null,
    };
  });

  const score: LiveInningScore[] = (raw.score ?? []).map((s) => {
    const runs = Number(s.r ?? 0);
    const wickets = Number(s.w ?? 0);
    const overs = Number(s.o ?? 0);
    const balls = normalizeOversToBalls(overs);
    const runRate = balls > 0 ? Number(((runs * 6) / balls).toFixed(2)) : 0;
    return { runs, wickets, overs, inning: s.inning ?? 'Innings', runRate };
  });

  return {
    id: raw.id,
    name: raw.name,
    seriesName: extractSeriesName(raw.name),
    matchType,
    state,
    status: raw.status ?? (state === 'upcoming' ? 'Scheduled' : state === 'live' ? 'In progress' : 'Completed'),
    venue: raw.venue ?? 'Venue TBA',
    date: raw.date ?? '',
    dateTimeGMT: raw.dateTimeGMT ?? null,
    teams,
    score,
    seriesId: raw.series_id ?? null,
    bbbEnabled: Boolean(raw.bbbEnabled),
    hasSquad: Boolean(raw.hasSquad),
    matchStarted: started,
    matchEnded: ended,
    tossWinner: raw.tossWinner ?? null,
    tossChoice: raw.tossChoice ?? null,
    matchWinner: raw.matchWinner ?? null,
  };
}

@Injectable()
export class LiveFeedService implements OnModuleInit, OnModuleDestroy {
  private matches: LiveWorldMatch[] = [];
  private lastSyncedAt: string | null = null;
  private hitsToday: number | null = null;
  private hitsLimit: number | null = null;
  private totalRows = 0;
  private lastError: string | null = null;
  private inFlight: Promise<void> | null = null;
  private timer: NodeJS.Timeout | null = null;

  constructor(@Inject(StoreService) private readonly store: StoreService) {}

  onModuleInit(): void {
    const cached = this.store.getCache<CachedFeedPayload>(FEED_CACHE_KEY);
    if (cached && (cached.value.matches?.length ?? 0) > 0) {
      this.matches = (cached.value.matches ?? [])
        .filter((m) => !isPlaceholderMatch(m.name, m.teams.map((t) => t.name)))
        .map((m) => {
          const hasScores = m.score.length > 0;
          const started = m.matchStarted || hasScores;
          const state: LiveMatchState = m.matchEnded ? 'recent' : started ? 'live' : 'upcoming';
          return { ...m, matchStarted: started, state };
        });
      this.hitsToday = cached.value.hitsToday ?? null;
      this.hitsLimit = cached.value.hitsLimit ?? null;
      this.totalRows = cached.value.totalRows ?? this.matches.length;
      this.lastSyncedAt = cached.updatedAt;
    } else {
      this.loadRecentSeedIfPresent();
    }

    if (config.cricketApiKey) {
      const ageMs = this.lastSyncedAt ? Date.now() - Date.parse(this.lastSyncedAt) : Infinity;
      if (this.matches.length === 0 || ageMs >= DEFAULT_TTL_MS) {
        void this.syncFromProvider(false);
      }
      this.timer = setInterval(() => {
        void this.syncFromProvider(false);
      }, DEFAULT_TTL_MS);
    }
  }

  private loadRecentSeedIfPresent(): void {
    const candidates = [
      resolve(CURRENT_DIR, '../../src/matches/recent-matches-seed.json'),
      resolve(CURRENT_DIR, './recent-matches-seed.json'),
    ];
    for (const filePath of candidates) {
      if (!existsSync(filePath)) continue;
      try {
        const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as {
          matches?: LiveWorldMatch[];
        };
        const recent = (parsed.matches ?? [])
          .filter((m) => m && m.id && m.name && !isPlaceholderMatch(m.name, m.teams.map((t) => t.name)))
          .map((m) => ({
            ...m,
            matchStarted: true,
            matchEnded: true,
            state: 'recent' as const,
          }));
        if (recent.length > 0) {
          this.matches = this.sortMatches(recent);
          this.totalRows = this.matches.length;
        }
        return;
      } catch {
        // ignore unreadable seed file
      }
    }
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  private sortMatches(list: LiveWorldMatch[]): LiveWorldMatch[] {
    const rank: Record<LiveMatchState, number> = { live: 0, upcoming: 1, recent: 2 };
    return [...list].sort((a, b) => {
      if (rank[a.state] !== rank[b.state]) return rank[a.state] - rank[b.state];
      return (b.dateTimeGMT ?? b.date).localeCompare(a.dateTimeGMT ?? a.date);
    });
  }

  async syncFromProvider(manual: boolean): Promise<void> {
    if (!config.cricketApiKey) {
      this.lastError = 'CRICKET_API_KEY is not set in .env';
      return;
    }
    if (this.inFlight) return this.inFlight;

    const ageMs = this.lastSyncedAt ? Date.now() - Date.parse(this.lastSyncedAt) : Infinity;
    const minInterval = manual ? MANUAL_COOLDOWN_MS : DEFAULT_TTL_MS;
    if (this.matches.length > 0 && ageMs < minInterval) return;

    this.inFlight = (async () => {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 15_000);
      try {
        const merged = new Map<string, LiveWorldMatch>();
        let anySuccess = false;
        let lastReason: string | null = null;
        let totalRows = 0;

        const ingestPage = async (url: string): Promise<{ count: number; totalRows: number }> => {
          const res = await fetch(url, { signal: controller.signal });
          if (!res.ok) {
            lastReason = `Cricket API HTTP ${res.status}`;
            return { count: 0, totalRows: 0 };
          }
          const json = (await res.json()) as {
            status?: string;
            reason?: string;
            data?: RawCricApiMatch[];
            info?: { hitsToday?: number; hitsLimit?: number; totalRows?: number };
          };

          if (typeof json.info?.hitsToday === 'number') this.hitsToday = json.info.hitsToday;
          if (typeof json.info?.hitsLimit === 'number') this.hitsLimit = json.info.hitsLimit;
          const pageTotal = typeof json.info?.totalRows === 'number' ? json.info.totalRows : 0;
          if (pageTotal > totalRows) totalRows = pageTotal;

          if (json.status !== 'success' || !Array.isArray(json.data)) {
            lastReason = json.reason || 'Feed unavailable';
            return { count: 0, totalRows: pageTotal };
          }

          anySuccess = true;
          for (const raw of json.data) {
            const m = normalizeMatch(raw);
            if (!m) continue;
            const prev = merged.get(m.id);
            if (!prev) {
              merged.set(m.id, m);
            } else {
              const useNew =
                m.score.length > prev.score.length ||
                (m.state === 'live' && prev.state !== 'live');
              merged.set(
                m.id,
                useNew
                  ? {
                      ...prev,
                      ...m,
                      teams: m.teams.length >= prev.teams.length ? m.teams : prev.teams,
                    }
                  : prev,
              );
            }
          }
          return { count: json.data.length, totalRows: pageTotal };
        };

        // 1. Scan all pages of /currentMatches so NO ongoing live match is missed
        for (let page = 0; page < MAX_CURRENT_MATCH_PAGES; page += 1) {
          const offset = page * 25;
          const url = `${config.cricketApiBaseUrl}/currentMatches?apikey=${encodeURIComponent(config.cricketApiKey!)}&offset=${offset}`;
          const { count, totalRows: currentTotal } = await ingestPage(url);
          if (count === 0) break;
          if (currentTotal > 0 && offset + 25 >= currentTotal) break;
          // Stop paginating if remaining daily quota is running very low
          if (
            this.hitsToday !== null &&
            this.hitsLimit !== null &&
            this.hitsLimit - this.hitsToday <= 10
          ) {
            break;
          }
        }

        // 2. Also include /matches?offset=0 for upcoming fixtures (skip if quota nearly exhausted)
        if (
          this.hitsToday === null ||
          this.hitsLimit === null ||
          this.hitsLimit - this.hitsToday > 5
        ) {
          await ingestPage(
            `${config.cricketApiBaseUrl}/matches?apikey=${encodeURIComponent(config.cricketApiKey!)}&offset=0`,
          );
        }

        if (!anySuccess) {
          this.lastError = lastReason || 'Unable to load match schedule';
          return;
        }

        // Preserve previously seen completed results so Recent Results stays populated
        for (const existing of this.matches) {
          if (existing.state === 'recent' && !merged.has(existing.id)) {
            merged.set(existing.id, existing);
          }
        }

        this.matches = this.sortMatches(Array.from(merged.values())).slice(0, 120);
        this.totalRows = totalRows || this.matches.length;
        this.lastError = null;
        this.lastSyncedAt = this.store.setCache<CachedFeedPayload>(FEED_CACHE_KEY, {
          matches: this.matches,
          hitsToday: this.hitsToday,
          hitsLimit: this.hitsLimit,
          totalRows: this.totalRows,
        });
      } catch (err) {
        this.lastError = err instanceof Error ? err.message : 'Unable to reach cricket data provider';
      } finally {
        clearTimeout(timeout);
        this.inFlight = null;
      }
    })();

    return this.inFlight;
  }

  getFeed(): LiveFeedResponse {
    const counts = {
      all: this.matches.length,
      live: this.matches.filter((m) => m.state === 'live').length,
      upcoming: this.matches.filter((m) => m.state === 'upcoming').length,
      recent: this.matches.filter((m) => m.state === 'recent').length,
    };
    const seriesSet = new Set<string>();
    for (const m of this.matches) {
      if (m.seriesName) seriesSet.add(m.seriesName);
    }

    const ageMs = this.lastSyncedAt ? Date.now() - Date.parse(this.lastSyncedAt) : Infinity;
    const nextAutoRefreshSec =
      config.cricketApiKey && this.lastSyncedAt
        ? Math.max(0, Math.ceil((DEFAULT_TTL_MS - ageMs) / 1000))
        : null;

    return {
      matches: this.matches,
      series: Array.from(seriesSet).slice(0, 12),
      counts,
      meta: {
        configured: Boolean(config.cricketApiKey),
        provider: config.cricketApiKey ? 'cricapi' : 'none',
        lastSyncedAt: this.lastSyncedAt,
        nextAutoRefreshSec,
        hitsToday: this.hitsToday,
        hitsLimit: this.hitsLimit,
        totalMatchesAvailable: this.totalRows || this.matches.length,
        error: this.lastError,
        stale: this.matches.length > 0 && ageMs > DEFAULT_TTL_MS * 1.5,
      },
    };
  }

  getMatch(id: string): { match: LiveWorldMatch; meta: LiveFeedMeta } {
    const match = this.matches.find((m) => m.id === id);
    if (!match) {
      throw new NotFoundException(`Live match '${id}' not found in current feed`);
    }
    return { match, meta: this.getFeed().meta };
  }

  async getScorecard(id: string, force = false): Promise<LiveScorecardResponse> {
    const match = this.matches.find((m) => m.id === id);
    if (!match) throw new NotFoundException(`Live match '${id}' not found`);

    const cacheKey = `${SCORECARD_CACHE_PREFIX}${id}`;
    const cached = this.store.getCache<LiveScorecardResponse>(cacheKey);
    if (cached && !force) {
      const ageMs = Date.now() - Date.parse(cached.updatedAt);
      const maxAge = match.matchEnded || !cached.value.available ? 6 * 60 * 60 * 1000 : SCORECARD_LIVE_TTL_MS;
      if (ageMs < maxAge) return cached.value;
    }

    if (!config.cricketApiKey) {
      return {
        matchId: id,
        available: false,
        message: 'CRICKET_API_KEY is not configured.',
        innings: [],
        tossWinner: match.tossWinner,
        tossChoice: match.tossChoice,
        matchWinner: match.matchWinner,
        cachedAt: null,
        hitsToday: this.hitsToday,
        hitsLimit: this.hitsLimit,
      };
    }

    const url = `${config.cricketApiBaseUrl}/match_scorecard?apikey=${encodeURIComponent(config.cricketApiKey)}&id=${encodeURIComponent(id)}`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    try {
      const res = await fetch(url, { signal: controller.signal });
      if (!res.ok) {
        return {
          matchId: id,
          available: false,
          message: `Scorecard provider returned HTTP ${res.status}.`,
          innings: [],
          tossWinner: match.tossWinner,
          tossChoice: match.tossChoice,
          matchWinner: match.matchWinner,
          cachedAt: null,
          hitsToday: this.hitsToday,
          hitsLimit: this.hitsLimit,
        };
      }

      const json = (await res.json()) as {
        status?: string;
        reason?: string;
        info?: { hitsToday?: number; hitsLimit?: number };
        data?: {
          tossWinner?: string;
          tossChoice?: string;
          matchWinner?: string;
          scorecard?: Array<{
            inning?: string;
            batting?: Array<{
              batsman?: { name?: string };
              ['dismissal-text']?: string;
              dismissal?: string;
              r?: number;
              b?: number;
              ['4s']?: number;
              ['6s']?: number;
              sr?: number;
            }>;
            bowling?: Array<{
              bowler?: { name?: string };
              o?: number;
              m?: number;
              r?: number;
              w?: number;
              nb?: number;
              wd?: number;
              eco?: number;
            }>;
            extras?: { r?: number; b?: number; lb?: number; w?: number; nb?: number; p?: number };
            totals?: { R?: number; O?: number; W?: number; r?: number; o?: number; w?: number };
          }>;
        };
      };

      if (typeof json.info?.hitsToday === 'number') this.hitsToday = json.info.hitsToday;
      if (typeof json.info?.hitsLimit === 'number') this.hitsLimit = json.info.hitsLimit;

      const rawCard = json.data?.scorecard;
      if (json.status !== 'success' || !Array.isArray(rawCard) || rawCard.length === 0) {
        const result: LiveScorecardResponse = {
          matchId: id,
          available: false,
          message: json.reason || 'Detailed scorecard is not published for this match yet.',
          innings: [],
          tossWinner: json.data?.tossWinner ?? match.tossWinner,
          tossChoice: json.data?.tossChoice ?? match.tossChoice,
          matchWinner: json.data?.matchWinner ?? match.matchWinner,
          cachedAt: new Date().toISOString(),
          hitsToday: this.hitsToday,
          hitsLimit: this.hitsLimit,
        };
        this.store.setCache(cacheKey, result);
        return result;
      }

      const innings: LiveScorecardInning[] = rawCard.map((inn) => ({
        inning: inn.inning ?? 'Innings',
        batting: (inn.batting ?? []).map((b) => ({
          name: b.batsman?.name ?? 'Batter',
          dismissal: b['dismissal-text'] ?? b.dismissal ?? 'not out',
          runs: Number(b.r ?? 0),
          balls: Number(b.b ?? 0),
          fours: Number(b['4s'] ?? 0),
          sixes: Number(b['6s'] ?? 0),
          strikeRate: Number(b.sr ?? 0),
        })),
        bowling: (inn.bowling ?? []).map((bw) => ({
          name: bw.bowler?.name ?? 'Bowler',
          overs: Number(bw.o ?? 0),
          maidens: Number(bw.m ?? 0),
          runs: Number(bw.r ?? 0),
          wickets: Number(bw.w ?? 0),
          noBalls: Number(bw.nb ?? 0),
          wides: Number(bw.wd ?? 0),
          economy: Number(bw.eco ?? 0),
        })),
        extras: {
          r: Number(inn.extras?.r ?? 0),
          b: Number(inn.extras?.b ?? 0),
          lb: Number(inn.extras?.lb ?? 0),
          w: Number(inn.extras?.w ?? 0),
          nb: Number(inn.extras?.nb ?? 0),
          p: Number(inn.extras?.p ?? 0),
        },
        totals: inn.totals
          ? {
              r: Number(inn.totals.R ?? inn.totals.r ?? 0),
              w: Number(inn.totals.W ?? inn.totals.w ?? 0),
              o: Number(inn.totals.O ?? inn.totals.o ?? 0),
            }
          : null,
      }));

      const result: LiveScorecardResponse = {
        matchId: id,
        available: true,
        message: null,
        innings,
        tossWinner: json.data?.tossWinner ?? match.tossWinner,
        tossChoice: json.data?.tossChoice ?? match.tossChoice,
        matchWinner: json.data?.matchWinner ?? match.matchWinner,
        cachedAt: new Date().toISOString(),
        hitsToday: this.hitsToday,
        hitsLimit: this.hitsLimit,
      };
      this.store.setCache(cacheKey, result);
      return result;
    } catch (err) {
      return {
        matchId: id,
        available: false,
        message: err instanceof Error ? err.message : 'Unable to fetch scorecard right now.',
        innings: [],
        tossWinner: match.tossWinner,
        tossChoice: match.tossChoice,
        matchWinner: match.matchWinner,
        cachedAt: null,
        hitsToday: this.hitsToday,
        hitsLimit: this.hitsLimit,
      };
    } finally {
      clearTimeout(timeout);
    }
  }
}
