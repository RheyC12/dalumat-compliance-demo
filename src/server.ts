import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createApp } from './app.js';
import { openStore } from './db.js';
import { findProjectRoot } from './paths.js';

const projectRoot = findProjectRoot(import.meta.url);

export function runtimeConfig(env: NodeJS.ProcessEnv) {
  const rejected = ['RENDER', 'DALUMAT_HOSTED', 'DALUMAT_PUBLIC_ORIGIN', 'DALUMAT_REVIEWER_PASSWORD', 'DALUMAT_CLIENT_PASSWORD', 'DATABASE_URL', 'PGHOST', 'PGPORT', 'PGUSER', 'PGPASSWORD'];
  if (env.NODE_ENV === 'production' || rejected.some((key) => env[key])) {
    throw new Error('Operational and production configuration is not supported by this portfolio demo.');
  }
  if (env.HOST && env.HOST !== '127.0.0.1') throw new Error('The demo can bind only to 127.0.0.1.');
  const port = Number(env.PORT || 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be an integer from 1 to 65535.');
  const dataDir = env.DALUMAT_DATA_DIR ? path.resolve(env.DALUMAT_DATA_DIR) : path.join(projectRoot, '.data', 'portfolio');
  return { host: '127.0.0.1' as const, port, dataDir };
}

export async function start(env: NodeJS.ProcessEnv = process.env) {
  const config = runtimeConfig(env);
  const { db, dataDir } = await openStore(config.dataDir);
  const app = createApp(db, dataDir, config.port);
  const server = app.listen(config.port, config.host);
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('listening', resolve);
      server.once('error', reject);
    });
  } catch (cause) {
    await db.close();
    throw cause;
  }
  console.log(`Synthetic Dalumat demo at http://${config.host}:${config.port}`);
  const close = async () => {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    await db.close();
  };
  process.once('SIGINT', () => void close());
  process.once('SIGTERM', () => void close());
  return { server, db, close };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  start().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : 'Startup failed.');
    process.exitCode = 1;
  });
}
