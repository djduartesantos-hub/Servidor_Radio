import { beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { hashPassword } from '../src/auth.js';
import { loadConfig } from '../src/config.js';
import { seed } from '../src/seed.js';
import { MemoryStore } from '../src/store.js';
import { generateIcecastConfig, generateLiquidsoapScript } from '../src/streaming.js';
import type { Radio } from '@servidor-radio/shared';

const config = loadConfig({ JWT_SECRET: 'test-secret', SEED_DEMO: 'true' } as NodeJS.ProcessEnv);
const store = new MemoryStore();
let app: Awaited<ReturnType<typeof buildApp>>;
let adminToken: string;
let clienteToken: string;

beforeAll(async () => {
  await seed(config, store);
  // Cliente com plano pequeno para testar quotas.
  await store.createUser({
    email: 'cliente@exemplo.pt',
    name: 'Cliente',
    passwordHash: hashPassword('password123'),
    role: 'cliente',
    maxRadios: 1,
    maxListenersPerRadio: 50,
    maxBitrateKbps: 128,
    maxDiskMb: 512,
  });
  app = await buildApp(config, store);
  const login = async (email: string, password: string) => {
    const res = await app.inject({ method: 'POST', url: '/auth/login', payload: { email, password } });
    return JSON.parse(res.body).token as string;
  };
  adminToken = await login(config.adminEmail, config.adminPassword);
  clienteToken = await login('cliente@exemplo.pt', 'password123');
});

describe('saúde e autenticação', () => {
  it('health check responde ok', async () => {
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).status).toBe('ok');
  });

  it('login com password errada é recusado', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email: config.adminEmail, password: 'errada123' },
    });
    expect(res.statusCode).toBe(401);
  });

  it('registo cria ouvinte e /auth/me devolve o utilizador', async () => {
    const reg = await app.inject({
      method: 'POST',
      url: '/auth/register',
      payload: { email: 'ouvinte@exemplo.pt', password: 'password123', name: 'Ouvinte' },
    });
    expect(reg.statusCode).toBe(201);
    const { token, user } = JSON.parse(reg.body);
    expect(user.role).toBe('ouvinte');
    const me = await app.inject({
      method: 'GET',
      url: '/auth/me',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(JSON.parse(me.body).user.email).toBe('ouvinte@exemplo.pt');
  });

  it('sem token, /radios é recusado', async () => {
    const res = await app.inject({ method: 'GET', url: '/radios' });
    expect(res.statusCode).toBe(401);
  });
});

describe('rádios e quotas', () => {
  it('admin cria rádio e ela aparece na lista', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/radios',
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { slug: 'radio-sol', name: 'Rádio Sol', maxListeners: 200, bitrateKbps: 192 },
    });
    expect(res.statusCode).toBe(201);
    expect(JSON.parse(res.body).radio.mount).toBe('/radio-sol');
  });

  it('slug duplicado e slug reservado são recusados', async () => {
    const dup = await app.inject({
      method: 'POST',
      url: '/radios',
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { slug: 'radio-sol', name: 'Outra' },
    });
    expect(dup.statusCode).toBe(409);
    const reserved = await app.inject({
      method: 'POST',
      url: '/radios',
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { slug: 'admin', name: 'Admin' },
    });
    expect(reserved.statusCode).toBe(400);
  });

  it('cliente não passa das quotas do plano', async () => {
    const tooManyListeners = await app.inject({
      method: 'POST',
      url: '/radios',
      headers: { authorization: `Bearer ${clienteToken}` },
      payload: { slug: 'radio-cliente', name: 'Rádio Cliente', maxListeners: 500 },
    });
    expect(tooManyListeners.statusCode).toBe(403);

    const ok = await app.inject({
      method: 'POST',
      url: '/radios',
      headers: { authorization: `Bearer ${clienteToken}` },
      payload: { slug: 'radio-cliente', name: 'Rádio Cliente', maxListeners: 50, bitrateKbps: 128, diskQuotaMb: 512 },
    });
    expect(ok.statusCode).toBe(201);

    const second = await app.inject({
      method: 'POST',
      url: '/radios',
      headers: { authorization: `Bearer ${clienteToken}` },
      payload: { slug: 'radio-cliente-2', name: 'Segunda', maxListeners: 10, diskQuotaMb: 256 },
    });
    expect(second.statusCode).toBe(403); // maxRadios = 1
  });

  it('ouvinte não pode criar rádios', async () => {
    const reg = await app.inject({
      method: 'POST',
      url: '/auth/register',
      payload: { email: 'outro@exemplo.pt', password: 'password123' },
    });
    const { token } = JSON.parse(reg.body);
    const res = await app.inject({
      method: 'POST',
      url: '/radios',
      headers: { authorization: `Bearer ${token}` },
      payload: { slug: 'radio-ouvinte', name: 'Não pode' },
    });
    expect(res.statusCode).toBe(403);
  });
});

