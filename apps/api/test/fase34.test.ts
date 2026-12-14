import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import {
  DEFAULT_RADIO_SETTINGS,
  type Radio,
  type RealtimeEvent,
  type Track,
} from '@servidor-radio/shared';
import { buildApp } from '../src/app.js';
import { hashPassword } from '../src/auth.js';
import { loadConfig, type Config } from '../src/config.js';
import {
  Orchestrator,
  type ProcessExecutor,
  type ProcessHandle,
  type RequestPusher,
} from '../src/orchestrator.js';
import { MemoryStore } from '../src/store.js';

/* ---------- fakes ---------- */

class FakeHandle implements ProcessHandle {
  pid = 4242;
  kill() {}
  onExit() {}
  onError() {}
  onOutput() {}
}
class FakeExecutor implements ProcessExecutor {
  spawns: string[] = [];
  spawn(command: string) {
    this.spawns.push(command);
    return new FakeHandle();
  }
}
class FakePusher implements RequestPusher {
  pushes: { port: number; uri: string }[] = [];
  commands: { port: number; command: string }[] = [];
  async push(port: number, uri: string) {
    this.pushes.push({ port, uri });
  }
  async command(port: number, command: string) {
    this.commands.push({ port, command });
  }
}

/* ---------- mundo de teste ---------- */

interface World {
  config: Config;
  store: MemoryStore;
  app: Awaited<ReturnType<typeof buildApp>>;
  orchestrator: Orchestrator;
  pusher: FakePusher;
  radio: Radio;
  tracks: Track[];
  ownerToken: string;
  port: number;
  dataDir: string;
}

async function makeWorld(chatPerMinute = 20): Promise<World> {
  const dataDir = await mkdtemp(join(tmpdir(), 'servidor-radio-fase34-'));
  const config = loadConfig({
    JWT_SECRET: 'test-secret',
    INTERNAL_TOKEN: 'test-internal',
    STREAM_DATA_DIR: dataDir,
    CHAT_MESSAGES_PER_MINUTE: String(chatPerMinute),
    WS_HEARTBEAT_MS: '0',
  } as NodeJS.ProcessEnv);
  const store = new MemoryStore();
  const owner = await store.createUser({
    email: 'dono@exemplo.pt',
    name: 'Dono da Rádio',
    passwordHash: hashPassword('password123'),
    role: 'cliente',
    maxRadios: 5,
    maxListenersPerRadio: 1000,
    maxBitrateKbps: 320,
    maxDiskMb: 10240,
  });
  const radio = await store.createRadio({
    ownerId: owner.id,
    slug: 'radio-fase34',
    name: 'Rádio Fase34',
    description: 'Teste tempo real',
    logoUrl: null,
    accentColor: '#1db954',
    status: 'active',
    maxListeners: 100,
    bitrateKbps: 128,
    diskQuotaMb: 1024,
    mount: '/radio-fase34',
    timezone: 'Europe/Lisbon',
    allowDjOutsideSchedule: false,
    harborPort: null,
    streamEnabled: true,
    isLive: false,
    liveDjName: null,
    currentTitle: null,
    currentArtist: null,
    currentCoverUrl: null,
    listeners: 0,
    settings: {
      ...DEFAULT_RADIO_SETTINGS,
      chatWordFilter: ['palavrao'],
      requestCooldownSeconds: 0,
      requestMaxPerHour: 0,
      requestRecentBlockMinutes: 0,
    },
  });
  const tracks: Track[] = [];
  for (const [title, artist] of [
    ['Maré Alta', 'Os Testes'],
    ['Noite Clara', 'Banda Um'],
    ['Sol Nascente', 'Banda Dois'],
    ['Rio Abaixo', 'Banda Três'],
  ] as const) {
    tracks.push(
      await store.createTrack({
        radioId: radio.id,
        title,
        artist,
        album: null,
        coverUrl: null,
        coverPath: null,
        filePath: `${title.toLowerCase().replace(/\s+/g, '-')}.mp3`,
        originalFilename: null,
        durationSeconds: 200,
        sizeBytes: 1000,
        bitrateKbps: 128,
        format: 'MP3',
        contentHash: null,
      }),
    );
  }
  const pusher = new FakePusher();
  const orchestrator = new Orchestrator(config, store, {
    executor: new FakeExecutor(),
    requestPusher: pusher,
    logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
    fetchIcecastStatus: async () => ({ icestats: { source: [] } }),
  });
  const app = await buildApp(config, store, orchestrator);
  await app.listen({ port: 0, host: '127.0.0.1' });
  const address = app.server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  await orchestrator.syncRadio(radio);
  const login = await app.inject({
    method: 'POST',
    url: '/auth/login',
    payload: { email: 'dono@exemplo.pt', password: 'password123' },
  });
  return {
    config,
    store,
    app,
    orchestrator,
    pusher,
    radio: (await store.findRadioById(radio.id)) ?? radio,
    tracks,
    ownerToken: JSON.parse(login.body).token as string,
    port,
    dataDir,
  };
}

