import { mkdtemp, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { cleanDisplayText, decodeHtmlEntities, displayArtist, type Radio } from '@servidor-radio/shared';
import { buildApp } from '../src/app.js';
import { hashPassword } from '../src/auth.js';
import { loadConfig, type Config } from '../src/config.js';
import {
  Orchestrator,
  applyMetadata,
  type ProcessExecutor,
  type ProcessHandle,
  type RequestPusher,
  type Scheduler,
} from '../src/orchestrator.js';
import { MemoryStore } from '../src/store.js';
import { generatePlaylist, parseIcecastStatus, parseStreamTitle } from '../src/streaming.js';

/* ---------- fakes ---------- */

class FakeHandle implements ProcessHandle {
  signals: string[] = [];
  private exitCbs: ((code: number | null, signal: NodeJS.Signals | null) => void)[] = [];
  private errorCbs: ((err: Error) => void)[] = [];
  private outputCbs: ((line: string) => void)[] = [];
  constructor(public pid: number) {}
  kill(signal: NodeJS.Signals = 'SIGTERM') {
    this.signals.push(signal);
  }
  onExit(cb: (code: number | null, signal: NodeJS.Signals | null) => void) {
    this.exitCbs.push(cb);
  }
  onError(cb: (err: Error) => void) {
    this.errorCbs.push(cb);
  }
  onOutput(cb: (line: string) => void) {
    this.outputCbs.push(cb);
  }
  emit(line: string) {
    for (const cb of this.outputCbs) cb(line);
  }
  crash(code = 1) {
    for (const cb of this.exitCbs) cb(code, null);
  }
}

class FakeExecutor implements ProcessExecutor {
  spawns: { command: string; args: string[]; handle: FakeHandle }[] = [];
  private nextPid = 1000;
  spawn(command: string, args: string[]) {
    const handle = new FakeHandle(this.nextPid++);
    this.spawns.push({ command, args, handle });
    return handle;
  }
  byCommand(command: string) {
    return this.spawns.filter((s) => s.command === command);
  }
}

class ManualScheduler implements Scheduler {
  timers: { id: number; fn: () => void; ms: number; interval: boolean }[] = [];
  private nextId = 1;
  setTimeout(fn: () => void, ms: number) {
    const id = this.nextId++;
    this.timers.push({ id, fn, ms, interval: false });
    return id;
  }
  clearTimeout(handle: unknown) {
    this.timers = this.timers.filter((t) => t.id !== handle);
  }
  setInterval(fn: () => void, ms: number) {
    const id = this.nextId++;
    this.timers.push({ id, fn, ms, interval: true });
    return id;
  }
  clearInterval(handle: unknown) {
    this.clearTimeout(handle);
  }
  /** Dispara os timeouts pendentes com exatamente este atraso. */
  fire(ms: number) {
    const due = this.timers.filter((t) => !t.interval && t.ms === ms);
    this.timers = this.timers.filter((t) => !due.includes(t));
    for (const t of due) t.fn();
    return due.length;
  }
  pendingDelays() {
    return this.timers.filter((t) => !t.interval).map((t) => t.ms);
  }
}

/* ---------- mundo de teste ---------- */

let config: Config;
let store: MemoryStore;
let executor: FakeExecutor;
let scheduler: ManualScheduler;
let orchestrator: Orchestrator;
let pusher: { pushes: { port: number; uri: string }[]; commands: { port: number; command: string }[] } & RequestPusher;
let dataDir: string;
let icecastPayload: unknown = { icestats: { source: [] } };
let icecastFails = false;

async function makeRadio(slug: string, patch: Partial<Radio> = {}): Promise<Radio> {
  const owner = await store.createUser({
    email: `${slug}@exemplo.pt`,
    name: 'Dono',
    passwordHash: hashPassword('password123'),
    role: 'cliente',
    maxRadios: 5,
    maxListenersPerRadio: 1000,
    maxBitrateKbps: 320,
    maxDiskMb: 10240,
  });
  return store.createRadio({
    ownerId: owner.id,
    slug,
    name: `Rádio ${slug}`,
    description: 'Teste',
    logoUrl: null,
    accentColor: '#1db954',
    status: 'active',
    maxListeners: 100,
    bitrateKbps: 128,
    diskQuotaMb: 1024,
    mount: `/${slug}`,
    harborPort: null,
    streamEnabled: true,
    isLive: false,
    liveDjName: null,
    currentTitle: null,
    currentArtist: null,
    currentCoverUrl: null,
    listeners: 0,
    ...patch,
  });
}

beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), 'servidor-radio-test-'));
  config = loadConfig({
    JWT_SECRET: 'test-secret',
    INTERNAL_TOKEN: 'test-internal-token',
    STREAM_DATA_DIR: dataDir,
    STREAM_RESTART_BASE_MS: '1000',
    STREAM_RESTART_MAX_MS: '8000',
    ICECAST_SOURCE_PASSWORD: 'source-secret-123',
  } as NodeJS.ProcessEnv);
  store = new MemoryStore();
  executor = new FakeExecutor();
  scheduler = new ManualScheduler();
  icecastPayload = { icestats: { source: [] } };
  icecastFails = false;
  pusher = {
    pushes: [],
    commands: [],
    async push(port: number, uri: string) {
      this.pushes.push({ port, uri });
    },
    async command(port: number, command: string) {
      this.commands.push({ port, command });
    },
  };
  orchestrator = new Orchestrator(config, store, {
    executor,
    scheduler,
    requestPusher: pusher,
    logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
    fetchIcecastStatus: async () => {
      if (icecastFails) throw new Error('icecast em baixo');
      return icecastPayload;
    },
  });
});

