import { mkdtemp, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_RADIO_SETTINGS, type Radio } from '@servidor-radio/shared';
import { buildApp } from '../src/app.js';
import { hashPassword } from '../src/auth.js';
import { createBackup, listBackups, restoreBackupData } from '../src/backup.js';
import { loadConfig, productionSecretProblems, type Config } from '../src/config.js';
import { Orchestrator, type ProcessExecutor } from '../src/orchestrator.js';
import { seed } from '../src/seed.js';
import { computeStats, listenersCsv, periodRange, playHistoryCsv, StatsSampler } from '../src/stats.js';
import { MemoryStore } from '../src/store.js';

const tmp = await mkdtemp(join(tmpdir(), 'sr-fase5-'));
const baseEnv = {
  JWT_SECRET: 'test-secret-fase5',
  SEED_DEMO: 'false',
  STREAM_DATA_DIR: join(tmp, 'data'),
  BACKUP_DIR: join(tmp, 'backups'),
  ORCHESTRATOR_ENABLED: 'false',
} as NodeJS.ProcessEnv;

async function makeRadio(store: MemoryStore, ownerId: string, slug: string): Promise<Radio> {
  return store.createRadio({
    ownerId,
    slug,
    name: `Rádio ${slug}`,
    description: '',
    logoUrl: null,
    accentColor: '#1db954',
    status: 'active',
    maxListeners: 100,
    bitrateKbps: 128,
    diskQuotaMb: 1024,
    mount: `/${slug}`,
    timezone: 'Europe/Lisbon',
    allowDjOutsideSchedule: false,
    harborPort: null,
    streamEnabled: true,
    isLive: false,
    liveDjName: null,
    currentTitle: null,
    currentArtist: null,
    currentCoverUrl: null,
    listeners: 7,
    settings: { ...DEFAULT_RADIO_SETTINGS },
  });
}

async function login(app: Awaited<ReturnType<typeof buildApp>>, email: string, password: string) {
  const res = await app.inject({ method: 'POST', url: '/auth/login', payload: { email, password } });
  return { res, token: JSON.parse(res.body).token as string };
}

