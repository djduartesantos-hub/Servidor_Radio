import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { PgStore } from './pg-store.js';
import { seed } from './seed.js';
import { MemoryStore, type Store } from './store.js';

const config = loadConfig();
const store: Store = config.databaseUrl ? new PgStore(config.databaseUrl) : new MemoryStore();
if (!config.databaseUrl) {
  console.warn('[api] sem DATABASE_URL: armazenamento em memória (só desenvolvimento)');
}
await seed(config, store);
const app = await buildApp(config, store);
await app.listen({ port: config.port, host: '0.0.0.0' });
console.log(`[api] Servidor_Radio API em http://localhost:${config.port} (store: ${store.kind})`);
