import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { ChatMessage, ChatReport } from '@krikbuzz/shared';
import { RateLimiterService } from '../common/security.js';
import { StoreService, type UserRow } from '../db/store.js';
import { WsGatewayService } from '../ws/ws.gateway.js';
import { moderateChatMessage } from './moderation.js';

@Injectable()
export class ChatService {
  constructor(
    @Inject(StoreService) private readonly store: StoreService,
    @Inject(WsGatewayService) private readonly ws: WsGatewayService,
    @Inject(RateLimiterService) private readonly rateLimiter: RateLimiterService,
  ) {}

  listMessages(matchId: string, viewerUserId: string | null): ChatMessage[] {
    if (!this.store.getMatch(matchId)) {
      throw new NotFoundException(`Match '${matchId}' not found`);
    }
    return this.store.getChatMessages(matchId, viewerUserId, 80);
  }

  postMessage(matchId: string, user: UserRow, rawText: unknown): ChatMessage {
    if (!this.store.getMatch(matchId)) {
      throw new NotFoundException(`Match '${matchId}' not found`);
    }

    if (user.mutedUntil && user.mutedUntil > new Date().toISOString()) {
      throw new ForbiddenException(`You are muted until ${user.mutedUntil}`);
    }

    const limit = this.rateLimiter.consume(`chat:${user.id}`, 5, 10_000);
    if (!limit.allowed) {
      throw new HttpException(
        {
          message: 'Slow down! Maximum 5 messages per 10 seconds.',
          retryAfter: limit.retryAfterSec,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const text = typeof rawText === 'string' ? rawText.trim() : '';
    if (text.length < 1 || text.length > 280) {
      throw new BadRequestException('Message must be between 1 and 280 characters');
    }

    const mod = moderateChatMessage(text);
    if (!mod.allowed) {
      throw new UnprocessableEntityException(mod.reason ?? 'Message rejected by moderation');
    }

    const message = this.store.createChatMessage(matchId, user.id, text);
    this.ws.broadcast(matchId, {
      type: 'chat',
      matchId,
      message,
    });
    return message;
  }

  reportMessage(messageId: string, reporterId: string, rawReason: unknown): ChatReport {
    const reason = typeof rawReason === 'string' ? rawReason.trim().slice(0, 200) : 'Inappropriate content';
    try {
      return this.store.createChatReport(messageId, reporterId, reason || 'Inappropriate content');
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (msg.includes('UNIQUE')) {
        throw new ConflictException('You already reported this message');
      }
      if (msg.includes('FOREIGN KEY')) {
        throw new NotFoundException('Message not found');
      }
      throw error;
    }
  }

  blockUser(blockerId: string, blockedId: string): void {
    if (blockerId === blockedId) {
      throw new BadRequestException('You cannot block yourself');
    }
    this.store.blockUser(blockerId, blockedId);
  }

  unblockUser(blockerId: string, blockedId: string): void {
    this.store.unblockUser(blockerId, blockedId);
  }

  muteUser(adminId: string, userId: string, minutes: number): { mutedUntil: string } {
    const safeMins = Math.max(1, Math.min(10080, Number.isFinite(minutes) ? minutes : 60));
    const mutedUntil = new Date(Date.now() + safeMins * 60_000).toISOString();
    this.store.muteUser(userId, mutedUntil);
    this.store.recordAudit(adminId, 'mute_user', 'user', userId, { minutes: safeMins, mutedUntil });
    return { mutedUntil };
  }

  deleteMessage(adminId: string, messageId: string): void {
    const deleted = this.store.softDeleteChatMessage(messageId, adminId);
    if (!deleted) throw new NotFoundException('Message not found');
    this.store.recordAudit(adminId, 'delete_chat_message', 'chat_message', messageId);
    this.ws.broadcast(deleted.matchId, {
      type: 'chat_deleted',
      matchId: deleted.matchId,
      messageId,
    });
  }

  listReports(): ChatReport[] {
    return this.store.listChatReports();
  }
}