describe('público: a tocar agora, pedidos e chat', () => {
  it('now-playing da rádio demo devolve AutoDJ e streamUrl', async () => {
    const res = await app.inject({ method: 'GET', url: '/public/radios/radio-demo/now-playing' });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.mode).toBe('autodj');
    expect(body.streamUrl).toContain('/radio-demo');
    expect(body.radio.name).toBe('Rádio Demo');
  });

  it('modelo da página pública guarda, aparece no now-playing e inválido é 400', async () => {
    const list = await app.inject({
      method: 'GET',
      url: '/radios',
      headers: { authorization: `Bearer ${adminToken}` },
    });
    const demo = JSON.parse(list.body).radios.find((r: { slug: string }) => r.slug === 'radio-demo');
    expect(demo.settings.pageTemplate).toBe('imersivo');

    const patch = await app.inject({
      method: 'PATCH',
      url: `/radios/${demo.id}`,
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { settings: { pageTemplate: 'neon' } },
    });
    expect(patch.statusCode).toBe(200);
    expect(JSON.parse(patch.body).radio.settings.pageTemplate).toBe('neon');

    const now = await app.inject({ method: 'GET', url: '/public/radios/radio-demo/now-playing' });
    expect(JSON.parse(now.body).pageTemplate).toBe('neon');

    // Modelos novos (pop/dance/noticias) também guardam e aparecem no público.
    for (const template of ['pop', 'dance', 'noticias']) {
      const res = await app.inject({
        method: 'PATCH',
        url: `/radios/${demo.id}`,
        headers: { authorization: `Bearer ${adminToken}` },
        payload: { settings: { pageTemplate: template } },
      });
      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body).radio.settings.pageTemplate).toBe(template);
      const pub = await app.inject({ method: 'GET', url: '/public/radios/radio-demo/now-playing' });
      expect(JSON.parse(pub.body).pageTemplate).toBe(template);
    }

    const invalid = await app.inject({
      method: 'PATCH',
      url: `/radios/${demo.id}`,
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { settings: { pageTemplate: 'retro' } },
    });
    expect(invalid.statusCode).toBe(400);

    // Repõe o modelo por omissão para os restantes testes.
    await app.inject({
      method: 'PATCH',
      url: `/radios/${demo.id}`,
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { settings: { pageTemplate: 'imersivo' } },
    });
  });

  it('top-tracks agrega o histórico real, ordena e resolve capa da biblioteca', async () => {
    const demo = await store.findRadioBySlug('radio-demo');
    expect(demo).not.toBeNull();
    const radioId = demo!.id;
    // Faixa na biblioteca com capa, mas histórico sem capa: capa vem da biblioteca.
    await store.createTrack({
      radioId,
      title: 'Tema Um',
      artist: 'Artista A',
      album: null,
      coverUrl: '/public/radios/radio-demo/covers/tema-um',
      coverPath: null,
      filePath: 'tema-um.mp3',
      originalFilename: null,
      durationSeconds: 180,
      sizeBytes: 0,
      bitrateKbps: null,
      format: null,
      contentHash: null,
    });
    const play = (title: string, artist: string, coverUrl: string | null = null) =>
      store.addPlayHistory({ radioId, title, artist, coverUrl, wasLive: false, djName: null });
    await play('Tema Um', 'Artista A');
    await play('tema um', 'artista a');
    await play('Tema Um', 'Artista A');
    await play('Tema Dois &amp; Companhia', 'Artista B', 'https://exemplo.pt/capa.jpg');
    await play('Tema Dois & Companhia', 'Artista B');
    await play('Tema Três', 'Desconhecido');

    const res = await app.inject({ method: 'GET', url: '/public/radios/radio-demo/top-tracks' });
    expect(res.statusCode).toBe(200);
    const { topTracks } = JSON.parse(res.body);
    expect(topTracks[0]).toMatchObject({
      title: 'Tema Um',
      artist: 'Artista A',
      plays: 3,
      coverUrl: '/public/radios/radio-demo/covers/tema-um',
    });
    expect(topTracks[1]).toMatchObject({
      title: 'Tema Dois & Companhia',
      artist: 'Artista B',
      plays: 2,
      coverUrl: 'https://exemplo.pt/capa.jpg',
    });
    expect(topTracks[2]).toMatchObject({ title: 'Tema Três', artist: '', plays: 1, coverUrl: null });
    expect(topTracks.length).toBeLessThanOrEqual(5);

    const missing = await app.inject({ method: 'GET', url: '/public/radios/nao-existe/top-tracks' });
    expect(missing.statusCode).toBe(404);
  });

  it('rádio inexistente devolve 404', async () => {
    const res = await app.inject({ method: 'GET', url: '/public/radios/nao-existe/now-playing' });
    expect(res.statusCode).toBe(404);
  });

  it('pedido musical e mensagem de chat são aceites', async () => {
    const req = await app.inject({
      method: 'POST',
      url: '/public/radios/radio-demo/requests',
      payload: { requestedBy: 'Maria', dedication: 'Para o João' },
    });
    expect(req.statusCode).toBe(201);
    const chat = await app.inject({
      method: 'POST',
      url: '/public/radios/radio-demo/chat',
      payload: { authorName: 'Maria', body: 'Olá a todos!' },
    });
    expect(chat.statusCode).toBe(201);
    const list = await app.inject({ method: 'GET', url: '/public/radios/radio-demo/chat' });
    expect(JSON.parse(list.body).messages).toHaveLength(1);
  });
});

