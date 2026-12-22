import {
  Inject,
  Injectable,
  OnModuleInit,
  UnauthorizedException,
  ForbiddenException,
  ConflictException,
  BadRequestException,
} from '@nestjs/common';
import { createHmac, randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import * as argon2 from 'argon2';
import type { Request } from 'express';
import type { UserPublic, UserRole } from '@krikbuzz/shared';
import { config } from '../config.js';
import { StoreService, type UserRow } from '../db/store.js';

export interface AccessTokenPayload {
  sub: string;
  email: string;
  role: UserRole;
  name: string;
  iat: number;
  exp: number;
}

function base64UrlEncode(input: string | Buffer): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function base64UrlDecode(input: string): string {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  return Buffer.from(padded + '='.repeat(padLen), 'base64').toString('utf8');
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function toPublicUser(user: UserRow): UserPublic {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    mutedUntil: user.mutedUntil,
    createdAt: user.createdAt,
  };
}

@Injectable()
export class AuthService implements OnModuleInit {
  constructor(@Inject(StoreService) private readonly store: StoreService) {}

  async onModuleInit(): Promise<void> {
    // Seed local admin user if missing (never overrides existing account)
    const existing = this.store.findUserByEmail(config.adminEmail);
    if (!existing) {
      const hash = await this.hashPassword(config.adminPassword);
      this.store.createUser({
        email: config.adminEmail,
        name: 'Match Admin',
        passwordHash: hash,
        role: 'admin',
      });
    }
  }

  async hashPassword(password: string): Promise<string> {
    return argon2.hash(password, {
      type: argon2.argon2id,
      memoryCost: 19456,
      timeCost: 2,
      parallelism: 1,
    });
  }

  async verifyPassword(hash: string, password: string): Promise<boolean> {
    try {
      return await argon2.verify(hash, password);
    } catch {
      return false;
    }
  }

  signAccessToken(user: UserPublic): string {
    const now = Math.floor(Date.now() / 1000);
    const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
    const payload = base64UrlEncode(
      JSON.stringify({
        sub: user.id,
        email: user.email,
        role: user.role,
        name: user.name,
        iat: now,
        exp: now + config.accessTokenTtlSec,
      } satisfies AccessTokenPayload),
    );
    const signingInput = `${header}.${payload}`;
    const sig = createHmac('sha256', config.jwtSecret).update(signingInput).digest();
    return `${signingInput}.${base64UrlEncode(sig)}`;
  }

  verifyAccessToken(token: string): AccessTokenPayload | null {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [header, payload, signature] = parts;
    if (!header || !payload || !signature) return null;

    const expected = base64UrlEncode(
      createHmac('sha256', config.jwtSecret).update(`${header}.${payload}`).digest(),
    );
    const sigBuf = Buffer.from(signature);
    const expBuf = Buffer.from(expected);
    if (sigBuf.length !== expBuf.length || !timingSafeEqual(sigBuf, expBuf)) {
      return null;
    }

    try {
      const parsed = JSON.parse(base64UrlDecode(payload)) as AccessTokenPayload;
      if (typeof parsed.exp !== 'number' || parsed.exp <= Math.floor(Date.now() / 1000)) {
        return null;
      }
      if (!parsed.sub || (parsed.role !== 'fan' && parsed.role !== 'admin')) {
        return null;
      }
      return parsed;
    } catch {
      return null;
    }
  }

  issueRefreshToken(userId: string): { rawToken: string; expiresAt: string } {
    const rawToken = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + config.refreshTokenTtlSec * 1000).toISOString();
    this.store.storeRefreshToken(userId, sha256Hex(rawToken), expiresAt);
    return { rawToken, expiresAt };
  }

  async signup(input: { email: unknown; password: unknown; name: unknown }): Promise<{
    token: string;
    refreshToken: string;
    user: UserPublic;
  }> {
    const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : '';
    const password = typeof input.password === 'string' ? input.password : '';
    const name = typeof input.name === 'string' ? input.name.trim() : '';

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new BadRequestException('Please enter a valid email address');
    }
    if (password.length < 8 || password.length > 128) {
      throw new BadRequestException('Password must be between 8 and 128 characters');
    }
    if (name.length < 2 || name.length > 60) {
      throw new BadRequestException('Name must be between 2 and 60 characters');
    }
    if (this.store.findUserByEmail(email)) {
      throw new ConflictException('An account with this email already exists');
    }

    const passwordHash = await this.hashPassword(password);
    // Always enforce fan role on public signup
    const created = this.store.createUser({ email, name, passwordHash, role: 'fan' });
    const user = toPublicUser(created);
    const token = this.signAccessToken(user);
    const { rawToken } = this.issueRefreshToken(user.id);
    return { token, refreshToken: rawToken, user };
  }

  async login(input: { email: unknown; password: unknown }): Promise<{
    token: string;
    refreshToken: string;
    user: UserPublic;
  }> {
    const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : '';
    const password = typeof input.password === 'string' ? input.password : '';

    if (!email || !password) {
      throw new BadRequestException('Email and password are required');
    }

    const row = this.store.findUserByEmail(email);
    if (!row) {
      throw new UnauthorizedException('Invalid email or password');
    }
    const valid = await this.verifyPassword(row.passwordHash, password);
    if (!valid) {
      throw new UnauthorizedException('Invalid email or password');
    }

    const user = toPublicUser(row);
    const token = this.signAccessToken(user);
    const { rawToken } = this.issueRefreshToken(user.id);
    return { token, refreshToken: rawToken, user };
  }

  refresh(rawRefreshToken: string | null): {
    token: string;
    refreshToken: string;
    user: UserPublic;
  } {
    if (!rawRefreshToken) {
      throw new UnauthorizedException('Missing refresh token');
    }
    const consumed = this.store.consumeRefreshToken(sha256Hex(rawRefreshToken));
    if (!consumed) {
      throw new UnauthorizedException('Invalid or expired refresh token');
    }
    const row = this.store.findUserById(consumed.userId);
    if (!row) {
      throw new UnauthorizedException('Account no longer exists');
    }
    const user = toPublicUser(row);
    const token = this.signAccessToken(user);
    const { rawToken } = this.issueRefreshToken(user.id);
    return { token, refreshToken: rawToken, user };
  }

  logout(rawRefreshToken: string | null): void {
    if (!rawRefreshToken) return;
    this.store.consumeRefreshToken(sha256Hex(rawRefreshToken));
  }

  createPasswordResetToken(emailInput: unknown): { devResetToken?: string } {
    const email = typeof emailInput === 'string' ? emailInput.trim().toLowerCase() : '';
    if (!email) return {};
    const row = this.store.findUserByEmail(email);
    if (!row) return {};
    const rawToken = randomBytes(24).toString('base64url');
    const expiresAt = new Date(Date.now() + 30 * 60 * 1000).toISOString();
    this.store.storePasswordResetToken(row.id, sha256Hex(rawToken), expiresAt);
    this.store.recordAudit(row.id, 'password_reset_requested', 'user', row.id);
    // Return token only in non-production environments for testing/dev without email provider
    return config.nodeEnv === 'production' ? {} : { devResetToken: rawToken };
  }

  async resetPassword(tokenInput: unknown, passwordInput: unknown): Promise<void> {
    const rawToken = typeof tokenInput === 'string' ? tokenInput.trim() : '';
    const newPassword = typeof passwordInput === 'string' ? passwordInput : '';
    if (!rawToken) throw new BadRequestException('Reset token is required');
    if (newPassword.length < 8 || newPassword.length > 128) {
      throw new BadRequestException('Password must be between 8 and 128 characters');
    }
    const consumed = this.store.consumePasswordResetToken(sha256Hex(rawToken));
    if (!consumed) {
      throw new BadRequestException('Invalid or expired reset token');
    }
    const hash = await this.hashPassword(newPassword);
    this.store.updateUserPassword(consumed.userId, hash);
    this.store.revokeAllRefreshTokensForUser(consumed.userId);
    this.store.recordAudit(consumed.userId, 'password_reset_completed', 'user', consumed.userId);
  }

  deleteAccount(userId: string): void {
    this.store.anonymizeAndDeleteUser(userId);
    this.store.recordAudit(null, 'account_deleted', 'user', userId);
  }

  extractOptionalUser(req: Request): UserRow | null {
    const rawAuth = req.headers.authorization;
    const auth = typeof rawAuth === 'string' ? rawAuth : undefined;
    if (!auth || !auth.startsWith('Bearer ')) return null;
    const token = auth.slice(7).trim();
    const payload = this.verifyAccessToken(token);
    if (!payload) return null;
    return this.store.findUserById(payload.sub);
  }

  requireUser(req: Request): UserRow {
    const user = this.extractOptionalUser(req);
    if (!user) {
      throw new UnauthorizedException('Authentication required');
    }
    return user;
  }

  requireAdmin(req: Request): UserRow {
    const user = this.requireUser(req);
    if (user.role !== 'admin') {
      throw new ForbiddenException('Admin access required');
    }
    return user;
  }
}
