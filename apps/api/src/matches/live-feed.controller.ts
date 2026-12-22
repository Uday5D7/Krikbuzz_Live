import { Controller, Get, HttpCode, Inject, Param, Post, Query } from '@nestjs/common';
import { LiveFeedService } from './live-feed.service.js';

@Controller('live')
export class LiveFeedController {
  constructor(@Inject(LiveFeedService) private readonly liveFeed: LiveFeedService) {}

  @Get('matches')
  list() {
    return this.liveFeed.getFeed();
  }

  @Post('refresh')
  @HttpCode(200)
  async refresh() {
    await this.liveFeed.syncFromProvider(true);
    return this.liveFeed.getFeed();
  }

  @Get('matches/:id')
  detail(@Param('id') id: string) {
    return this.liveFeed.getMatch(id);
  }

  @Get('matches/:id/scorecard')
  scorecard(@Param('id') id: string, @Query('force') force?: string) {
    return this.liveFeed.getScorecard(id, force === 'true' || force === '1');
  }

  @Get('matches/:id/timeline')
  timeline(@Param('id') id: string) {
    return this.liveFeed.getMatchTimeline(id);
  }
}

