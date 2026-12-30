import { buildApp } from './app.js';
import { createScheduler } from './checks/scheduler.js';
import { loadConfig } from './config.js';
import { openDatabase } from './db/index.js';
import { migrate } from './db/migrate.js';

const config = loadConfig();
const db = await openDatabase(config);
const applied = await migrate(db);

const app = await buildApp({ db, config });
if (applied.length > 0) app.log.info({ applied }, 'applied migrations');
if (config.allowPrivateTargets) app.log.warn('ALLOW_PRIVATE_TARGETS is on: monitors may reach private networks');

const scheduler = createScheduler({ db, config, log: app.log });

let closing = false;
async function shutdown(signal: string): Promise<void> {
  if (closing) return;
  closing = true;
  app.log.info({ signal }, 'shutting down');
  await scheduler.stop(); // let in-flight checks finish and record
  await app.close();
  await db.close();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));

await app.listen({ port: config.port, host: config.host });
scheduler.start();