/* ---------- ciclo de vida ---------- */

describe('orquestrador: ciclo de vida', () => {
  it('arranque reconcilia: Icecast + rádios ativas tocam, suspensas/paradas não', async () => {
    const ativa = await makeRadio('radio-ativa');
    await makeRadio('radio-suspensa', { status: 'suspended' });
    await makeRadio('radio-parada', { streamEnabled: false });
    await orchestrator.start();

    expect(executor.byCommand('icecast2')).toHaveLength(1);
    const liq = executor.byCommand('liquidsoap');
    expect(liq).toHaveLength(1);
    expect(liq[0].args[0]).toContain('radio-ativa');
    expect(orchestrator.status(ativa).state).toBe('running');
    // Porta harbor atribuída e persistida
    const fresh = await store.findRadioById(ativa.id);
    expect(fresh?.harborPort).toBe(8001);
    expect(orchestrator.status(fresh!).harbor?.port).toBe(8001);
    await orchestrator.shutdown();
  });

  it('criar rádio provisiona pasta, playlist e script com webhook', async () => {
    const radio = await makeRadio('radio-nova');
    await store.createTrack({
      radioId: radio.id,
      title: 'Maré Alta',
      artist: 'Os Testes',
      album: null,
      coverUrl: null,
      filePath: 'mare-alta.mp3',
      durationSeconds: 200,
    });
    await orchestrator.syncRadio(radio);

    const dir = join(dataDir, 'radios', 'radio-nova');
    const playlist = await readFile(join(dir, 'playlist.m3u'), 'utf8');
    expect(playlist).toContain('annotate:title="Maré Alta",artist="Os Testes"');
    expect(playlist).toContain(join(dir, 'media', 'mare-alta.mp3'));
    const script = await readFile(join(dir, 'autodj.liq'), 'utf8');
    expect(script).toContain('/internal/metadata');
    expect(script).toContain('on_connect');
    expect(script).toContain('port=8001');
    const scriptStat = await stat(join(dir, 'autodj.liq'));
    expect(scriptStat.mode & 0o777).toBe(0o600);
    const icecastXml = await readFile(join(dataDir, 'icecast', 'icecast.xml'), 'utf8');
    expect(icecastXml).toContain('<mount-name>/radio-nova</mount-name>');
  });

  it('desativar para o processo; apagar limpa a pasta e o mount', async () => {
    const radio = await makeRadio('radio-adeus');
    await orchestrator.start();
    const liq = executor.byCommand('liquidsoap')[0];
    const icecast = executor.byCommand('icecast2')[0];

    await orchestrator.setStreamEnabled(radio, false);
    expect(liq.handle.signals).toContain('SIGTERM');
    expect(orchestrator.status(radio).state).toBe('stopped');

    await orchestrator.setStreamEnabled(radio, true);
    expect(executor.byCommand('liquidsoap')).toHaveLength(2);

    await store.deleteRadio(radio.id);
    await orchestrator.removeRadio(radio);
    await expect(stat(join(dataDir, 'radios', 'radio-adeus'))).rejects.toThrow();
    expect(icecast.handle.signals).toContain('SIGHUP');
    const icecastXml = await readFile(join(dataDir, 'icecast', 'icecast.xml'), 'utf8');
    expect(icecastXml).not.toContain('/radio-adeus');
    await orchestrator.shutdown();
  });

  it('crash reinicia com backoff exponencial', async () => {
    const radio = await makeRadio('radio-crash');
    await orchestrator.syncRadio(radio);
    const first = executor.byCommand('liquidsoap')[0];

    first.handle.crash(1);
    expect(orchestrator.status(radio).state).toBe('restarting');
    expect(scheduler.pendingDelays()).toContain(1000);
    scheduler.fire(1000);
    expect(executor.byCommand('liquidsoap')).toHaveLength(2);
    expect(orchestrator.status(radio).state).toBe('running');
    expect(orchestrator.status(radio).restartCount).toBe(1);

    executor.byCommand('liquidsoap')[1].handle.crash(1);
    expect(scheduler.pendingDelays()).toContain(2000);
    scheduler.fire(2000);
    expect(executor.byCommand('liquidsoap')).toHaveLength(3);
  });

  it('limites e playlist novos não reiniciam; bitrate novo reinicia só a rádio', async () => {
    const radio = await makeRadio('radio-limites');
    await orchestrator.start();
    const icecast = executor.byCommand('icecast2')[0];
    expect(executor.byCommand('liquidsoap')).toHaveLength(1);

    // Limite de ouvintes: só recarrega o Icecast (SIGHUP), ouvintes ficam.
    const moreListeners = (await store.updateRadio(radio.id, { maxListeners: 500 }))!;
    await orchestrator.syncRadio(moreListeners);
    expect(icecast.handle.signals).toContain('SIGHUP');
    expect(executor.byCommand('liquidsoap')).toHaveLength(1);
    const xml = await readFile(join(dataDir, 'icecast', 'icecast.xml'), 'utf8');
    expect(xml).toContain('<max-listeners>500</max-listeners>');

    // Música nova na biblioteca: playlist regenerada, processo continua.
    await store.createTrack({
      radioId: radio.id,
      title: 'Nova',
      artist: 'Alguém',
      album: null,
      coverUrl: null,
      filePath: 'nova.mp3',
      durationSeconds: null,
    });
    await orchestrator.syncRadio(moreListeners);
    expect(executor.byCommand('liquidsoap')).toHaveLength(1);
    const playlist = await readFile(join(dataDir, 'radios', 'radio-limites', 'playlist.m3u'), 'utf8');
    expect(playlist).toContain('Nova');

    // Bitrate muda o script: reinicia o Liquidsoap desta rádio.
    const newBitrate = (await store.updateRadio(radio.id, { bitrateKbps: 192 }))!;
    await orchestrator.syncRadio(newBitrate);
    expect(executor.byCommand('liquidsoap')).toHaveLength(2);
    await orchestrator.shutdown();
  });

  it('logs escondem passwords e token interno', async () => {
    const radio = await makeRadio('radio-logs');
    await orchestrator.syncRadio(radio);
    const liq = executor.byCommand('liquidsoap')[0];
    liq.handle.emit('a ligar com source-secret-123 e test-internal-token');
    const logs = orchestrator.logs(radio.id).join('\n');
    expect(logs).not.toContain('source-secret-123');
    expect(logs).not.toContain('test-internal-token');
    expect(logs).toContain('***');
  });
});

