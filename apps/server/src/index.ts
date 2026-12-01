import { createApp } from './app';
import { describeConfig, loadConfig } from './config';
import { connectDatabase } from './db';
import { createLogger } from './logger';

async function main(): Promise<void> {
  const config = loadConfig();
  const log = createLogger(config.LOG_LEVEL, !config.isProduction && process.stdout.isTTY);
  log.info(describeConfig(config), 'Starting Forge Sentinel');
  const database = await connectDatabase(config.DATABASE_URL, log, config.MIGRATIONS_DIR);
  const app = await createApp(config, log, database);

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info({ signal }, 'Received shutdown signal');
    const force = setTimeout(() => {
      log.error('Graceful shutdown timed out; exiting');
      process.exit(1);
    }, 25_000);
    force.unref();
    await app.stop().catch((err) => log.error({ err }, 'Error during shutdown'));
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('unhandledRejection', (err) => log.error({ err }, 'Unhandled promise rejection'));
  process.on('uncaughtException', (err) => {
    log.fatal({ err }, 'Uncaught exception');
    void shutdown('uncaughtException');
  });

  await app.start();
  log.info({ port: config.PORT }, 'Forge Sentinel is running');
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
