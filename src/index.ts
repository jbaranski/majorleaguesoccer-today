import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

interface MLSMatch {
  readonly competition_id: string;
  readonly competition_name: string;
  readonly home_team_name: string;
  readonly away_team_name: string;
  readonly planned_kickoff_time: string;
  readonly stadium_name: string;
  readonly stadium_city: string;
  readonly stadium_country: string;
  readonly match_day: number;
  readonly season: number;
  readonly neutral_venue: boolean;
  readonly match_id?: string;
  readonly match_status?: string;
  readonly home_team_goals?: number;
  readonly away_team_goals?: number;
  readonly home_team_three_letter_code?: string;
  readonly away_team_three_letter_code?: string;
  [key: string]: unknown;
}

interface MLSMatchResponse {
  readonly schedule: readonly MLSMatch[];
}

interface GoalEvent {
  readonly minute?: string;
  readonly playerName: string;
  readonly teamName: string;
  readonly side: 'home' | 'away';
  readonly isOwnGoal: boolean;
  readonly isShootout: boolean;
}

interface GoalVideo {
  readonly url: string;
  readonly minute: string;
  readonly side: 'home' | 'away';
}

interface MatchResult {
  readonly match: MLSMatch;
  readonly goalEvents: readonly GoalEvent[];
  readonly goalVideos: readonly GoalVideo[];
}

interface KeyEventScorer {
  readonly player_first_name?: string;
  readonly player_last_name?: string;
  readonly player_alias?: string;
  readonly team_name: string;
}

interface KeyEvent {
  readonly type: string;
  readonly sub_type: string;
  readonly event: KeyEventScorer & {
    readonly minute_of_play: string;
    readonly shot_at_goal?: KeyEventScorer;
  };
}

interface KeyEventsResponse {
  readonly events: readonly KeyEvent[];
}

interface BrightcoveItem {
  readonly slug: string;
  readonly thumbnail?: {
    readonly title?: string;
  };
}

interface BrightcoveResponse {
  readonly items: readonly BrightcoveItem[];
}

interface GoalEventOutput {
  readonly minute?: string;
  readonly playerName: string;
  readonly teamName: string;
  readonly side: 'home' | 'away';
  readonly isOwnGoal: boolean;
  readonly isShootout: boolean;
  readonly videoUrl?: string;
}

interface MatchResultOutput {
  readonly match: MLSMatch;
  readonly goalEvents: readonly GoalEventOutput[];
}

interface MatchesOutput {
  readonly lastUpdated: string;
  readonly todayMatches: readonly MLSMatch[];
  readonly yesterdayResults: readonly MatchResultOutput[];
}

// TODO: Input via Actions
// To find season IDs: curl https://stats-api.mlssoccer.com/competitions/{competition_id}/seasons | jq .
// Competitions don't all share a season ID, so check more than just the regular season (MLS-COM-000001).
const SEASONS = [
  'MLS-SEA-0002KB', // 2027 sprint season
  'MLS-SEA-0001KB' // 2027 Leagues Cup
] as const;

// The stats API returns a 404 with this code when no matches fall in the requested date range.
const NO_MATCHES_ERROR_CODE = 'MLS-002-ERR';

// To find competition IDs: curl https://stats-api.mlssoccer.com/competitions | jq .
// (paginated: pass next_page_token back as ?page_token=)
// TODO: Input via Actions
const EXCLUDED_COMPETITION_IDS = new Set([
  'MLS-COM-000003', // MLS NEXT Pro - Regular Season
  'MLS-COM-000004', // MLS NEXT Pro - Playoffs
  'MLS-COM-00002R', // MLS Test
  'MLS-COM-00002X', // MLS NEXT Pro Invitational
  'MLS-COM-000036' // World Cup-Test
]);

