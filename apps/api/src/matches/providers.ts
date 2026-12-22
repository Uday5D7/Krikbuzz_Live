import type {
  Delivery,
  ExtraType,
  MatchMetadata,
  TeamInfo,
  WicketType,
} from '@krikbuzz/shared';
import type { NewDeliveryInput } from '../db/store.js';

export interface SimulateOverrides {
  runs?: number;
  extra?: ExtraType;
  extraRuns?: number;
  wicket?: boolean;
  wicketType?: WicketType;
}

export interface MatchSeed {
  id: string;
  title: string;
  competition: string;
  venue: string;
  format: 'T20' | 'ODI';
  oversPerInnings: number;
  teamA: TeamInfo;
  teamB: TeamInfo;
  toss: string;
  source: 'simulator' | 'licensed_feed';
  battingOrderA: string[];
  bowlersA: string[];
  battingOrderB: string[];
  bowlersB: string[];
}

export const SIMULATED_MATCHES: readonly MatchSeed[] = [
  {
    id: 'demo',
    title: 'India vs Australia',
    competition: 'INTERNATIONAL T20',
    venue: 'Wankhede Stadium, Mumbai',
    format: 'T20',
    oversPerInnings: 10,
    teamA: { name: 'India', shortName: 'IND', color: '#f2c88b' },
    teamB: { name: 'Australia', shortName: 'AUS', color: '#a9c1ff' },
    toss: 'India won the toss and chose to bat',
    source: 'simulator',
    battingOrderA: [
      'Rohit Sharma',
      'Shubman Gill',
      'Virat Kohli',
      'Suryakumar Yadav',
      'Hardik Pandya',
      'Rishabh Pant',
      'Ravindra Jadeja',
      'Axar Patel',
      'Kuldeep Yadav',
      'Jasprit Bumrah',
      'Arshdeep Singh',
    ],
    bowlersA: ['Jasprit Bumrah', 'Arshdeep Singh', 'Hardik Pandya', 'Kuldeep Yadav', 'Axar Patel'],
    battingOrderB: [
      'Travis Head',
      'Mitchell Marsh',
      'Steve Smith',
      'Glenn Maxwell',
      'Marcus Stoinis',
      'Tim David',
      'Josh Inglis',
      'Pat Cummins',
      'Mitchell Starc',
      'Adam Zampa',
      'Josh Hazlewood',
    ],
    bowlersB: ['Mitchell Starc', 'Josh Hazlewood', 'Pat Cummins', 'Adam Zampa', 'Glenn Maxwell'],
  },
  {
    id: 'eng-sa-odi',
    title: 'England vs South Africa',
    competition: 'ONE DAY INTERNATIONAL',
    venue: 'Newlands, Cape Town',
    format: 'ODI',
    oversPerInnings: 20,
    teamA: { name: 'England', shortName: 'ENG', color: '#e8a4b1' },
    teamB: { name: 'South Africa', shortName: 'SA', color: '#d4df8c' },
    toss: 'England won the toss and chose to bat',
    source: 'simulator',
    battingOrderA: [
      'Phil Salt',
      'Ben Duckett',
      'Joe Root',
      'Harry Brook',
      'Jos Buttler',
      'Liam Livingstone',
      'Sam Curran',
      'Adil Rashid',
      'Jofra Archer',
      'Mark Wood',
      'Reece Topley',
    ],
    bowlersA: ['Jofra Archer', 'Mark Wood', 'Sam Curran', 'Adil Rashid', 'Reece Topley'],
    battingOrderB: [
      'Quinton de Kock',
      'Temba Bavuma',
      'Aiden Markram',
      'Heinrich Klaasen',
      'David Miller',
      'Marco Jansen',
      'Keshav Maharaj',
      'Kagiso Rabada',
      'Anrich Nortje',
      'Lungi Ngidi',
      'Tabraiz Shamsi',
    ],
    bowlersB: ['Kagiso Rabada', 'Anrich Nortje', 'Marco Jansen', 'Keshav Maharaj', 'Lungi Ngidi'],
  },
  {
    id: 'csk-mi-t20',
    title: 'Chennai vs Mumbai',
    competition: 'PREMIER LEAGUE',
    venue: 'M. A. Chidambaram Stadium, Chennai',
    format: 'T20',
    oversPerInnings: 10,
    teamA: { name: 'Chennai', shortName: 'CSK', color: '#f2c88b' },
    teamB: { name: 'Mumbai', shortName: 'MI', color: '#a9c1ff' },
    toss: 'Chennai won the toss and chose to bat',
    source: 'simulator',
    battingOrderA: [
      'Ruturaj Gaikwad',
      'Devon Conway',
      'Rachin Ravindra',
      'Shivam Dube',
      'MS Dhoni',
      'Ravindra Jadeja',
      'Moeen Ali',
      'Deepak Chahar',
      'Tushar Deshpande',
      'Matheesha Pathirana',
      'Maheesh Theekshana',
    ],
    bowlersA: ['Deepak Chahar', 'Matheesha Pathirana', 'Ravindra Jadeja', 'Maheesh Theekshana', 'Tushar Deshpande'],
    battingOrderB: [
      'Ishan Kishan',
      'Rohit Sharma',
      'Suryakumar Yadav',
      'Tilak Varma',
      'Hardik Pandya',
      'Tim David',
      'Mohammad Nabi',
      'Gerald Coetzee',
      'Piyush Chawla',
      'Jasprit Bumrah',
      'Trent Boult',
    ],
    bowlersB: ['Jasprit Bumrah', 'Trent Boult', 'Hardik Pandya', 'Piyush Chawla', 'Gerald Coetzee'],
  },
];

