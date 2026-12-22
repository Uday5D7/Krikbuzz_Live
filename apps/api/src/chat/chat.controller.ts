import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { AuthService } from '../auth/auth.service.js';
import { ChatService } from './chat.service.js';

@Controller()
export class ChatController {
  constructor(
    @Inject(ChatService) private readonly chat: ChatService,
    @Inject(AuthService) private readonly auth: AuthService,
  ) {}

  @Get('matches/:id/chat')
  list(@Param('id') matchId: string, @Req() req: Request) {
    const viewer = this.auth.extractOptionalUser(req);
    return { messages: this.chat.listMessages(matchId, viewer?.id ?? null) };
  }

  @Post('matches/:id/chat')
  post(
    @Param('id') matchId: string,
    @Body() body: { text?: unknown },
    @Req() req: Request,
  ) {
    const user = this.auth.requireUser(req);
    return { message: this.chat.postMessage(matchId, user, body?.text) };
  }

  @Post('chat/:messageId/report')
  @HttpCode(201)
  report(
    @Param('messageId') messageId: string,
    @Body() body: { reason?: unknown },
    @Req() req: Request,
  ) {
    const user = this.auth.requireUser(req);
    return { report: this.chat.reportMessage(messageId, user.id, body?.reason) };
  }

  @Post('users/:userId/block')
  @HttpCode(200)
  block(@Param('userId') targetUserId: string, @Req() req: Request) {
    const user = this.auth.requireUser(req);
    this.chat.blockUser(user.id, targetUserId);
    return { ok: true };
  }

  @Delete('users/:userId/block')
  @HttpCode(200)
  unblock(@Param('userId') targetUserId: string, @Req() req: Request) {
    const user = this.auth.requireUser(req);
    this.chat.unblockUser(user.id, targetUserId);
    return { ok: true };
  }

  @Post('admin/users/:userId/mute')
  @HttpCode(200)
  mute(
    @Param('userId') targetUserId: string,
    @Body() body: { minutes?: number },
    @Req() req: Request,
  ) {
    const admin = this.auth.requireAdmin(req);
    return this.chat.muteUser(admin.id, targetUserId, Number(body?.minutes ?? 60));
  }

  @Delete('admin/chat/:messageId')
  @HttpCode(200)
  deleteMessage(@Param('messageId') messageId: string, @Req() req: Request) {
    const admin = this.auth.requireAdmin(req);
    this.chat.deleteMessage(admin.id, messageId);
    return { ok: true };
  }

  @Get('admin/reports')
  reports(@Req() req: Request) {
    this.auth.requireAdmin(req);
    return { reports: this.chat.listReports() };
  }
}
