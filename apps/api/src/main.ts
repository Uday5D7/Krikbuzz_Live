import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { Server } from 'node:http';
import { json } from 'express';
import { AppModule } from './app.module.js';
import { securityHeadersMiddleware } from './common/security.js';
import { config } from './config.js';
import { WsGatewayService } from './ws/ws.gateway.js';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule, {
    logger: ['error', 'warn', 'log'],
  });

  app.enableShutdownHooks();
  app.use(securityHeadersMiddleware);
  app.use(json({ limit: '256kb' }));
  app.setGlobalPrefix('api');

  const allowedSet = new Set(config.allowedOrigins);
  app.enableCors({
    origin: (origin: string | undefined, callback: (err: Error | null, allow?: boolean) => void) => {
      if (!origin || allowedSet.has(origin)) {
        callback(null, true);
        return;
      }
      callback(null, false);
    },
    credentials: true,
  });

  try {
    await app.listen(config.port, '0.0.0.0');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'EADDRINUSE') {
      console.error(
        `[Krikbuzz API] Port ${config.port} is already in use. Stop the existing process on port ${config.port} or set PORT=<other>.`,
      );
      await app.close();
      process.exit(1);
    }
    throw err;
  }

  const httpServer = app.getHttpServer() as Server;
  const wsGateway = app.get(WsGatewayService);
  wsGateway.attach(httpServer);
  console.log(
    `[Krikbuzz API] Listening on http://localhost:${config.port} (WS: ws://localhost:${config.port}/ws)`,
  );
}

void bootstrap();
