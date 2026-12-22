declare module 'express' {
  export interface Request {
    headers: Record<string, string | string[] | undefined>;
    socket: { remoteAddress?: string };
    body?: unknown;
    ip?: string;
    path?: string;
  }

  export interface CookieOptions {
    httpOnly?: boolean;
    sameSite?: 'lax' | 'strict' | 'none' | boolean;
    secure?: boolean;
    path?: string;
    maxAge?: number;
  }

  export interface Response {
    cookie(name: string, value: string, options?: CookieOptions): this;
    clearCookie(name: string, options?: CookieOptions): this;
    setHeader(name: string, value: string | number | readonly string[]): this;
    removeHeader(name: string): void;
  }

  export type NextFunction = (err?: unknown) => void;
  export type RequestHandler = (req: Request, res: Response, next: NextFunction) => void;

  export function json(options?: { limit?: string | number }): RequestHandler;
}
