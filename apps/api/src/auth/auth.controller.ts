import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  Inject,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { config } from '../config.js';
import { getClientIp, parseCookie, RateLimiterService } from '../common/security.js';
import { AuthService, toPublicUser } from './auth.service.js';

const REFRESH_COOKIE = 'krikbuzz_rt';

function setRefreshCookie(res: Response, token: string): void {
  const isProd = config.nodeEnv === 'production';
  res.cookie(REFRESH_COOKIE, token, {
    httpOnly: true,
    sameSite: isProd ? 'none' : 'lax',
    secure: isProd,
    path: '/api/auth',
    maxAge: config.refreshTokenTtlSec * 1000,
  });
}

function clearRefreshCookie(res: Response): void {
  const isProd = config.nodeEnv === 'production';
  res.clearCookie(REFRESH_COOKIE, {
    httpOnly: true,
    sameSite: isProd ? 'none' : 'lax',
    secure: isProd,
    path: '/api/auth',
  });
}

@Controller('auth')
export class AuthController {
  constructor(
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(RateLimiterService) private readonly rateLimiter: RateLimiterService,
  ) {}

  private enforceAuthLimit(req: Request, bucket: string, max: number, windowMs: number): void {
    const res = this.rateLimiter.consume(`auth:${bucket}:${getClientIp(req)}`, max, windowMs);
    if (!res.allowed) {
      throw new HttpException(
        { message: 'Too many requests. Please wait before trying again.', retryAfter: res.retryAfterSec },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  @Post('signup')
  async signup(
    @Body() body: { email?: unknown; password?: unknown; name?: unknown },
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    this.enforceAuthLimit(req, 'signup', 20, 15 * 60 * 1000);
    const result = await this.auth.signup({
      email: body?.email,
      password: body?.password,
      name: body?.name,
    });
    setRefreshCookie(res, result.refreshToken);
    return { token: result.token, user: result.user };
  }

  @Post('login')
  @HttpCode(200)
  async login(
    @Body() body: { email?: unknown; password?: unknown },
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    this.enforceAuthLimit(req, 'login', 20, 15 * 60 * 1000);
    const result = await this.auth.login({
      email: body?.email,
      password: body?.password,
    });
    setRefreshCookie(res, result.refreshToken);
    return { token: result.token, user: result.user };
  }

  @Post('refresh')
  @HttpCode(200)
  refresh(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const cookieToken = parseCookie(req.headers.cookie, REFRESH_COOKIE);
    const result = this.auth.refresh(cookieToken);
    setRefreshCookie(res, result.refreshToken);
    return { token: result.token, user: result.user };
  }

  @Post('logout')
  @HttpCode(200)
  logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const cookieToken = parseCookie(req.headers.cookie, REFRESH_COOKIE);
    this.auth.logout(cookieToken);
    clearRefreshCookie(res);
    return { ok: true };
  }

  @Get('me')
  me(@Req() req: Request) {
    const user = this.auth.requireUser(req);
    return { user: toPublicUser(user) };
  }

  @Delete('me')
  @HttpCode(200)
  deleteMe(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const user = this.auth.requireUser(req);
    this.auth.deleteAccount(user.id);
    clearRefreshCookie(res);
    return { ok: true };
  }

  @Post('forgot-password')
  @HttpCode(200)
  forgotPassword(@Body() body: { email?: unknown }, @Req() req: Request) {
    this.enforceAuthLimit(req, 'forgot', 10, 60 * 60 * 1000);
    const result = this.auth.createPasswordResetToken(body?.email);
    return {
      ok: true,
      message: 'If that email exists, a reset link has been generated.',
      ...(result.devResetToken ? { devResetToken: result.devResetToken } : {}),
    };
  }

  @Post('reset-password')
  @HttpCode(200)
  async resetPassword(@Body() body: { token?: unknown; password?: unknown }, @Req() req: Request) {
    this.enforceAuthLimit(req, 'reset', 10, 60 * 60 * 1000);
    await this.auth.resetPassword(body?.token, body?.password);
    return { ok: true };
  }
}