/* ---------- metadados e Icecast ---------- */

describe('now-playing real', () => {
  it('polling do Icecast atualiza ouvintes, título e histórico; falha é graciosa', async () => {
    const radio = await makeRadio('radio-poll');
    icecastPayload = {
      icestats: {
        source: [
          {
            listenurl: 'http://localhost:8000/radio-poll',
            listeners: 42,
            title: 'Os Testes - Maré Alta',
          },
        ],
      },
    };
    await orchestrator.pollIcecastOnce();
    let fresh = await store.findRadioById(radio.id);
    expect(fresh?.listeners).toBe(42);
    expect(fresh?.currentArtist).toBe('Os Testes');
    expect(fresh?.currentTitle).toBe('Maré Alta');
    expect(await store.listPlayHistory(radio.id, 10)).toHaveLength(1);

    // Mesma música outra vez: sem duplicar histórico.
    await orchestrator.pollIcecastOnce();
    expect(await store.listPlayHistory(radio.id, 10)).toHaveLength(1);

    // Webhook do Liquidsoap a anunciar a mesma faixa (artista vazio) e
    // polling outra vez: continua uma só entrada no histórico.
    await applyMetadata(store, 'radio-poll', {
      event: 'metadata',
      title: 'Maré Alta',
      artist: '',
    });
    await orchestrator.pollIcecastOnce();
    expect(await store.listPlayHistory(radio.id, 10)).toHaveLength(1);

    // Faixa nova pelo webhook regista; repetição imediata não duplica.
    await applyMetadata(store, 'radio-poll', {
      event: 'metadata',
      title: 'Outra Maré',
      artist: 'Os Testes',
    });
    await applyMetadata(store, 'radio-poll', {
      event: 'metadata',
      title: 'outra maré',
      artist: 'os testes',
    });
    expect(await store.listPlayHistory(radio.id, 10)).toHaveLength(2);

    // Icecast em baixo: mantém valores, não rebenta.
    icecastFails = true;
    await orchestrator.pollIcecastOnce();
    fresh = await store.findRadioById(radio.id);
    expect(fresh?.listeners).toBe(42);
  });

  it('parse de estado Icecast e de título', () => {
    expect(parseStreamTitle('Artista - Título')).toEqual({ artist: 'Artista', title: 'Título' });
    expect(parseStreamTitle('Só título')).toEqual({ artist: null, title: 'Só título' });
    expect(parseStreamTitle('')).toEqual({ artist: null, title: null });
    const single = parseIcecastStatus({
      icestats: { source: { listenurl: 'http://x:8000/mount', listeners: 3, title: 'A - B' } },
    });
    expect(single).toEqual([{ mount: '/mount', listeners: 3, title: 'B', artist: 'A' }]);
    expect(parseIcecastStatus(null)).toEqual([]);
    expect(parseIcecastStatus({})).toEqual([]);
  });

  it('playlist usa annotate e escapa aspas', () => {
    const playlist = generatePlaylist(
      [
        {
          id: '1',
          radioId: '2',
          title: 'Diz "Olá"',
          artist: 'A',
          album: null,
          coverUrl: null,
          filePath: '/abs/musica.mp3',
          durationSeconds: 10,
          createdAt: '',
        },
      ],
      '/media',
    );
    expect(playlist).toContain('annotate:title="Diz \\"Olá\\"",artist="A":/abs/musica.mp3');
  });
});