describe('estatísticas: agregações e CSV (puros)', () => {
  it('calcula pico, média, horas ouvidas, tops e pedidos', async () => {
    const store = new MemoryStore();
    const radio = await makeRadio(store, 'dono', 'stats-radio');
    const now = new Date();
    const { from, to } = periodRange('24h', now);
    // 60 amostras de minuto com 10 ouvintes + uma com 50 (pico).
    const samples = [];
    for (let i = 0; i < 60; i++) {
      samples.push(
        await store.addListenerSample({
          radioId: radio.id,
          listeners: i === 30 ? 50 : 10,
          sampledAt: new Date(now.getTime() - (60 - i) * 60_000).toISOString(),
        }),
      );
    }
    const history = [
      await store.addPlayHistory({ radioId: radio.id, title: 'Tema; Um', artist: 'Banda "X"', coverUrl: null, wasLive: false, djName: null, playedAt: now.toISOString() }),
      await store.addPlayHistory({ radioId: radio.id, title: 'Tema; Um', artist: 'Banda "X"', coverUrl: null, wasLive: true, djName: 'DJ Ana', playedAt: now.toISOString() }),
      await store.addPlayHistory({ radioId: radio.id, title: 'Outro', artist: 'Solo', coverUrl: null, wasLive: false, djName: null, playedAt: now.toISOString() }),
    ];
    const requests = [
      await store.createRequest({ radioId: radio.id, trackId: null, trackTitle: 'Tema; Um', trackArtist: 'Banda "X"', requestedBy: 'Maria', requestedByUserId: null, requesterKey: 'k1', dedication: null, status: 'played' }),
      await store.createRequest({ radioId: radio.id, trackId: null, trackTitle: 'Tema; Um', trackArtist: 'Banda "X"', requestedBy: 'João', requestedByUserId: null, requesterKey: 'k2', dedication: null, status: 'rejected' }),
    ];
    const stats = computeStats({
      period: '24h',
      from,
      to,
      radios: [radio],
      samples,
      history,
      requests,
      djSessions: [
        { id: 's1', radioId: radio.id, djId: null, username: 'ana', displayName: 'DJ Ana', startedAt: now.toISOString(), endedAt: now.toISOString(), durationSeconds: 7200 },
      ],
      tracks: [],
      sampleIntervalSeconds: 60,
    });
    expect(stats.peakListeners).toBe(50);
    expect(stats.listeningHours).toBeCloseTo(10.7, 0); // (59×10+50)×60s ≈ 10,7h
    expect(stats.plays).toBe(3);
    expect(stats.topTracks[0]).toMatchObject({ title: 'Tema; Um', plays: 2 });
    expect(stats.topArtists[0]).toMatchObject({ artist: 'Banda "X"', plays: 2 });
    expect(stats.mostRequested[0].requests).toBe(2);
    expect(stats.requests).toMatchObject({ total: 2, played: 1, rejected: 1 });
    expect(stats.djHours[0].seconds).toBe(7200);
    expect(stats.series.length).toBeGreaterThanOrEqual(24);

    const csv = playHistoryCsv(history, new Map([[radio.id, radio]]), []);
    expect(csv).toContain('data_hora;radio;artista;titulo');
    expect(csv).toContain('"Banda ""X"""'); // aspas escapadas
    expect(csv).toContain('"Tema; Um"'); // separador dentro do título
    expect(listenersCsv(samples.slice(0, 1), new Map([[radio.id, radio]]))).toContain('stats-radio;10');
  });

  it('amostrador lê o Icecast (fake), grava amostras e limpa retenção', async () => {
    const config = loadConfig({ ...baseEnv, STATS_SAMPLE_RETENTION_DAYS: '1' });
    const store = new MemoryStore();
    const radio = await makeRadio(store, 'dono', 'amostra');
    await store.addListenerSample({
      radioId: radio.id,
      listeners: 3,
      sampledAt: new Date(Date.now() - 3 * 24 * 3600_000).toISOString(),
    });
    const sampler = new StatsSampler(config, store, {
      pollIcecast: async () => {
        await store.updateRadio(radio.id, { listeners: 42 });
      },
    });
    const count = await sampler.sampleOnce();
    expect(count).toBe(1);
    const samples = await store.listListenerSamples(
      [radio.id],
      new Date(Date.now() - 3600_000).toISOString(),
      new Date().toISOString(),
    );
    expect(samples).toHaveLength(1);
    expect(samples[0].listeners).toBe(42);
    const all = await store.listListenerSamples(
      [radio.id],
      new Date(0).toISOString(),
      new Date().toISOString(),
    );
    expect(all).toHaveLength(1); // a antiga foi limpa pela retenção
  });
});