describe('geradores de streaming', () => {
  const radio = {
    id: '1',
    ownerId: '2',
    slug: 'radio-sol',
    name: 'Rádio Sol',
    description: 'Só hits',
    logoUrl: null,
    accentColor: '#1db954',
    status: 'active',
    maxListeners: 200,
    bitrateKbps: 192,
    diskQuotaMb: 1024,
    mount: '/radio-sol',
    harborPort: 8001,
    streamEnabled: true,
    isLive: false,
    liveDjName: null,
    currentTitle: null,
    currentArtist: null,
    currentCoverUrl: null,
    listeners: 0,
    createdAt: '',
    updatedAt: '',
  } satisfies Radio;

  it('config Icecast inclui mount e limite de ouvintes da rádio', () => {
    const xml = generateIcecastConfig([radio], {
      hostname: 'radio.exemplo.pt',
      port: 8000,
      sourcePassword: 's',
      adminPassword: 'a',
      relayPassword: 'r',
      maxClients: 1000,
    });
    expect(xml).toContain('<mount-name>/radio-sol</mount-name>');
    expect(xml).toContain('<max-listeners>200</max-listeners>');
  });

  it('script Liquidsoap tem AutoDJ, harbor ao vivo e fallback', () => {
    const script = generateLiquidsoapScript(radio, {
      icecastHost: 'icecast',
      icecastPort: 8000,
      sourcePassword: 's',
      harborPort: 8001,
      harborPassword: 'dj-secret',
      mediaDir: '/media/radio-sol',
      playlistFile: '/media/radio-sol/playlist.m3u',
    });
    expect(script).toContain('input.harbor');
    expect(script).toContain('fallback');
    expect(script).toContain('mount="/radio-sol"');
    expect(script).toContain('bitrate=192');
  });

  it('script Liquidsoap usa só sintaxe 2.x (auditoria completa)', () => {
    const script = generateLiquidsoapScript(radio, {
      icecastHost: 'icecast',
      icecastPort: 8000,
      sourcePassword: 's',
      harborPort: 8001,
      harborPassword: 'dj-secret',
      mediaDir: '/media/radio-sol',
      playlistFile: '/media/radio-sol/playlist.m3u',
      metadataWebhook: { url: 'http://localhost:3333/internal/metadata', token: 't' },
      requestTelnetPort: 1234,
    });
    // Settings 2.x: .set(), nunca :=
    expect(script).toContain('settings.log.level.set(3)');
    expect(script).toContain('settings.harbor.bind_addrs.set(["0.0.0.0"])');
    expect(script).toContain('settings.server.telnet.set(true)');
    expect(script).toContain('settings.server.telnet.bind_addr.set("127.0.0.1")');
    expect(script).toContain('settings.server.telnet.port.set(1234)');
    expect(script).not.toMatch(/settings\.[a-z._]+ :=/);
    // Auth/http/string na forma 2.x
    expect(script).toContain('def sr_dj_auth(params)');
    expect(script).toContain('body.status_code == 200');
    expect(script).toContain('string.contains(substring=');
    // Operadores e parâmetros 2.x
    expect(script).toContain('playlist(');
    expect(script).toContain('mode="normal"');
    expect(script).toContain('reload_mode="watch"');
    expect(script).toContain('crossfade(duration=2.0, fade_out=2.0, fade_in=1.0, autodj)');
    expect(script).not.toContain('start_next');
    expect(script).toContain('normalize(target=-14.0, autodj)');
    expect(script).toContain('request.queue(id="pedidos")');
    expect(script).toContain('fallback(track_sensitive=true, [pedidos, autodj])');
    expect(script).toContain('fallback(track_sensitive=false, [live, autodj, blank(duration=5.0)])');
    expect(script).toContain('mksafe(radio)');
    expect(script).toContain('source.on_metadata(radio, fun (m)');
    expect(script).toContain('%mp3(bitrate=192, samplerate=44100, stereo=true)');
    expect(script).toContain('genre="Radio"');
    // Webhooks: json.stringify de registo (objeto), nunca json_of (deprecated)
    expect(script).toContain('data=json.stringify({slug=');
    expect(script).not.toContain('json_of');
    // Skip: saída com id para o comando telnet "saida.skip"
    expect(script).toContain('id="saida"');
  });

  it('URL pública do stream atrás de proxy perde a porta interna', () => {
    const viaProxy = loadConfig({
      STREAM_PUBLIC_BASE_URL: 'http://api-abc.1.2.3.4.sslip.io:8000/',
      STREAM_PUBLIC_VIA_PROXY: 'true',
      ICECAST_HOSTNAME: 'api-abc.1.2.3.4.sslip.io:8000',
    } as NodeJS.ProcessEnv);
    expect(viaProxy.streamPublicBaseUrl).toBe('http://api-abc.1.2.3.4.sslip.io');
    expect(viaProxy.icecast.hostname).toBe('api-abc.1.2.3.4.sslip.io');
    const direct = loadConfig({
      STREAM_PUBLIC_BASE_URL: 'http://localhost:8000',
    } as NodeJS.ProcessEnv);
    expect(direct.streamPublicBaseUrl).toBe('http://localhost:8000');
  });
});