/* ---------- API: controlo e webhook ---------- */

describe('API de controlo e webhook', () => {
  it('dono controla o stream; estranho não; webhook exige token', async () => {
    const app = await buildApp(config, store, orchestrator);
    const register = async (email: string) => {
      const res = await app.inject({
        method: 'POST',
        url: '/auth/register',
        payload: { email, password: 'password123', name: 'Xu' },
      });
      return JSON.parse(res.body).token as string;
    };
    // Dono como cliente (registo cria ouvinte; promove-se diretamente na store)
    const ownerToken = await register('dono@exemplo.pt');
    const owner = await store.findUserByEmail('dono@exemplo.pt');
    await store.createUser({
      email: 'admin2@exemplo.pt',
      name: 'Admin',
      passwordHash: hashPassword('password123'),
      role: 'admin',
      maxRadios: 10,
      maxListenersPerRadio: 1000,
      maxBitrateKbps: 320,
      maxDiskMb: 10240,
    });
    const adminLogin = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email: 'admin2@exemplo.pt', password: 'password123' },
    });
    const adminToken = JSON.parse(adminLogin.body).token as string;
    void owner;

    // Admin cria a rádio: o orquestrador arranca o AutoDJ (fake).
    const created = await app.inject({
      method: 'POST',
      url: '/radios',
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { slug: 'radio-api', name: 'Rádio API' },
    });
    expect(created.statusCode).toBe(201);
    const { radio, stream } = JSON.parse(created.body);
    expect(stream.state).toBe('running');
    expect(executor.byCommand('liquidsoap')).toHaveLength(1);

    // Estranho (ouvinte) não vê nem controla.
    const forbidden = await app.inject({
      method: 'GET',
      url: `/radios/${radio.id}/stream`,
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(forbidden.statusCode).toBe(403);
    const forbiddenStop = await app.inject({
      method: 'POST',
      url: `/radios/${radio.id}/stream/stop`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {},
    });
    expect(forbiddenStop.statusCode).toBe(403);
    const unauth = await app.inject({ method: 'GET', url: `/radios/${radio.id}/stream` });
    expect(unauth.statusCode).toBe(401);

    // Admin para e arranca.
    const stopped = await app.inject({
      method: 'POST',
      url: `/radios/${radio.id}/stream/stop`,
      headers: { authorization: `Bearer ${adminToken}` },
      payload: {},
    });
    expect(JSON.parse(stopped.body).stream.state).toBe('stopped');
    const started = await app.inject({
      method: 'POST',
      url: `/radios/${radio.id}/stream/start`,
      headers: { authorization: `Bearer ${adminToken}` },
      payload: {},
    });
    expect(JSON.parse(started.body).stream.state).toBe('running');
    const logs = await app.inject({
      method: 'GET',
      url: `/radios/${radio.id}/stream/logs`,
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(JSON.parse(logs.body).logs.length).toBeGreaterThan(0);

    // Skip com AutoDJ a correr: comando telnet saida.skip; estranho não pode.
    const skipped = await app.inject({
      method: 'POST',
      url: `/radios/${radio.id}/stream/skip`,
      headers: { authorization: `Bearer ${adminToken}` },
      payload: {},
    });
    expect(skipped.statusCode).toBe(200);
    expect(pusher.commands).toEqual([{ port: 18001, command: 'saida.skip' }]);
    const forbiddenSkip = await app.inject({
      method: 'POST',
      url: `/radios/${radio.id}/stream/skip`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {},
    });
    expect(forbiddenSkip.statusCode).toBe(403);
    // Skip com AutoDJ parado: 409 claro.
    await app.inject({
      method: 'POST',
      url: `/radios/${radio.id}/stream/stop`,
      headers: { authorization: `Bearer ${adminToken}` },
      payload: {},
    });
    const skipStopped = await app.inject({
      method: 'POST',
      url: `/radios/${radio.id}/stream/skip`,
      headers: { authorization: `Bearer ${adminToken}` },
      payload: {},
    });
    expect(skipStopped.statusCode).toBe(409);
    // Repõe o AutoDJ para o resto do teste (webhook/now-playing).
    await app.inject({
      method: 'POST',
      url: `/radios/${radio.id}/stream/start`,
      headers: { authorization: `Bearer ${adminToken}` },
      payload: {},
    });

    // Webhook sem token / token errado: recusado.
    const badHook = await app.inject({
      method: 'POST',
      url: '/internal/metadata',
      headers: { 'x-internal-token': 'errado' },
      payload: { slug: 'radio-api', event: 'metadata', title: 'X', artist: 'Y' },
    });
    expect(badHook.statusCode).toBe(401);

    // Webhook válido atualiza now-playing + histórico; live-start/stop idem.
    const hook = (payload: Record<string, unknown>) =>
      app.inject({
        method: 'POST',
        url: '/internal/metadata',
        headers: { 'x-internal-token': 'test-internal-token' },
        payload,
      });
    expect((await hook({ slug: 'radio-api', event: 'metadata', title: 'Maré Alta', artist: 'Os Testes' })).statusCode).toBe(200);
    let now = JSON.parse(
      (await app.inject({ method: 'GET', url: '/public/radios/radio-api/now-playing' })).body,
    );
    expect(now.title).toBe('Maré Alta');
    expect(now.artist).toBe('Os Testes');
    expect(now.onAir).toBe(true);
    const history = JSON.parse(
      (await app.inject({ method: 'GET', url: '/public/radios/radio-api/history' })).body,
    );
    // A faixa em reprodução não se repete no histórico recente.
    expect(history.history).toHaveLength(0);
    // Faixa seguinte com entidades HTML: now-playing descodificado e a
    // anterior passa a aparecer no histórico.
    await hook({
      slug: 'radio-api', event: 'metadata',
      title: 'Brazilian Latin &#127463;&#127479; x Dembow', artist: 'Algu&#233;m',
    });
    now = JSON.parse(
      (await app.inject({ method: 'GET', url: '/public/radios/radio-api/now-playing' })).body,
    );
    expect(now.title).toContain('Brazilian Latin');
    expect(now.title).not.toContain('&#');
    expect(now.artist).toBe('Alguém');
    const history2 = JSON.parse(
      (await app.inject({ method: 'GET', url: '/public/radios/radio-api/history' })).body,
    );
    expect(history2.history).toHaveLength(1);
    expect(history2.history[0].title).toBe('Maré Alta');

    await hook({ slug: 'radio-api', event: 'live-start', djName: 'DJ Duarte' });
    now = JSON.parse(
      (await app.inject({ method: 'GET', url: '/public/radios/radio-api/now-playing' })).body,
    );
    expect(now.isLive).toBe(true);
    expect(now.djName).toBe('DJ Duarte');
    await hook({ slug: 'radio-api', event: 'live-stop' });
    now = JSON.parse(
      (await app.inject({ method: 'GET', url: '/public/radios/radio-api/now-playing' })).body,
    );
    expect(now.isLive).toBe(false);
    expect(now.mode).toBe('autodj');
  });
});


describe('decode de entidades HTML nos metadados', () => {
  it('descodifica numéricas decimais (bandeiras do Icecast)', () => {
    expect(decodeHtmlEntities('Brazilian Latin &#127463;&#127479; x Dembow')).toBe(
      'Brazilian Latin \u{1F1E7}\u{1F1F7} x Dembow',
    );
  });
  it('descodifica hex e nomeadas comuns', () => {
    expect(decodeHtmlEntities('Rock &amp; Roll &#x2014; M&#250;sica &ccedil;')).toBe(
      'Rock & Roll — Música ç',
    );
    expect(decodeHtmlEntities('&quot;Ao vivo&quot; &lt;agora&gt;')).toBe('"Ao vivo" <agora>');
  });
  it('descodifica dupla codificação e deixa entidades desconhecidas', () => {
    expect(decodeHtmlEntities('&amp;#127463;')).toBe('\u{1F1E7}');
    expect(decodeHtmlEntities('&naoexiste;')).toBe('&naoexiste;');
  });
  it('limpa underscores e esconde artista desconhecido', () => {
    expect(cleanDisplayText('PROMO_LATIN _ AFRO_MIX')).toBe('PROMO LATIN AFRO MIX');
    expect(displayArtist('Artista desconhecido')).toBeNull();
    expect(displayArtist('&#67;arlos')).toBe('Carlos');
  });
  it('parseStreamTitle descodifica título do Icecast', () => {
    expect(parseStreamTitle('Algu&#233;m - Tema &amp; Tal')).toEqual({
      artist: 'Alguém',
      title: 'Tema & Tal',
    });
  });
});
