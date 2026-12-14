import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { Orchestrator } from './orchestrator.js';
import { PgStore } from './pg-store.js';
import { seed } from './seed.js';
import { MemoryStore, type Store } from './store.js';

const config = loadConfig();
const store: Store = config.databaseUrl ? new PgStore(config.databaseUrl) : new MemoryStore();
if (!config.databaseUrl) {
  console.warn('[api] sem DATABASE_URL: armazenamento em memória (só desenvolvimento)');
}
await seed(config, store);

const orchestrator = config.orchestrator.enabled ? new Orchestrator(config, store) : null;
if (!orchestrator) console.warn('[api] orquestrador de streaming desativado (ORCHESTRATOR_ENABLED=false)');

const app = await buildApp(config, store, orchestrator);
await app.listen({ port: config.port, host: '0.0.0.0' });
console.log(`[api] Servidor_Radio API em http://localhost:${config.port} (store: ${store.kind})`);

// Depois da API a ouvir (o webhook de metadados precisa dela):
// Icecast + reconciliação das rádios ativas.
if (orchestrator) {
  try {
    await orchestrator.start();
  } catch (err) {
    console.error('[api] orquestrador falhou no arranque:', err);
  }
}

let closing = false;
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => {
    if (closing) return;
    closing = true;
    console.log(`[api] ${signal}: a parar orquestrador e API…`);
    void (async () => {
      await orchestrator?.shutdown().catch(() => undefined);
      await app.close().catch(() => undefined);
      process.exit(0);
    })();
  });
}