describe('estatísticas e estado: endpoints e permissões', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let store: MemoryStore;
  let radio: Radio;
  let adminToken: string;
  let donoToken: string;
  let estranhoToken: string;

  beforeAll(async () => {
    const config = loadConfig(baseEnv);
    store = new MemoryStore();
    await seed(config, store);
    const dono = await store.createUser({
      email: 'dono@exemplo.pt', name: 'Dono', passwordHash: hashPassword('password123'),
      role: 'cliente', maxRadios: 5, maxListenersPerRadio: 100, maxBitrateKbps: 128, maxDiskMb: 1024,
    });
    await store.createUser({
      email: 'estranho@exemplo.pt', name: 'Estranho', passwordHash: hashPassword('password123'),
      role: 'cliente', maxRadios: 5, maxListenersPerRadio: 100, maxBitrateKbps: 128, maxDiskMb: 1024,
    });
    radio = await makeRadio(store, dono.id, 'minha-radio');
    await store.addListenerSample({ radioId: radio.id, listeners: 25 });
    await store.addPlayHistory({
      radioId: radio.id, title: 'Tema', artist: 'Banda', coverUrl: null, wasLive: false, djName: null,
    });
    await store.addSystemEvent({ kind: 'api.started', level: 'info', radioId: null, message: 'API iniciada' });
    app = await buildApp(config, store);
    adminToken = (await login(app, config.adminEmail, config.adminPassword)).token;
    donoToken = (await login(app, 'dono@exemplo.pt', 'password123')).token;
    estranhoToken = (await login(app, 'estranho@exemplo.pt', 'password123')).token;
  });

  const auth = (token: string) => ({ authorization: `Bearer ${token}` });

  it('dono vê as suas estatísticas; estranho não; admin vê o global', async () => {
    const own = await app.inject({ method: 'GET', url: `/radios/${radio.id}/stats?period=7d`, headers: auth(donoToken) });
    expect(own.statusCode).toBe(200);
    expect(JSON.parse(own.body).stats.peakListeners).toBe(25);

    const other = await app.inject({ method: 'GET', url: `/radios/${radio.id}/stats`, headers: auth(estranhoToken) });
    expect(other.statusCode).toBe(403);

    const global = await app.inject({ method: 'GET', url: '/admin/stats?period=30d', headers: auth(adminToken) });
    expect(global.statusCode).toBe(200);
    expect(JSON.parse(global.body).totals.radios).toBeGreaterThanOrEqual(1);

    const globalDenied = await app.inject({ method: 'GET', url: '/admin/stats', headers: auth(donoToken) });
    expect(globalDenied.statusCode).toBe(403);

    const summary = await app.inject({ method: 'GET', url: '/stats/summary', headers: auth(donoToken) });
    expect(JSON.parse(summary.body).stats.plays).toBe(1);
  });

  it('exporta CSV de histórico e ouvintes com download', async () => {
    const history = await app.inject({
      method: 'GET', url: `/radios/${radio.id}/stats/export.csv?type=history&period=7d`, headers: auth(donoToken),
    });
    expect(history.statusCode).toBe(200);
    expect(history.headers['content-type']).toContain('text/csv');
    expect(history.headers['content-disposition']).toContain('minha-radio-historico-7d.csv');
    expect(history.body).toContain('Banda;Tema');

    const listeners = await app.inject({
      method: 'GET', url: `/admin/stats/export.csv?type=listeners`, headers: auth(adminToken),
    });
    expect(listeners.body).toContain('minha-radio;25');
  });

  it('saúde detalhada só para admin; /health público continua mínimo', async () => {
    const pub = await app.inject({ method: 'GET', url: '/health' });
    expect(JSON.parse(pub.body)).not.toHaveProperty('radios');
    expect(pub.headers['x-content-type-options']).toBe('nosniff');
    expect(pub.headers['content-security-policy']).toContain("default-src 'none'");

    const denied = await app.inject({ method: 'GET', url: '/admin/health', headers: auth(donoToken) });
    expect(denied.statusCode).toBe(403);

    const health = await app.inject({ method: 'GET', url: '/health/detailed', headers: auth(adminToken) });
    expect(health.statusCode).toBe(200);
    const body = JSON.parse(health.body);
    expect(body.database.ok).toBe(true);
    expect(body.radios[0].slug).toBe('minha-radio');
    expect(body.recentEvents[0].kind).toBe('api.started');
    expect(body.uptimeSeconds).toBeGreaterThanOrEqual(0);

    const events = await app.inject({ method: 'GET', url: '/admin/events', headers: auth(adminToken) });
    expect(JSON.parse(events.body).events.length).toBeGreaterThanOrEqual(1);
  });

  it('rádio em erro gera alerta na página de estado', async () => {
    const config = loadConfig({ ...baseEnv, ORCHESTRATOR_ENABLED: 'true' });
    const store2 = new MemoryStore();
    await seed(config, store2);
    const admin = await store2.findUserByEmail(config.adminEmail);
    const broken = await makeRadio(store2, admin!.id, 'radio-avariada');
    const failingExecutor: ProcessExecutor = {
      spawn: () => {
        throw new Error('spawn liquidsoap ENOENT');
      },
    };
    const orchestrator = new Orchestrator(config, store2, {
      executor: failingExecutor,
      logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
    });
    await orchestrator.syncRadio(broken);
    const app2 = await buildApp(config, store2, orchestrator);
    const token = (await login(app2, config.adminEmail, config.adminPassword)).token;
    const health = await app2.inject({ method: 'GET', url: '/admin/health', headers: auth(token) });
    const body = JSON.parse(health.body);
    expect(body.status).toBe('degraded');
    expect(body.alerts.some((a: { message: string }) => a.message.includes('radio-avariada'))).toBe(true);
    // O crash ficou registado como evento do sistema.
    const events = await store2.listSystemEvents(10, broken.id);
    expect(events.some((e) => e.kind === 'radio.crash')).toBe(true);
    await orchestrator.shutdown();
    await app2.close();
  });
});

