import { Controller, Get, NotFoundException, Param, Query } from '@nestjs/common';
import { CRICKET_TEAMS, type CricketTeam, type TeamCategory } from './teams.data.js';

@Controller('teams')
export class TeamsController {
  @Get()
  list(@Query('category') category?: string, @Query('q') query?: string) {
    const cat = (category ?? '').trim().toLowerCase() as TeamCategory | '';
    const q = (query ?? '').trim().toLowerCase();

    const filtered = CRICKET_TEAMS.filter((team) => {
      if (cat && (cat === 'international' || cat === 'women' || cat === 'franchise') && team.category !== cat) {
        return false;
      }
      if (q) {
        const matchTeam =
          team.name.toLowerCase().includes(q) ||
          team.shortName.toLowerCase().includes(q) ||
          team.captain.toLowerCase().includes(q);
        const matchPlayer = team.players.some((pl) => pl.name.toLowerCase().includes(q));
        if (!matchTeam && !matchPlayer) return false;
      }
      return true;
    });

    const teams = filtered.map((team) => ({
      slug: team.slug,
      name: team.name,
      shortName: team.shortName,
      category: team.category,
      color: team.color,
      homeGround: team.homeGround,
      captain: team.captain,
      captainNote: team.captainNote ?? null,
      updatedAt: team.updatedAt,
      playerCount: team.players.length,
      matchedPlayers: q
        ? team.players.filter((pl) => pl.name.toLowerCase().includes(q)).map((pl) => pl.name)
        : [],
    }));

    return {
      teams,
      counts: {
        all: CRICKET_TEAMS.length,
        international: CRICKET_TEAMS.filter((t) => t.category === 'international').length,
        women: CRICKET_TEAMS.filter((t) => t.category === 'women').length,
        franchise: CRICKET_TEAMS.filter((t) => t.category === 'franchise').length,
      },
    };
  }

  @Get(':slug')
  detail(@Param('slug') slug: string): { team: CricketTeam } {
    const team = CRICKET_TEAMS.find((t) => t.slug === slug.toLowerCase());
    if (!team) {
      throw new NotFoundException(`Team '${slug}' not found`);
    }
    return { team };
  }
}