const COMPETITION_PRIORITIES = new Map([
  ['MLS-COM-000001', 1], // Major League Soccer - Regular Season
  ['MLS-COM-000002', 2], // Major League Soccer - Cup Playoffs
  ['MLS-COM-000005', 3], // MLS All-Star Game
  ['MLS-COM-00002Y', 4], // FIFA Club World Cup
  ['MLS-COM-000006', 5], // Leagues Cup
  ['MLS-COM-00002U', 6], // U.S. Open Cup
  ['MLS-COM-000007', 7], // Campeones Cup
  ['MLS-COM-00002V', 8], // Canadian Championship
  ['MLS-COM-00002W', 9], // Copa America
  ['MLS-COM-00002Z', 10], // CONCACAF Nations League
  ['MLS-COM-00000K', 11], // CONCACAF Champions Cup
  ['MLS-COM-00002S', 12], // Club Friendly Matches
  ['MLS-COM-000034', 13], // MLS Preseason Friendlies
  ['MLS-COM-000035', 14], // FIFA World Cup
  ['MLS-COM-000030', 15], // CONCACAF Gold Cup
  ['MLS-COM-000032', 16] // International Friendlies
]);

const getCompetitionPriority = (competitionId: string): number => {
  return COMPETITION_PRIORITIES.get(competitionId) ?? Number.MAX_SAFE_INTEGER;
};

// Returns the current date, or a Date anchored to DATE_OVERRIDE if set (format: YYYY-MM-DD).
// Uses noon UTC so the resulting ET date is always correct regardless of DST.
const getNow = (): Date => {
  const override = process.env['DATE_OVERRIDE']?.trim();
  if (override) {
    return new Date(`${override}T17:00:00.000Z`); // noon ET in UTC, DST-safe
  }
  return new Date();
};

// Converts any Date to a YYYY-MM-DD string in ET, regardless of system TZ.
const toETDateStr = (date: Date): string => {
  return date.toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
};

const getUrl = (season: string, from: string, to: string, perPage: number): string => {
  const baseUrl = `https://stats-api.mlssoccer.com/matches/seasons/${season}`;
  const params = new URLSearchParams({
    'match_date[gte]': from,
    'match_date[lte]': to,
    per_page: String(perPage),
    sort: 'planned_kickoff_time:asc,home_team_name:asc'
  });

  return `${baseUrl}?${params.toString()}`;
};

const fetchSchedule = async (url: string): Promise<readonly MLSMatch[]> => {
  const response = await fetch(url, {
    headers: {
      Accept: 'application/json',
      'User-Agent': 'JEFF-Bot'
    }
  });

  if (response.status === 404) {
    const body = (await response.json().catch(() => null)) as { readonly error_code?: string } | null;
    if (body?.error_code === NO_MATCHES_ERROR_CODE) return [];
  }

  if (!response.ok) {
    throw new Error(`HTTP error! status: ${response.status}`);
  }

  return ((await response.json()) as MLSMatchResponse).schedule;
};

const getData = async (season: string, now: Date): Promise<readonly MLSMatch[]> => {
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);

  const schedule = await fetchSchedule(getUrl(season, toETDateStr(yesterday), toETDateStr(tomorrow), 1000));
  if (schedule.length > 0) return schedule;

  // The API answers an unknown season ID the same way as a day with no matches, so check the season has any at all.
  const anyMatch = await fetchSchedule(getUrl(season, '1996-01-01', '2100-01-01', 1));
  if (anyMatch.length === 0) {
    throw new Error(`Season ${season} has no matches on any date, check the IDs in SEASONS`);
  }

  console.log(`No matches for season ${season} from yesterday to tomorrow`);
  return [];
};

const fetchMatchEvents = async (
  matchId: string,
  homeTeamName: string,
  awayTeamName: string
): Promise<readonly GoalEvent[]> => {
  try {
    const url = `https://stats-api.mlssoccer.com/matches/${matchId}/key_events?per_page=1000`;
    const response = await fetch(url, { headers: { Accept: 'application/json', 'User-Agent': 'JEFF-Bot' } });
    if (!response.ok) return [];
    const data = (await response.json()) as KeyEventsResponse;
    return data.events
      .filter((e) => e.sub_type === 'goals' || e.type === 'own_goals')
      .map((e) => {
        const isOwnGoal = e.type === 'own_goals';
        const isShootout = !e.event.minute_of_play;
        // Penalty events nest the actual scorer inside shot_at_goal; regular goals are at event level
        const scorer: KeyEventScorer = e.event.shot_at_goal ?? e.event;
        const fullName = `${scorer.player_first_name ?? ''} ${scorer.player_last_name ?? ''}`.trim();
        const scoringTeamName = scorer.team_name;
        // For own goals the player's team conceded, so the scoring side is the opponent
        const scoringTeam = isOwnGoal
          ? scoringTeamName === homeTeamName
            ? awayTeamName
            : homeTeamName
          : scoringTeamName;
        return {
          ...(e.event.minute_of_play ? { minute: e.event.minute_of_play } : {}),
          playerName: fullName || scorer.player_alias || 'Unknown',
          teamName: scoringTeamName,
          side: scoringTeam === homeTeamName ? 'home' : 'away',
          isOwnGoal,
          isShootout
        } satisfies GoalEvent;
      });
  } catch {
    return [];
  }
};