describe('segurança: limites, bloqueio, sessões e segredos', () => {
  it('rate limit de login devolve 429 com Retry-After', async () => {
    const config = loadConfig({ ...baseEnv, LOGIN_RATE_LIMIT_PER_MINUTE: '3' });
    const store = new MemoryStore();
    await seed(config, store);
    const app = await buildApp(config, store);
    for (let i = 0; i < 3; i++) {
      const res = await app.inject({
        method: 'POST', url: '/auth/login',
        payload: { email: config.adminEmail, password: 'errada123' },
      });
      expect(res.statusCode).toBe(401);
    }
    const limited = await app.inject({
      method: 'POST', url: '/auth/login',
      payload: { email: config.adminEmail, password: config.adminPassword },
    });
    expect(limited.statusCode).toBe(429);
    expect(limited.headers['retry-after']).toBeDefined();
    await app.close();
  });

  it('bloqueio progressivo: após N falhas nem a password certa entra; sucesso limpa', async () => {
    const config = loadConfig({
      ...baseEnv,
      LOGIN_RATE_LIMIT_PER_MINUTE: '100',
      LOGIN_MAX_FAILURES: '3',
      LOGIN_LOCKOUT_MINUTES: '15',
    });
    const store = new MemoryStore();
    await seed(config, store);
    for (const email of ['vitima@exemplo.pt', 'outra@exemplo.pt']) {
      await store.createUser({
        email, name: email, passwordHash: hashPassword('password123'),
        role: 'cliente', maxRadios: 1, maxListenersPerRadio: 100, maxBitrateKbps: 128, maxDiskMb: 1024,
      });
    }
    const app = await buildApp(config, store);
    // Sucesso repõe a contagem: 2 falhas, sucesso, 2 falhas, sucesso entra.
    for (let round = 0; round < 2; round++) {
      for (let i = 0; i < 2; i++) {
        expect((await login(app, 'outra@exemplo.pt', 'errada123')).res.statusCode).toBe(401);
      }
      expect((await login(app, 'outra@exemplo.pt', 'password123')).res.statusCode).toBe(200);
    }
    // 3 falhas seguidas bloqueiam, mesmo com a password certa a seguir.
    for (let i = 0; i < 3; i++) {
      expect((await login(app, 'vitima@exemplo.pt', 'errada123')).res.statusCode).toBe(401);
    }
    const locked = await login(app, 'vitima@exemplo.pt', 'password123');
    expect(locked.res.statusCode).toBe(429);
    expect(JSON.parse(locked.res.body).error).toContain('tentativas falhadas');
    await app.close();
  });

  it('política de passwords, rotação de sessão e logout revogam tokens', async () => {
    const config = loadConfig(baseEnv);
    const store = new MemoryStore();
    await seed(config, store);
    const app = await buildApp(config, store);
    const weak = await app.inject({
      method: 'POST', url: '/auth/register',
      payload: { email: 'fraco@exemplo.pt', password: 'abcdefgh', name: 'Fraco' },
    });
    expect(weak.statusCode).toBe(400);
    expect(JSON.parse(weak.body).error).toContain('letras e números');

    const { token } = await login(app, config.adminEmail, config.adminPassword);
    const refreshed = await app.inject({
      method: 'POST', url: '/auth/refresh', headers: { authorization: `Bearer ${token}` }, payload: {},
    });
    expect(refreshed.statusCode).toBe(200);
    const newToken = JSON.parse(refreshed.body).token as string;
    expect(newToken).not.toBe(token);
    const oldUse = await app.inject({
      method: 'GET', url: '/auth/me', headers: { authorization: `Bearer ${token}` },
    });
    expect(oldUse.statusCode).toBe(401);

    const logout = await app.inject({
      method: 'POST', url: '/auth/logout', headers: { authorization: `Bearer ${newToken}` }, payload: {},
    });
    expect(logout.statusCode).toBe(204);
    const afterLogout = await app.inject({
      method: 'GET', url: '/auth/me', headers: { authorization: `Bearer ${newToken}` },
    });
    expect(afterLogout.statusCode).toBe(401);
    await app.close();
  });

  it('produção recusa arrancar com segredos por omissão/fracos', () => {
    const weak = {
      NODE_ENV: 'production',
      JWT_SECRET: 'troca-este-segredo',
      INTERNAL_TOKEN: 'curto',
      ADMIN_PASSWORD: 'admin12345',
      ICECAST_SOURCE_PASSWORD: 'source-password-dev',
      DATABASE_URL: 'postgres://radio:radio-dev-password@postgres:5432/servidor_radio',
    } as NodeJS.ProcessEnv;
    const problems = productionSecretProblems(weak);
    expect(problems.length).toBeGreaterThanOrEqual(5);
    expect(() => loadConfig(weak)).toThrow(/Configuração insegura/);

    const strong = {
      NODE_ENV: 'production',
      JWT_SECRET: 'um-segredo-bem-longo-e-aleatorio-123',
      INTERNAL_TOKEN: 'outro-token-longo-e-aleatorio-456',
      ADMIN_PASSWORD: 'password-admin-forte-789',
      ICECAST_SOURCE_PASSWORD: 'source-forte-123456',
      ICECAST_ADMIN_PASSWORD: 'admin-forte-123456',
      ICECAST_RELAY_PASSWORD: 'relay-forte-123456',
      DATABASE_URL: 'postgres://radio:password-forte-123@postgres:5432/servidor_radio',
    } as NodeJS.ProcessEnv;
    expect(productionSecretProblems(strong)).toEqual([]);
    expect(loadConfig(strong).nodeEnv).toBe('production');
  });
});