function pickLine(lines: readonly string[]): string {
  return lines[Math.floor(Math.random() * lines.length)]!;
}

export function buildTemplateCommentary(params: {
  batter: string;
  bowler: string;
  runs: number;
  extra: ExtraType;
  extraRuns: number;
  wicket: boolean;
  wicketType: WicketType;
  displayOver: string;
}): string {
  const { batter, bowler, runs, extra, extraRuns, wicket, wicketType, displayOver } = params;

  if (wicket) {
    const how =
      wicketType === 'bowled'
        ? pickLine(['cleans up the stumps!', 'crashes through the gate!'])
        : wicketType === 'caught'
          ? pickLine(['draws the mistimed loft and the catch is taken!', 'induces the edge and it is held!'])
          : wicketType === 'lbw'
            ? pickLine(['pins the batter plumb in front!', 'gets the finger up for LBW!'])
            : wicketType === 'stumped'
              ? 'beats the outside edge and the keeper whips off the bails!'
              : 'direct hit and the batter is well short of the crease!';
    return `${displayOver}: WICKET! ${bowler} to ${batter} — ${how}`;
  }
  if (extra === 'wide') {
    return `${displayOver}: Wide from ${bowler}, drifting outside the line (${extraRuns} extra).`;
  }
  if (extra === 'noball') {
    return `${displayOver}: NO BALL! ${bowler} oversteps; ${batter} takes ${runs} off the bat.`;
  }
  if (extra === 'bye') {
    return `${displayOver}: Past bat and keeper, ${extraRuns} bye${extraRuns === 1 ? '' : 's'} stolen.`;
  }
  if (extra === 'legbye') {
    return `${displayOver}: Off the pads, they cross for ${extraRuns} leg bye${extraRuns === 1 ? '' : 's'}.`;
  }
  if (runs === 6) {
    return `${displayOver}: ${pickLine([
      `SIX! ${batter} launches ${bowler} cleanly over the ropes!`,
      `MAXIMUM! Pure timing from ${batter} off ${bowler}!`,
      `HUGE SIX! ${batter} sends ${bowler} deep into the stands!`,
    ])}`;
  }
  if (runs === 4) {
    return `${displayOver}: ${pickLine([
      `FOUR! ${batter} threads the gap off ${bowler} to the fence.`,
      `CRUNCHED! ${batter} drives ${bowler} racing away for four.`,
      `BOUNDARY! Crisp strokeplay from ${batter} off ${bowler}.`,
    ])}`;
  }
  if (runs === 0) {
    return `${displayOver}: ${pickLine([
      `Dot ball. Tight length from ${bowler}, solidly met by ${batter}.`,
      `No run. ${bowler} keeps ${batter} honest with disciplined bowling.`,
      `Defended neatly by ${batter}, ${bowler} builds pressure.`,
    ])}`;
  }
  if (runs === 1) {
    return `${displayOver}: ${pickLine([
      `${batter} tucks ${bowler} into the gap for a brisk single.`,
      `Rotated nicely — ${batter} pushes ${bowler} for one.`,
      `Soft hands from ${batter}, quick single off ${bowler}.`,
    ])}`;
  }
  return `${displayOver}: Well-placed by ${batter}, hard running yields ${runs} runs off ${bowler}.`;
}

