import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { Orchestrator } from './orchestrator.js';
import { PgStore } from './pg-store.js';
import { seed } from './seed.js';
import { StatsSampler } from './stats.js';
import { createBackup } from './backup.js';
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

// Amostragem de ouvintes para estatísticas (lê o Icecast via orquestrador).
const sampler = new StatsSampler(config, store, {
  pollIcecast: orchestrator ? () => orchestrator.pollIcecastOnce() : undefined,
});
sampler.start();
// Ciclo de faturação: trials, renovações, atrasos e suspensões.
app.billing.start();
void app.billing.tick().catch(() => undefined);
void store
  .addSystemEvent({ kind: 'api.started', level: 'info', radioId: null, message: 'API iniciada' })
  .catch(() => undefined);

// Backup automático opcional (BACKUP_INTERVAL_HOURS > 0). No Docker Compose
// há também o serviço `backup` com pg_dump da mesma versão do Postgres.
let backupTimer: ReturnType<typeof setInterval> | null = null;
if (config.backup.intervalHours > 0) {
  const runBackup = () =>
    void createBackup(config)
      .then(({ dir }) =>
        store.addSystemEvent({
          kind: 'backup.created',
          level: 'info',
          radioId: null,
          message: `Backup automático criado: ${dir}`,
        }),
      )
      .catch((err) => {
        console.error('[backup] falhou:', err);
        void store
          .addSystemEvent({
            kind: 'backup.failed',
            level: 'error',
            radioId: null,
            message: `Backup automático falhou: ${err instanceof Error ? err.message : err}`,
          })
          .catch(() => undefined);
      });
  backupTimer = setInterval(runBackup, config.backup.intervalHours * 3600_000);
  backupTimer.unref?.();
  console.log(`[backup] automático a cada ${config.backup.intervalHours}h para ${config.backup.dir}`);
}

let closing = false;
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => {
    if (closing) return;
    closing = true;
    console.log(`[api] ${signal}: a parar orquestrador e API…`);
    void (async () => {
      sampler.stop();
      app.billing.stop();
      if (backupTimer) clearInterval(backupTimer);
      await orchestrator?.shutdown().catch(() => undefined);
      await app.close().catch(() => undefined);
      process.exit(0);
    })();
  });
}
