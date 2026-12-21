import { createApp } from './app.js';

const app = await createApp();
const info = await app.start();

console.log(`
╔══════════════════════════════════════════════════════════╗
║   Krikbuzz Live is running!                              ║
║   URL:       ${info.url.padEnd(44)}║
║   WebSocket: ${(info.wsUrl + '?matchId=demo').padEnd(44)}║
║   Instance:  ${app.config.instanceId.padEnd(44)}║
║   Pub/Sub:   ${app.pubsub.mode.padEnd(44)}║
║   AI Mode:   ${(app.config.geminiApiKey ? 'Gemini API + numeric guard' : 'Grounded local engine').padEnd(44)}║
║   Simulator: ${(app.config.enableSimulator ? `ON (demo, every ${app.config.simulatorIntervalMs}ms)` : 'OFF').padEnd(44)}║
╚══════════════════════════════════════════════════════════╝
`);

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n[krikbuzz] Received ${signal}, shutting down cleanly...`);
  try {
    await app.stop();
  } finally {
    process.exit(0);
  }
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