function getSeed(matchId: string): MatchSeed {
  return SIMULATED_MATCHES.find((m) => m.id === matchId) ?? SIMULATED_MATCHES[0]!;
}

export function generateNextSimulatedBall(
  match: MatchMetadata,
  cycleBalls: readonly Delivery[],
  overrides?: SimulateOverrides,
): { input: NewDeliveryInput | null; inningsEnded: boolean; matchEnded: boolean } {
  const seed = getSeed(match.id);
  const maxLegalBalls = match.oversPerInnings * 6;

  const inn1Balls = cycleBalls.filter((d) => d.innings === 1);
  const inn2Balls = cycleBalls.filter((d) => d.innings === 2);

  const inn1Runs = inn1Balls.reduce((s, d) => s + d.totalRuns, 0);
  const inn1Wkts = inn1Balls.filter((d) => d.wicket).length;
  const inn1Legal = inn1Balls.filter((d) => d.legal).length;
  const inn1Done = inn1Wkts >= 10 || inn1Legal >= maxLegalBalls;

  const innings: 1 | 2 = inn1Done ? 2 : 1;
  const activeBalls = innings === 1 ? inn1Balls : inn2Balls;

  const activeRuns = activeBalls.reduce((s, d) => s + d.totalRuns, 0);
  const activeWkts = activeBalls.filter((d) => d.wicket).length;
  const activeLegal = activeBalls.filter((d) => d.legal).length;

  if (innings === 2 && (activeRuns > inn1Runs || activeWkts >= 10 || activeLegal >= maxLegalBalls)) {
    return { input: null, inningsEnded: false, matchEnded: true };
  }

  const order = innings === 1 ? seed.battingOrderA : seed.battingOrderB;
  const bowlers = innings === 1 ? seed.bowlersB : seed.bowlersA;

  let striker = order[0]!;
  let nonStriker = order[1]!;
  let nextBatterIdx = 2;

  for (const d of activeBalls) {
    if (d.wicket) {
      const incoming = order[nextBatterIdx] ?? `Batter ${nextBatterIdx + 1}`;
      nextBatterIdx += 1;
      if (d.playerOut === d.nonStriker) {
        nonStriker = incoming;
      } else {
        striker = incoming;
      }
    }
    const runsForStrike = d.extra === 'wide' ? d.extraRuns - 1 : d.runs + (d.extra === 'bye' || d.extra === 'legbye' ? d.extraRuns : 0);
    if (runsForStrike % 2 === 1) {
      [striker, nonStriker] = [nonStriker, striker];
    }
    const legalSoFar = activeBalls
      .slice(0, activeBalls.indexOf(d) + 1)
      .filter((x) => x.legal).length;
    if (d.legal && legalSoFar % 6 === 0) {
      [striker, nonStriker] = [nonStriker, striker];
    }
  }

  const over = Math.floor(activeLegal / 6) + 1;
  const ballInOver = (activeLegal % 6) + 1;
  const bowler = bowlers[(over - 1) % bowlers.length]!;

  let runs = 0;
  let extra: ExtraType = 'none';
  let extraRuns = 0;
  let wicket = false;
  let wicketType: WicketType = 'none';

  if (overrides) {
    extra = overrides.extra ?? 'none';
    wicket = Boolean(overrides.wicket);
    if (wicket) {
      wicketType = overrides.wicketType && overrides.wicketType !== 'none' ? overrides.wicketType : 'caught';
      runs = overrides.runs ?? 0;
    } else if (extra === 'wide') {
      extraRuns = Math.max(1, overrides.extraRuns ?? 1);
      runs = 0;
    } else if (extra === 'noball') {
      extraRuns = 1;
      runs = Math.max(0, Math.min(6, overrides.runs ?? 0));
    } else if (extra === 'bye' || extra === 'legbye') {
      extraRuns = Math.max(1, overrides.extraRuns ?? overrides.runs ?? 1);
      runs = 0;
    } else {
      runs = Math.max(0, Math.min(6, overrides.runs ?? 0));
    }
  } else {
    const r = Math.random();
    if (r < 0.055) {
      wicket = true;
      const wTypes: WicketType[] = ['caught', 'bowled', 'lbw', 'caught', 'runout', 'stumped'];
      wicketType = wTypes[Math.floor(Math.random() * wTypes.length)]!;
    } else if (r < 0.10) {
      extra = 'wide';
      extraRuns = 1;
    } else if (r < 0.125) {
      extra = 'noball';
      extraRuns = 1;
      runs = Math.random() < 0.35 ? 4 : Math.random() < 0.5 ? 1 : 0;
    } else if (r < 0.15) {
      extra = Math.random() < 0.5 ? 'legbye' : 'bye';
      extraRuns = Math.random() < 0.8 ? 1 : 2;
    } else if (r < 0.39) {
      runs = 0;
    } else if (r < 0.72) {
      runs = 1;
    } else if (r < 0.81) {
      runs = 2;
    } else if (r < 0.93) {
      runs = 4;
    } else {
      runs = 6;
    }
  }

  const legal = extra !== 'wide' && extra !== 'noball';
  const totalRuns = runs + extraRuns;
  const newLegalCount = activeLegal + (legal ? 1 : 0);
  const displayOver = `${Math.floor(newLegalCount / 6)}.${newLegalCount % 6}`;
  const playerOut = wicket ? striker : null;

  const commentary = buildTemplateCommentary({
    batter: striker,
    bowler,
    runs,
    extra,
    extraRuns,
    wicket,
    wicketType,
    displayOver,
  });

  const newWkts = activeWkts + (wicket ? 1 : 0);
  const newRuns = activeRuns + totalRuns;
  const inningsEnded = newWkts >= 10 || newLegalCount >= maxLegalBalls;
  const matchEnded = innings === 2 && (newRuns > inn1Runs || inningsEnded);

  return {
    input: {
      matchId: match.id,
      cycleId: match.currentCycleId,
      innings,
      over,
      ballInOver,
      displayOver,
      batter: striker,
      nonStriker,
      bowler,
      runs,
      extra,
      extraRuns,
      totalRuns,
      legal,
      wicket,
      wicketType,
      playerOut,
      commentary,
      commentarySource: 'template',
    },
    inningsEnded,
    matchEnded,
  };
}

export interface ExternalMatchSnapshot {
  id: string;
  title: string;
  competition: string;
  venue: string;
  format: 'T20' | 'ODI' | 'TEST';
  status: string;
  score: Array<{ r: number; w: number; o: number; inning: string }>;
  teams: string[];
}