describe('backups: empacotamento, rotação e restauro', () => {
  it('cria backup com manifesto, exclui logs, roda e restaura', async () => {
    const root = await mkdtemp(join(tmpdir(), 'sr-backup-'));
    const dataDir = join(root, 'data');
    await mkdir(join(dataDir, 'radios', 'demo', 'media'), { recursive: true });
    await mkdir(join(dataDir, 'radios', 'demo', 'covers'), { recursive: true });
    await writeFile(join(dataDir, 'radios', 'demo', 'media', 'tema.mp3'), 'audio-falso');
    await writeFile(join(dataDir, 'radios', 'demo', 'covers', 'tema.jpg'), 'capa-falsa');
    await writeFile(join(dataDir, 'radios', 'demo', 'autodj.log'), 'log que nao vai');
    const config: Config = loadConfig({
      ...baseEnv,
      STREAM_DATA_DIR: dataDir,
      BACKUP_DIR: join(root, 'backups'),
      BACKUP_KEEP: '2',
    });

    const first = await createBackup(config, { now: new Date('2026-12-14T10:00:00Z') });
    expect(first.manifest.database).toBe('none');
    expect(await readFile(join(first.dir, 'radios', 'demo', 'media', 'tema.mp3'), 'utf8')).toBe('audio-falso');
    await expect(stat(join(first.dir, 'radios', 'demo', 'autodj.log'))).rejects.toThrow();
    const manifest = JSON.parse(await readFile(join(first.dir, 'manifest.json'), 'utf8'));
    expect(manifest.kind).toBe('servidor-radio-backup');

    await createBackup(config, { now: new Date('2026-12-14T11:00:00Z') });
    const third = await createBackup(config, { now: new Date('2026-12-14T12:00:00Z') });
    expect(third.removed).toHaveLength(1);
    expect(await listBackups(join(root, 'backups'))).toHaveLength(2);

    // Restauro recusa sobrescrever sem --force e funciona com force.
    await expect(restoreBackupData(third.dir, dataDir)).rejects.toThrow(/--force/);
    await writeFile(join(dataDir, 'radios', 'demo', 'media', 'tema.mp3'), 'corrompido');
    await restoreBackupData(third.dir, dataDir, { force: true });
    expect(await readFile(join(dataDir, 'radios', 'demo', 'media', 'tema.mp3'), 'utf8')).toBe('audio-falso');
  });

  it('com DATABASE_URL chama o pg_dump (runner fake)', async () => {
    const root = await mkdtemp(join(tmpdir(), 'sr-backup-pg-'));
    const config = loadConfig({
      ...baseEnv,
      STREAM_DATA_DIR: join(root, 'data'),
      BACKUP_DIR: join(root, 'backups'),
      DATABASE_URL: 'postgres://radio:segredo@localhost:5432/servidor_radio',
    });
    const calls: string[][] = [];
    const result = await createBackup(config, {
      runner: async (command, args) => {
        calls.push([command, ...args]);
        const out = args[args.indexOf('-f') + 1];
        await writeFile(out, '-- dump falso\n');
      },
    });
    expect(calls[0][0]).toBe('pg_dump');
    expect(result.manifest.database).toBe('pg_dump');
    expect(await readFile(join(result.dir, 'database.sql'), 'utf8')).toContain('dump falso');
  });
});