/* ---------- cliente WebSocket de teste ---------- */

class WsClient {
  events: RealtimeEvent[] = [];
  closed = false;
  private waiters: { pred: (e: RealtimeEvent) => boolean; resolve: (e: RealtimeEvent) => void }[] = [];

  constructor(private socket: WebSocket) {
    socket.on('message', (data) => {
      const event = JSON.parse(data.toString()) as RealtimeEvent;
      this.events.push(event);
      this.waiters = this.waiters.filter((w) => {
        if (w.pred(event)) {
          w.resolve(event);
          return false;
        }
        return true;
      });
    });
    socket.on('close', () => {
      this.closed = true;
    });
    socket.on('error', () => {
      this.closed = true;
    });
  }

  static connect(port: number, slug: string, name: string, token?: string): Promise<WsClient> {
    const params = new URLSearchParams({ slug, name });
    if (token) params.set('token', token);
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws?${params.toString()}`);
    const client = new WsClient(socket);
    return new Promise((resolvePromise, reject) => {
      socket.once('open', () => resolvePromise(client));
      socket.once('error', reject);
    });
  }

  waitFor(pred: (e: RealtimeEvent) => boolean, timeoutMs = 3000): Promise<RealtimeEvent> {
    const existing = this.events.find(pred);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolvePromise, reject) => {
      const timer = setTimeout(() => reject(new Error('timeout à espera de evento WS')), timeoutMs);
      this.waiters.push({
        pred,
        resolve: (e) => {
          clearTimeout(timer);
          resolvePromise(e);
        },
      });
    });
  }

  send(body: string) {
    this.socket.send(JSON.stringify({ type: 'chat', body }));
  }
  close() {
    this.socket.close();
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let world: World;
beforeAll(async () => {
  world = await makeWorld();
});
afterAll(async () => {
  await world.app.close();
});

/* ---------- tempo real e chat ---------- */

describe('tempo real WebSocket e chat xat-style', () => {
  it('hello, histórico, presença, now-playing e difusão de mensagens com cargos/menções/filtro', async () => {
    const maria = await WsClient.connect(world.port, world.radio.slug, 'Maria');
    const hello = await maria.waitFor((e) => e.type === 'hello');
    expect(hello.type === 'hello' && hello.you.role).toBe('convidado');
    await maria.waitFor((e) => e.type === 'chat-history');
    const np = await maria.waitFor((e) => e.type === 'now-playing');
    expect(np.type === 'now-playing' && np.nowPlaying.radio.slug).toBe(world.radio.slug);

    const dono = await WsClient.connect(world.port, world.radio.slug, '', world.ownerToken);
    const donoHello = await dono.waitFor((e) => e.type === 'hello');
    expect(donoHello.type === 'hello' && donoHello.you.role).toBe('dono');
    const presence = await maria.waitFor(
      (e) => e.type === 'presence' && e.presence.length >= 2,
    );
    expect(presence.type === 'presence' && presence.presence.map((p) => p.name)).toContain('Maria');

    maria.send('Olá @Dono, isto é um palavrao teste');
    const received = await dono.waitFor(
      (e) => e.type === 'chat-message' && e.message.authorName === 'Maria',
    );
    expect(received.type === 'chat-message' && received.message.body).toContain('***');
    expect(received.type === 'chat-message' && received.message.mentions).toContain('Dono');
    expect(received.type === 'chat-message' && received.message.avatarColor).toMatch(/^#/);

    dono.close();
    await maria.waitFor(
      (e) => e.type === 'presence' && !e.presence.some((p) => p.role === 'dono'),
    );
    maria.close();
  });

  it('anti-spam: links e maiúsculas recusados para convidados', async () => {
    for (const body of ['vê isto http://spam.example/x', 'ISTO É TUDO A GRITAR AQUI']) {
      const res = await world.app.inject({
        method: 'POST',
        url: `/public/radios/${world.radio.slug}/chat`,
        payload: { authorName: 'Spam', body },
      });
      expect(res.statusCode).toBe(400);
    }
  });

  it('rate limit de chat por ligação/IP', async () => {
    const limited = await makeWorld(3);
    try {
      const client = await WsClient.connect(limited.port, limited.radio.slug, 'Flood');
      await client.waitFor((e) => e.type === 'hello');
      for (let i = 0; i < 5; i++) client.send(`mensagem ${i}`);
      const error = await client.waitFor((e) => e.type === 'error');
      expect(error.type === 'error' && error.error).toContain('depressa demais');
      const messages = await limited.store.listChat(limited.radio.id, 50);
      expect(messages.filter((m) => m.authorName === 'Flood')).toHaveLength(3);
      client.close();
    } finally {
      await limited.app.close();
    }
  });
});

/* ---------- moderação ---------- */

describe('moderação de chat', () => {
  it('moderador apaga e silencia; estranho não modera; mute impede enviar', async () => {
    const { app, store, radio, ownerToken } = world;
    await store.createUser({
      email: 'mod@exemplo.pt',
      name: 'Moderadora',
      passwordHash: hashPassword('password123'),
      role: 'ouvinte',
      maxRadios: 1,
      maxListenersPerRadio: 100,
      maxBitrateKbps: 128,
      maxDiskMb: 1024,
    });
    const ouvinte = await store.createUser({
      email: 'ouvinte@exemplo.pt',
      name: 'Ouvinte Mau',
      passwordHash: hashPassword('password123'),
      role: 'ouvinte',
      maxRadios: 1,
      maxListenersPerRadio: 100,
      maxBitrateKbps: 128,
      maxDiskMb: 1024,
    });
    const login = async (email: string) =>
      JSON.parse(
        (
          await app.inject({
            method: 'POST',
            url: '/auth/login',
            payload: { email, password: 'password123' },
          })
        ).body,
      ).token as string;
    const modToken = await login('mod@exemplo.pt');
    const ouvinteToken = await login('ouvinte@exemplo.pt');

    // Estranho (ouvinte) não vê o painel de moderação.
    const forbidden = await app.inject({
      method: 'GET',
      url: `/radios/${radio.id}/chat`,
      headers: { authorization: `Bearer ${ouvinteToken}` },
    });
    expect(forbidden.statusCode).toBe(403);

    // Dono atribui moderador por email.
    const add = await app.inject({
      method: 'POST',
      url: `/radios/${radio.id}/chat/moderators`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { email: 'mod@exemplo.pt' },
    });
    expect(add.statusCode).toBe(201);

    // Ouvinte fala (registado), moderador apaga e silencia.
    const spoken = await app.inject({
      method: 'POST',
      url: `/public/radios/${radio.slug}/chat`,
      headers: { authorization: `Bearer ${ouvinteToken}` },
      payload: { authorName: 'ignorado', body: 'mensagem feia' },
    });
    expect(spoken.statusCode).toBe(201);
    const message = JSON.parse(spoken.body).message;
    expect(message.authorRole).toBe('ouvinte');
    const deleted = await app.inject({
      method: 'DELETE',
      url: `/radios/${radio.id}/chat/messages/${message.id}`,
      headers: { authorization: `Bearer ${modToken}` },
    });
    expect(deleted.statusCode).toBe(200);
    expect(JSON.parse(deleted.body).message.deleted).toBe(true);

    const mute = await app.inject({
      method: 'POST',
      url: `/radios/${radio.id}/chat/sanctions`,
      headers: { authorization: `Bearer ${modToken}` },
      payload: { kind: 'mute', userId: ouvinte.id, name: ouvinte.name, durationMinutes: 60 },
    });
    expect(mute.statusCode).toBe(201);
    const blocked = await app.inject({
      method: 'POST',
      url: `/public/radios/${radio.slug}/chat`,
      headers: { authorization: `Bearer ${ouvinteToken}` },
      payload: { authorName: 'Ouvinte Mau', body: 'ainda falo?' },
    });
    expect(blocked.statusCode).toBe(403);
    expect(JSON.parse(blocked.body).error).toContain('silenciado');
  });

  it('ban expulsa a ligação WS e impede voltar a entrar', async () => {
    const { app, store, radio, ownerToken, port } = world;
    const banned = await store.createUser({
      email: 'banido@exemplo.pt',
      name: 'Banido',
      passwordHash: hashPassword('password123'),
      role: 'ouvinte',
      maxRadios: 1,
      maxListenersPerRadio: 100,
      maxBitrateKbps: 128,
      maxDiskMb: 1024,
    });
    const token = JSON.parse(
      (
        await app.inject({
          method: 'POST',
          url: '/auth/login',
          payload: { email: 'banido@exemplo.pt', password: 'password123' },
        })
      ).body,
    ).token as string;
    const client = await WsClient.connect(port, radio.slug, '', token);
    await client.waitFor((e) => e.type === 'hello');
    const ban = await app.inject({
      method: 'POST',
      url: `/radios/${radio.id}/chat/sanctions`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { kind: 'ban', userId: banned.id, name: banned.name },
    });
    expect(ban.statusCode).toBe(201);
    await sleep(300);
    expect(client.closed).toBe(true);
    await expect(WsClient.connect(port, radio.slug, '', token)).rejects.toThrow();
  });
});

/* ---------- pedidos musicais ---------- */

describe('pedidos musicais integrados no AutoDJ', () => {
  it('pesquisa pública, pedido entra na fila e é empurrado para o Liquidsoap', async () => {
    const { app, radio, tracks, pusher } = world;
    const search = await app.inject({
      method: 'GET',
      url: `/public/radios/${radio.slug}/library?q=maré`,
    });
    expect(JSON.parse(search.body).tracks).toHaveLength(1);

    const res = await app.inject({
      method: 'POST',
      url: `/public/radios/${radio.slug}/requests`,
      payload: { trackId: tracks[0].id, requestedBy: 'Maria', dedication: 'Para o João' },
    });
    expect(res.statusCode).toBe(201);
    const request = JSON.parse(res.body).request;
    expect(request.status).toBe('queued');
    expect(request.requesterKey).toBeNull();
    expect(pusher.pushes).toHaveLength(1);
    expect(pusher.pushes[0].uri).toContain(`sr_request_id="${request.id}"`);
    expect(pusher.pushes[0].port).toBeGreaterThanOrEqual(18001);

    // Duplicado na fila é recusado.
    const dup = await app.inject({
      method: 'POST',
      url: `/public/radios/${radio.slug}/requests`,
      payload: { trackId: tracks[0].id, requestedBy: 'Outro' },
    });
    expect(dup.statusCode).toBe(409);

    // Metadata do Liquidsoap: pedido a tocar + anúncio no chat.
    const meta = await app.inject({
      method: 'POST',
      url: '/internal/metadata',
      headers: { 'x-internal-token': 'test-internal' },
      payload: {
        slug: radio.slug,
        event: 'metadata',
        title: tracks[0].title,
        artist: tracks[0].artist,
        requestId: request.id,
      },
    });
    expect(meta.statusCode).toBe(200);
    const after = await world.store.findRequestById(request.id);
    expect(after?.status).toBe('playing');
    expect(after?.playedAt).toBeTruthy();
    const chat = await world.store.listChat(radio.id, 50);
    expect(
      chat.some((m) => m.isSystem && m.body.includes('Pedido de Maria') && m.body.includes('Para o João')),
    ).toBe(true);

    // Música seguinte: pedido passa a tocado.
    await app.inject({
      method: 'POST',
      url: '/internal/metadata',
      headers: { 'x-internal-token': 'test-internal' },
      payload: { slug: radio.slug, event: 'metadata', title: 'Outra', artist: 'Alguém' },
    });
    expect((await world.store.findRequestById(request.id))?.status).toBe('played');
  });

  it('regras: cooldown, tocada recentemente, desligados e exigir registo', async () => {
    const { app, store, radio, tracks } = world;
    const setSettings = async (patch: Partial<Radio['settings']>) => {
      const fresh = await store.findRadioById(radio.id);
      await store.updateRadio(radio.id, {
        settings: { ...fresh!.settings, ...patch },
      });
    };
    await setSettings({ requestCooldownSeconds: 3600 });
    const first = await app.inject({
      method: 'POST',
      url: `/public/radios/${radio.slug}/requests`,
      payload: { trackId: tracks[1].id, requestedBy: 'Cooldown' },
    });
    expect(first.statusCode).toBe(201);
    const second = await app.inject({
      method: 'POST',
      url: `/public/radios/${radio.slug}/requests`,
      payload: { trackId: tracks[2].id, requestedBy: 'Cooldown' },
    });
    expect(second.statusCode).toBe(429);

    await setSettings({ requestCooldownSeconds: 0, requestRecentBlockMinutes: 60 });
    await store.addPlayHistory({
      radioId: radio.id,
      title: tracks[2].title,
      artist: tracks[2].artist,
      coverUrl: null,
      wasLive: false,
      djName: null,
    });
    const recent = await app.inject({
      method: 'POST',
      url: `/public/radios/${radio.slug}/requests`,
      payload: { trackId: tracks[2].id, requestedBy: 'Outra Pessoa' },
    });
    expect(recent.statusCode).toBe(409);

    await setSettings({ requestsEnabled: false });
    const disabled = await app.inject({
      method: 'POST',
      url: `/public/radios/${radio.slug}/requests`,
      payload: { trackId: tracks[3].id, requestedBy: 'Alguém' },
    });
    expect(disabled.statusCode).toBe(403);

    await setSettings({ requestsEnabled: true, requestsRequireAuth: true, requestRecentBlockMinutes: 0 });
    const guest = await app.inject({
      method: 'POST',
      url: `/public/radios/${radio.slug}/requests`,
      payload: { trackId: tracks[3].id, requestedBy: 'Convidado' },
    });
    expect(guest.statusCode).toBe(401);
    await setSettings({ requestsRequireAuth: false });
  });

  it('com locutor ao vivo o pedido fica pendente; aceitar mete na fila, recusar fecha', async () => {
    const { app, store, radio, tracks, ownerToken, pusher } = world;
    await store.updateRadio(radio.id, { isLive: true, liveDjName: 'Locutor Teste' });
    const res = await app.inject({
      method: 'POST',
      url: `/public/radios/${radio.slug}/requests`,
      payload: { trackId: tracks[3].id, requestedBy: 'Ouvinte Live' },
    });
    expect(res.statusCode).toBe(201);
    const request = JSON.parse(res.body).request;
    expect(request.status).toBe('pending');
    const pushesBefore = pusher.pushes.length;

    await store.updateRadio(radio.id, { isLive: false, liveDjName: null });
    const accept = await app.inject({
      method: 'POST',
      url: `/radios/${radio.id}/requests/${request.id}/accept`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {},
    });
    expect(JSON.parse(accept.body).request.status).toBe('queued');
    expect(pusher.pushes.length).toBeGreaterThan(pushesBefore);

    const reject = await app.inject({
      method: 'POST',
      url: `/radios/${radio.id}/requests/${request.id}/reject`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: {},
    });
    expect(JSON.parse(reject.body).request.status).toBe('rejected');
  });

  it('script tem fila de pedidos + telnet local; playlist põe pedidos em fila à frente', async () => {
    const { orchestrator, store, radio, tracks, dataDir } = world;
    const dir = join(dataDir, 'radios', radio.slug);
    const script = await readFile(join(dir, 'autodj.liq'), 'utf8');
    expect(script).toContain('request.queue(id="pedidos")');
    expect(script).toContain('settings.server.telnet.bind_addr.set("127.0.0.1")');
    expect(script).toContain('sr_request_id');

    const queued = await store.createRequest({
      radioId: radio.id,
      trackId: tracks[1].id,
      trackTitle: tracks[1].title,
      trackArtist: tracks[1].artist,
      requestedBy: 'Fallback',
      requestedByUserId: null,
      requesterKey: 'teste',
      dedication: null,
      status: 'queued',
    });
    const fresh = await store.findRadioById(radio.id);
    await orchestrator.syncRadio(fresh!);
    const playlist = await readFile(join(dir, 'playlist.m3u'), 'utf8');
    const firstEntry = playlist.split('\n').find((l) => l.startsWith('annotate:'));
    // Pedidos em fila vão à frente da rotação (o mais antigo primeiro).
    expect(firstEntry).toContain('sr_request_id=');
    expect(playlist).toContain(`sr_request_id="${queued.id}"`);
  });
});

/* ---------- PWA e definições ---------- */

describe('PWA e definições', () => {
  it('manifest por rádio com nome/cores/ícone', async () => {
    const res = await world.app.inject({
      method: 'GET',
      url: `/public/radios/${world.radio.slug}/manifest.webmanifest`,
    });
    expect(res.statusCode).toBe(200);
    const manifest = JSON.parse(res.body);
    expect(manifest.name).toBe('Rádio Fase34');
    expect(manifest.start_url).toBe(`/radio/${world.radio.slug}`);
    expect(manifest.display).toBe('standalone');
    expect(manifest.icons.length).toBeGreaterThan(0);
  });

  it('dono atualiza definições de chat/pedidos; estranho não', async () => {
    const { app, radio, ownerToken } = world;
    const ok = await app.inject({
      method: 'PATCH',
      url: `/radios/${radio.id}/settings`,
      headers: { authorization: `Bearer ${ownerToken}` },
      payload: { chatAnnounceNowPlaying: true, chatWordFilter: ['spam', 'ofensa'] },
    });
    expect(ok.statusCode).toBe(200);
    expect(JSON.parse(ok.body).settings.chatAnnounceNowPlaying).toBe(true);
    expect(JSON.parse(ok.body).settings.chatWordFilter).toEqual(['spam', 'ofensa']);
    const noAuth = await app.inject({
      method: 'PATCH',
      url: `/radios/${radio.id}/settings`,
      payload: { chatEnabled: false },
    });
    expect(noAuth.statusCode).toBe(401);
  });
});