const fetchGoalVideos = async (matchId: string, homeCode: string, awayCode: string): Promise<readonly GoalVideo[]> => {
  try {
    const url = `https://dapi.mlssoccer.com/v2/content/en-us/brightcovevideos?fields.sportecMatchId=${matchId}`;
    const response = await fetch(url, { headers: { Accept: 'application/json', 'User-Agent': 'JEFF-Bot' } });
    if (!response.ok) return [];
    const data = (await response.json()) as BrightcoveResponse;

    // Determine side from title "vs. [OpponentCode]" or from slug "goal-...-vs-{code}-{minute}"
    const extractOpponentCode = (title: string, slug: string): string => {
      const titleMatch = /vs\.\s+([A-Z.]+)/i.exec(title);
      if (titleMatch) return titleMatch[1]!.replace(/\./g, '').toUpperCase();
      const vsIdx = slug.indexOf('-vs-');
      if (vsIdx !== -1)
        return slug
          .slice(vsIdx + 4)
          .replace(/-\d+$/, '')
          .replace(/-/g, '')
          .toUpperCase();
      return '';
    };

    const sideFromOpponent = (opponentCode: string): 'home' | 'away' => {
      const home = homeCode.replace(/\./g, '').toUpperCase();
      const away = awayCode.replace(/\./g, '').toUpperCase();
      if (opponentCode === home) return 'away';
      if (opponentCode === away) return 'home';
      return 'home';
    };

    const minuteFromTitle = (title: string): string => (/,\s*(\d+(?:\+\d+)?)'/.exec(title) ?? [])[1] ?? '';
    // Slug format: "goal-player-vs-team-45-1" (injury time) or "goal-player-vs-team-82"
    // After -vs-, strip team code (letters) then take the remaining digits, converting
    // hyphen-separated extra time back to "45+1" form.
    const minuteFromSlug = (slug: string): string => {
      const vsIdx = slug.indexOf('-vs-');
      if (vsIdx === -1) return '';
      const afterVs = slug.slice(vsIdx + 4);
      const m = /(\d+(?:-\d+)?)$/.exec(afterVs);
      return m ? m[1]!.replace(/-(\d+)$/, '+$1') : '';
    };

    return data.items
      .filter((item) => /^(pk |own )?goal:/i.test(item.thumbnail?.title ?? '') || /^(pk-|own-)?goal-/.test(item.slug))
      .map((item) => {
        const title = item.thumbnail?.title ?? '';
        const opponentCode = extractOpponentCode(title, item.slug);
        const minute = minuteFromTitle(title) || minuteFromSlug(item.slug);
        return {
          url: `https://www.mlssoccer.com/video/${item.slug}`,
          minute,
          side: sideFromOpponent(opponentCode)
        } satisfies GoalVideo;
      });
  } catch {
    return [];
  }
};

const sortMatches = (matches: readonly MLSMatch[]): readonly MLSMatch[] => {
  return [...matches].sort((a, b) => {
    const priorityA = getCompetitionPriority(a.competition_id);
    const priorityB = getCompetitionPriority(b.competition_id);

    const priorityComparison = priorityA - priorityB;
    if (priorityComparison !== 0) {
      return priorityComparison;
    }

    const timeComparison = a.planned_kickoff_time.localeCompare(b.planned_kickoff_time);
    if (timeComparison !== 0) {
      return timeComparison;
    }

    return a.home_team_name.localeCompare(b.home_team_name);
  });
};

const generateJSON = (todayMatches: readonly MLSMatch[], yesterdayResults: readonly MatchResult[]): string => {
  const parseMinute = (m: string): number => {
    const plus = m.indexOf('+');
    if (plus === -1) return parseInt(m, 10);
    return parseInt(m.slice(0, plus), 10) + parseInt(m.slice(plus + 1), 10);
  };

  const minuteDiff = (a: string, b: string): number => Math.abs(parseMinute(a) - parseMinute(b));

  const output: MatchesOutput = {
    lastUpdated: new Date().toLocaleDateString('en-US', { timeZone: 'America/New_York' }),
    todayMatches,
    yesterdayResults: yesterdayResults.map((r) => {
      const result: MatchResultOutput = {
        match: r.match,
        goalEvents: r.goalEvents.map((e) => {
          const video = e.minute
            ? (r.goalVideos
                .filter((v) => v.side === e.side && minuteDiff(v.minute, e.minute!) <= 5)
                .reduce((best: GoalVideo | null, v) => {
                  if (!best) return v;
                  return minuteDiff(v.minute, e.minute!) < minuteDiff(best.minute, e.minute!) ? v : best;
                }, null) ?? undefined)
            : undefined;
          const event: GoalEventOutput = {
            ...(e.minute !== undefined ? { minute: e.minute } : {}),
            playerName: e.playerName,
            teamName: e.teamName,
            side: e.side,
            isOwnGoal: e.isOwnGoal,
            isShootout: e.isShootout,
            ...(video && { videoUrl: video.url })
          };
          return event;
        })
      };
      return result;
    })
  };

  return JSON.stringify(output);
};

const main = async (): Promise<void> => {
  try {
    const now = getNow();
    const schedule = (await Promise.all(SEASONS.map((season) => getData(season, now)))).flat();

    const todayStr = toETDateStr(now);
    const yesterdayStr = toETDateStr(new Date(now.getTime() - 24 * 60 * 60 * 1000));

    // Use ET date of planned_kickoff_time. start_date is the competition matchday date
    // (shared by all games in a matchweek) and is wrong for date filtering.
    const matchDateStr = (match: MLSMatch): string => toETDateStr(new Date(match.planned_kickoff_time));

    const todayMatches = schedule.filter(
      (match) => matchDateStr(match) === todayStr && !EXCLUDED_COMPETITION_IDS.has(match.competition_id)
    );

    const yesterdayMatches = schedule.filter(
      (match) => matchDateStr(match) === yesterdayStr && !EXCLUDED_COMPETITION_IDS.has(match.competition_id)
    );

    const sortedTodayMatches = sortMatches(todayMatches);
    const sortedYesterdayMatches = sortMatches(yesterdayMatches);

    const yesterdayResults: readonly MatchResult[] = await Promise.all(
      sortedYesterdayMatches.map(async (match) => {
        if (!match.match_id) {
          return { match, goalEvents: [], goalVideos: [] };
        }
        const [goalEvents, goalVideos] = await Promise.all([
          fetchMatchEvents(match.match_id, match.home_team_name, match.away_team_name),
          fetchGoalVideos(
            match.match_id,
            match.home_team_three_letter_code ?? '',
            match.away_team_three_letter_code ?? ''
          )
        ]);
        return { match, goalEvents, goalVideos };
      })
    );

    for (const { match, goalEvents } of yesterdayResults) {
      if (match.match_status !== 'finalWhistle') continue;
      const expectedHome = match.home_team_goals ?? 0;
      const expectedAway = match.away_team_goals ?? 0;
      const eventsHome = goalEvents.filter((e) => e.side === 'home').length;
      const eventsAway = goalEvents.filter((e) => e.side === 'away').length;
      if (eventsHome !== expectedHome || eventsAway !== expectedAway) {
        console.warn(
          `[WARN] Key events count mismatch for ${match.match_id} ` +
            `(${match.home_team_name} vs ${match.away_team_name}): ` +
            `score home=${expectedHome} away=${expectedAway}, ` +
            `events home=${eventsHome} away=${eventsAway}`
        );
      }
    }

    const json = generateJSON(sortedTodayMatches, yesterdayResults);

    await writeFile(join(process.cwd(), 'client', 'public', 'matches.json'), json, 'utf-8');

    console.log('Generated client/public/matches.json successfully');
  } catch (error) {
    console.error('Error generating data:', error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
};

void main();
