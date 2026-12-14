import { mkdtemp, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import type { PlaylistTrackEntry, Radio, Track } from '@servidor-radio/shared';
import { buildApp } from '../src/app.js';
import { hashPassword } from '../src/auth.js';
import { loadConfig, type Config } from '../src/config.js';
import {
  buildRotationQueue,
  isWithinSchedule,
  parseAudioMetadata,
  seededRng,
} from '../src/library.js';
import {
  Orchestrator,
  type ProcessExecutor,
  type ProcessHandle,
  type Scheduler,
} from '../src/orchestrator.js';
import { MemoryStore } from '../src/store.js';

/* ---------- MP3 de teste gerado por código (tags ID3 + capa JPEG) ---------- */

function id3Frame(id: string, payload: Buffer): Buffer {
  const header = Buffer.alloc(10);
  header.write(id, 0, 'ascii');
  header.writeUInt32BE(payload.length, 4);
  return Buffer.concat([header, payload]);
}
const textFrame = (id: string, value: string) =>
  id3Frame(id, Buffer.concat([Buffer.from([3]), Buffer.from(value, 'utf8')]));

const TINY_JPEG = Buffer.from(
  '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////2wBDAf//////////////////////////////////////////////////////////////////////////////////////wAARCAAQABADAREAAhEBAxEB/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/xAAUAQAAAAAAAAAAAAAAAAAAAAA/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAwDAQACEQMRAD8AvwH/2Q==',
  'base64',
);

function makeMp3(title = 'Mare Alta', artist = 'Os Testes'): Buffer {
  const apic = id3Frame(
    'APIC',
    Buffer.concat([
      Buffer.from([3]),
      Buffer.from('image/jpeg\0', 'ascii'),
      Buffer.from([3, 0]),
      TINY_JPEG,
    ]),
  );
  const frames = Buffer.concat([
    textFrame('TIT2', title),
    textFrame('TPE1', artist),
    textFrame('TALB', 'Album Um'),
    apic,
  ]);
  const header = Buffer.alloc(10);
  header.write('ID3', 0, 'ascii');
  header[3] = 3;
  header[6] = (frames.length >> 21) & 0x7f;
  header[7] = (frames.length >> 14) & 0x7f;
  header[8] = (frames.length >> 7) & 0x7f;
  header[9] = frames.length & 0x7f;
  const audio = Buffer.alloc(417 * 20);
  for (let i = 0; i < 20; i++) {
    audio[i * 417] = 0xff;
    audio[i * 417 + 1] = 0xfb;
    audio[i * 417 + 2] = 0x90;
  }
  return Buffer.concat([header, frames, audio]);
}

function multipartPayload(files: { filename: string; content: Buffer; contentType?: string }[]) {
  const boundary = '----servidor-radio-test-boundary';
  const parts: Buffer[] = [];
  for (const file of files) {
    parts.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="${file.filename}"\r\n` +
          `Content-Type: ${file.contentType ?? 'audio/mpeg'}\r\n\r\n`,
      ),
      file.content,
      Buffer.from('\r\n'),
    );
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return {
    payload: Buffer.concat(parts),
    headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
  };
}

/* ---------- fakes do orquestrador ---------- */

class FakeHandle implements ProcessHandle {
  pid = 4242;
  kill() {}
  onExit() {}
  onError() {}
  onOutput() {}
}
const fakeExecutor: ProcessExecutor = { spawn: () => new FakeHandle() };
const fakeScheduler: Scheduler = {
  setTimeout: () => 0,
  clearTimeout: () => undefined,
  setInterval: () => 0,
  clearInterval: () => undefined,
};

/* ---------- mundo de teste ---------- */

let config: Config;
let store: MemoryStore;
let app: Awaited<ReturnType<typeof buildApp>>;
let orchestrator: Orchestrator;
let dataDir: string;
let ownerToken: string;
let strangerToken: string;
let radio: Radio;
let tinyRadio: Radio;

const auth = (token: string) => ({ authorization: `Bearer ${token}` });

beforeAll(async () => {
  dataDir = await mkdtemp(join(tmpdir(), 'servidor-radio-fase2-'));
  config = loadConfig({
    JWT_SECRET: 'test-secret',
    INTERNAL_TOKEN: 'test-internal-token',
    STREAM_DATA_DIR: dataDir,
  } as NodeJS.ProcessEnv);
  store = new MemoryStore();
  const owner = await store.createUser({
    email: 'dono@exemplo.pt',
    name: 'Dono',
    passwordHash: hashPassword('password123'),
    role: 'cliente',
    maxRadios: 5,
    maxListenersPerRadio: 1000,
    maxBitrateKbps: 320,
    maxDiskMb: 10240,
  });
  await store.createUser({
    email: 'estranho@exemplo.pt',
    name: 'Estranho',
    passwordHash: hashPassword('password123'),
    role: 'cliente',
    maxRadios: 5,
    maxListenersPerRadio: 1000,
    maxBitrateKbps: 320,
    maxDiskMb: 10240,
  });
  const baseRadio = {
    ownerId: owner.id,
    description: 'Teste',
    logoUrl: null,
    accentColor: '#1db954',
    status: 'active' as const,
    maxListeners: 100,
    bitrateKbps: 128,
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
  };
  radio = await store.createRadio({
    ...baseRadio,
    slug: 'radio-fase2',
    name: 'Rádio Fase 2',
    diskQuotaMb: 1024,
    mount: '/radio-fase2',
  });
  tinyRadio = await store.createRadio({
    ...baseRadio,
    slug: 'radio-mini',
    name: 'Rádio Mini',
    diskQuotaMb: 0.001, // ~1 KB: qualquer upload passa da quota
    mount: '/radio-mini',
  });
  orchestrator = new Orchestrator(config, store, {
    executor: fakeExecutor,
    scheduler: fakeScheduler,
    logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
    fetchIcecastStatus: async () => ({ icestats: { source: [] } }),
  });
  app = await buildApp(config, store, orchestrator);
  const login = async (email: string) => {
    const res = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email, password: 'password123' },
    });
    return JSON.parse(res.body).token as string;
  };
  ownerToken = await login('dono@exemplo.pt');
  strangerToken = await login('estranho@exemplo.pt');
});

const upload = (radioId: string, token: string, files: Parameters<typeof multipartPayload>[0]) => {
  const { payload, headers } = multipartPayload(files);
  return app.inject({
    method: 'POST',
    url: `/radios/${radioId}/tracks/upload`,
    headers: { ...auth(token), ...headers },
    payload,
  });
};

/* ---------- biblioteca ---------- */

describe('biblioteca: upload, tags, capas, duplicados, quota', () => {
  it('parsing extrai artista/título/álbum/duração/bitrate/capa', async () => {
    const parsed = await parseAudioMetadata(makeMp3(), 'x.mp3', '.mp3');
    expect(parsed.title).toBe('Mare Alta');
    expect(parsed.artist).toBe('Os Testes');
    expect(parsed.album).toBe('Album Um');
    expect(parsed.durationSeconds).toBeGreaterThan(0);
    expect(parsed.bitrateKbps).toBe(128);
    expect(parsed.cover?.mime).toBe('image/jpeg');
  });

  it('upload válido guarda ficheiro+capa isolados e devolve tags', async () => {
    const res = await upload(radio.id, ownerToken, [
      { filename: 'mare-alta.mp3', content: makeMp3() },
    ]);
    expect(res.statusCode).toBe(201);
    const body = JSON.parse(res.body);
    expect(body.errors).toEqual([]);
    const track = body.tracks[0];
    expect(track.artist).toBe('Os Testes');
    expect(track.title).toBe('Mare Alta');
    expect(track.coverUrl).toContain(`/public/radios/radio-fase2/covers/${track.id}`);
    expect(track.isDuplicate).toBe(false);
    expect(body.usage.usedBytes).toBeGreaterThan(0);
    // Ficheiro dentro da pasta da rádio, nome gerado (não o do utilizador)
    expect(track.filePath).not.toContain('mare-alta');
    await stat(join(dataDir, 'radios', 'radio-fase2', 'media', track.filePath));
    // Capa servida publicamente
    const cover = await app.inject({ method: 'GET', url: track.coverUrl });
    expect(cover.statusCode).toBe(200);
    expect(cover.headers['content-type']).toContain('image/jpeg');
  });

  it('segundo upload igual é assinalado como duplicado', async () => {
    const res = await upload(radio.id, ownerToken, [
      { filename: 'copia.mp3', content: makeMp3() },
    ]);
    const track = JSON.parse(res.body).tracks[0];
    expect(track.isDuplicate).toBe(true);
    expect(track.duplicateOf).toBeTruthy();
    const list = await app.inject({
      method: 'GET',
      url: `/radios/${radio.id}/tracks?q=mare&sort=artist`,
      headers: auth(ownerToken),
    });
    const tracks = JSON.parse(list.body).tracks;
    expect(tracks).toHaveLength(2);
    expect(tracks.filter((t: { isDuplicate: boolean }) => t.isDuplicate)).toHaveLength(1);
  });

  it('formato inválido e conteúdo disfarçado são recusados', async () => {
    const exe = await upload(radio.id, ownerToken, [
      { filename: 'virus.exe', content: Buffer.from('MZ1234567890') },
    ]);
    expect(exe.statusCode).toBe(400);
    expect(JSON.parse(exe.body).errors[0].error).toContain('formato não suportado');

    const fake = await upload(radio.id, ownerToken, [
      { filename: 'falso.mp3', content: Buffer.from('isto nao e audio nenhum....') },
    ]);
    expect(fake.statusCode).toBe(400);
    expect(JSON.parse(fake.body).errors[0].error).toContain('não corresponde');
  });

  it('path traversal no nome não escapa da pasta da rádio', async () => {
    const res = await upload(radio.id, ownerToken, [
      { filename: '../../evil.mp3', content: makeMp3('Outra', 'Alguem') },
    ]);
    expect(res.statusCode).toBe(201);
    const track = JSON.parse(res.body).tracks[0];
    expect(track.originalFilename).toBe('evil.mp3');
    expect(track.filePath).not.toContain('..');
    await stat(join(dataDir, 'radios', 'radio-fase2', 'media', track.filePath));
    await expect(stat(join(dataDir, 'evil.mp3'))).rejects.toThrow();
  });

  it('quota de disco excedida devolve 413 e não guarda', async () => {
    const res = await upload(tinyRadio.id, ownerToken, [
      { filename: 'grande.mp3', content: makeMp3() },
    ]);
    expect(res.statusCode).toBe(413);
    expect(JSON.parse(res.body).errors[0].error).toContain('quota');
    expect(await store.listTracks(tinyRadio.id)).toHaveLength(0);
  });

  it('outro cliente não mexe na biblioteca (403)', async () => {
    const list = await app.inject({
      method: 'GET',
      url: `/radios/${radio.id}/tracks`,
      headers: auth(strangerToken),
    });
    expect(list.statusCode).toBe(403);
    const up = await upload(radio.id, strangerToken, [
      { filename: 'x.mp3', content: makeMp3() },
    ]);
    expect(up.statusCode).toBe(403);
    const playlists = await app.inject({
      method: 'GET',
      url: `/radios/${radio.id}/playlists`,
      headers: auth(strangerToken),
    });
    expect(playlists.statusCode).toBe(403);
    const djs = await app.inject({
      method: 'GET',
      url: `/radios/${radio.id}/djs`,
      headers: auth(strangerToken),
    });
    expect(djs.statusCode).toBe(403);
  });

  it('editar tags e apagar faixa remove ficheiro e referências', async () => {
    const tracks = await store.listTracks(radio.id);
    const target = tracks.find((t) => t.title === 'Outra')!;
    const patch = await app.inject({
      method: 'PATCH',
      url: `/radios/${radio.id}/tracks/${target.id}`,
      headers: auth(ownerToken),
      payload: { title: 'Outra Editada', artist: 'Alguem Novo' },
    });
    expect(JSON.parse(patch.body).track.title).toBe('Outra Editada');

    const file = join(dataDir, 'radios', 'radio-fase2', 'media', target.filePath);
    const del = await app.inject({
      method: 'DELETE',
      url: `/radios/${radio.id}/tracks/${target.id}`,
      headers: auth(ownerToken),
    });
    expect(del.statusCode).toBe(204);
    await expect(stat(file)).rejects.toThrow();
    expect(await store.findTrackById(target.id)).toBeNull();
  });
});

/* ---------- playlists e rotação ---------- */

const fakeTrack = (id: string, artist: string): Track => ({
  id,
  radioId: 'r',
  title: `Tema ${id}`,
  artist,
  album: null,
  coverUrl: null,
  coverPath: null,
  filePath: `${id}.mp3`,
  originalFilename: null,
  durationSeconds: 180,
  sizeBytes: 1000,
  bitrateKbps: 128,
  format: 'MP3',
  contentHash: null,
  createdAt: '',
});

describe('rotação do AutoDJ', () => {
  it('shuffle respeita separação de artista e de faixa', () => {
    const entries: PlaylistTrackEntry[] = [
      { track: fakeTrack('1', 'A'), position: 0, weight: 1 },
      { track: fakeTrack('2', 'A'), position: 1, weight: 1 },
      { track: fakeTrack('3', 'B'), position: 2, weight: 1 },
      { track: fakeTrack('4', 'C'), position: 3, weight: 1 },
      { track: fakeTrack('5', 'D'), position: 4, weight: 1 },
    ];
    const queue = buildRotationQueue(
      entries,
      {
        mode: 'shuffle',
        weighted: false,
        artistSeparationTracks: 2,
        trackSeparationTracks: 3,
        jingleEveryTracks: 0,
        jinglePlaylistId: null,
      },
      [],
      seededRng('teste'),
    );
    expect(queue.length).toBe(15);
    for (let i = 0; i < queue.length; i++) {
      for (let j = Math.max(0, i - 2); j < i; j++) {
        expect(queue[j].artist).not.toBe(queue[i].artist);
      }
      for (let j = Math.max(0, i - 3); j < i; j++) {
        expect(queue[j].id).not.toBe(queue[i].id);
      }
    }
  });

  it('pesos fazem a faixa pesada tocar mais; jingles entram a cada N', () => {
    const entries: PlaylistTrackEntry[] = [
      { track: fakeTrack('pesada', 'A'), position: 0, weight: 20 },
      { track: fakeTrack('leve1', 'B'), position: 1, weight: 1 },
      { track: fakeTrack('leve2', 'C'), position: 2, weight: 1 },
      { track: fakeTrack('leve3', 'D'), position: 3, weight: 1 },
    ];
    const queue = buildRotationQueue(
      entries,
      {
        mode: 'shuffle',
        weighted: true,
        artistSeparationTracks: 0,
        trackSeparationTracks: 0,
        jingleEveryTracks: 2,
        jinglePlaylistId: 'jingles',
      },
      [fakeTrack('jingle1', 'Rádio')],
      seededRng('pesos'),
    );
    const heavy = queue.filter((t) => t.id === 'pesada').length;
    const light = queue.filter((t) => t.id === 'leve1').length;
    expect(heavy).toBeGreaterThan(light);
    // Jingle depois de cada 2 músicas
    expect(queue[2].id).toBe('jingle1');
    expect(queue[5].id).toBe('jingle1');
  });

  it('CRUD de playlists reflete-se na playlist.m3u do orquestrador', async () => {
    const tracks = await store.listTracks(radio.id);
    expect(tracks.length).toBeGreaterThanOrEqual(2);

    const create = async (payload: Record<string, unknown>) => {
      const res = await app.inject({
        method: 'POST',
        url: `/radios/${radio.id}/playlists`,
        headers: auth(ownerToken),
        payload,
      });
      expect(res.statusCode).toBe(201);
      return JSON.parse(res.body).playlist;
    };
    const jingles = await create({ name: 'Jingles', isJingles: true });
    const main = await create({
      name: 'Rotação',
      isDefault: true,
      rotation: {
        mode: 'sequential',
        weighted: false,
        artistSeparationTracks: 0,
        trackSeparationTracks: 0,
        jingleEveryTracks: 1,
        jinglePlaylistId: jingles.id,
      },
    });

    const put = (playlistId: string, ids: string[]) =>
      app.inject({
        method: 'PUT',
        url: `/radios/${radio.id}/playlists/${playlistId}/tracks`,
        headers: auth(ownerToken),
        payload: { tracks: ids.map((trackId) => ({ trackId, weight: 1 })) },
      });
    expect((await put(jingles.id, [tracks[0].id])).statusCode).toBe(200);
    expect((await put(main.id, tracks.map((t) => t.id))).statusCode).toBe(200);

    // Reordenar: inverter a ordem e confirmar posições
    const reversed = [...tracks].reverse();
    const res = await put(main.id, reversed.map((t) => t.id));
    const entries = JSON.parse(res.body).playlist.tracks;
    expect(entries[0].track.id).toBe(reversed[0].id);
    expect(entries[0].position).toBe(0);

    // A fila gerada tem jingles intercalados (sequencial + jingle a cada 1)
    const m3u = await readFile(join(dataDir, 'radios', 'radio-fase2', 'playlist.m3u'), 'utf8');
    const annotateLines = m3u.split('\n').filter((l) => l.startsWith('annotate:'));
    expect(annotateLines.length).toBeGreaterThan(tracks.length);
    expect(m3u).toContain('Mare Alta');
    // Script com autenticação de locutores via API
    const script = await readFile(join(dataDir, 'radios', 'radio-fase2', 'autodj.liq'), 'utf8');
    expect(script).toContain('/internal/dj-auth');
    expect(script).toContain('auth=sr_dj_auth');
    // Sintaxe Liquidsoap 2.x (Debian bookworm): auth recebe registo,
    // http.post devolve corpo com .status_code, contains com substring=.
    expect(script).toContain('def sr_dj_auth(params)');
    expect(script).toContain('body.status_code == 200');
    expect(script).toContain('string.contains(substring=');
    expect(script).not.toContain('let (status, _, body)');
  });
});

/* ---------- locutores ---------- */

describe('locutores: horários, autenticação harbor, histórico', () => {
  it('janela de horário no fuso da rádio, incluindo atravessar meia-noite', () => {
    // 2026-12-14 é segunda-feira; Lisboa no inverno = UTC
    const monday19 = new Date('2026-12-14T19:00:00Z');
    const monday21 = new Date('2026-12-14T21:00:00Z');
    const window = [{ dayOfWeek: 1, startTime: '18:00', endTime: '20:00' }];
    expect(isWithinSchedule(window, 'Europe/Lisbon', monday19)).toBe(true);
    expect(isWithinSchedule(window, 'Europe/Lisbon', monday21)).toBe(false);
    expect(isWithinSchedule([], 'Europe/Lisbon', monday21)).toBe(true);
    // Sexta 22:00–02:00 cobre sábado 01:00 (2026-12-19 é sábado)
    const overnight = [{ dayOfWeek: 5, startTime: '22:00', endTime: '02:00' }];
    expect(isWithinSchedule(overnight, 'Europe/Lisbon', new Date('2026-12-19T01:00:00Z'))).toBe(true);
    expect(isWithinSchedule(overnight, 'Europe/Lisbon', new Date('2026-12-19T03:00:00Z'))).toBe(false);
    // Verão: Lisboa = UTC+1, 18:00Z = 19:00 locais (segunda 2026-07-13)
    expect(isWithinSchedule(window, 'Europe/Lisbon', new Date('2026-07-13T18:00:00Z'))).toBe(true);
    expect(isWithinSchedule(window, 'Europe/Lisbon', new Date('2026-07-13T16:30:00Z'))).toBe(false);
  });

  const djAuth = (username: string, password: string) =>
    app.inject({
      method: 'POST',
      url: '/internal/dj-auth',
      headers: { 'x-internal-token': 'test-internal-token' },
      payload: { slug: 'radio-fase2', username, password },
    });

  it('credencial legada funciona sem locutores e deixa de funcionar com locutor ativo', async () => {
    const legacy = await djAuth('source', orchestrator.harborPassword('radio-fase2'));
    expect(JSON.parse(legacy.body).ok).toBe(true);

    const create = await app.inject({
      method: 'POST',
      url: `/radios/${radio.id}/djs`,
      headers: auth(ownerToken),
      payload: {
        username: 'dj-duarte',
        displayName: 'DJ Duarte',
        password: 'segredo123',
        schedules: [],
      },
    });
    expect(create.statusCode).toBe(201);
    const dj = JSON.parse(create.body).dj;
    expect(dj.passwordHash).toBeUndefined();
    expect(JSON.parse(create.body).connection.mount).toBe('/radio-fase2');

    expect(JSON.parse((await djAuth('source', orchestrator.harborPassword('radio-fase2'))).body).ok).toBe(false);
    expect(JSON.parse((await djAuth('dj-duarte', 'errada123')).body).ok).toBe(false);
    const ok = await djAuth('dj-duarte', 'segredo123');
    expect(JSON.parse(ok.body)).toEqual({ ok: true, displayName: 'DJ Duarte' });

    // Desativar bloqueia; repor password troca a credencial
    await app.inject({
      method: 'PATCH',
      url: `/radios/${radio.id}/djs/${dj.id}`,
      headers: auth(ownerToken),
      payload: { active: false },
    });
    expect(JSON.parse((await djAuth('dj-duarte', 'segredo123')).body).ok).toBe(false);
    await app.inject({
      method: 'PATCH',
      url: `/radios/${radio.id}/djs/${dj.id}`,
      headers: auth(ownerToken),
      payload: { active: true },
    });
    await app.inject({
      method: 'POST',
      url: `/radios/${radio.id}/djs/${dj.id}/reset-password`,
      headers: auth(ownerToken),
      payload: { password: 'nova-password-1' },
    });
    expect(JSON.parse((await djAuth('dj-duarte', 'segredo123')).body).ok).toBe(false);
    expect(JSON.parse((await djAuth('dj-duarte', 'nova-password-1')).body).ok).toBe(true);
  });

  it('fora do horário é recusado, salvo se a rádio permitir', async () => {
    // Janela só amanhã: hoje está sempre fora
    const tomorrow = (new Date().getDay() + 1) % 7;
    const create = await app.inject({
      method: 'POST',
      url: `/radios/${radio.id}/djs`,
      headers: auth(ownerToken),
      payload: {
        username: 'dj-noite',
        displayName: 'DJ Noite',
        password: 'segredo123',
        schedules: [{ dayOfWeek: tomorrow, startTime: '00:00', endTime: '23:59' }],
      },
    });
    expect(create.statusCode).toBe(201);
    const refused = await djAuth('dj-noite', 'segredo123');
    expect(refused.statusCode).toBe(403);
    expect(JSON.parse(refused.body).error).toContain('fora do horário');

    await app.inject({
      method: 'PATCH',
      url: `/radios/${radio.id}`,
      headers: auth(ownerToken),
      payload: { allowDjOutsideSchedule: true },
    });
    expect(JSON.parse((await djAuth('dj-noite', 'segredo123')).body).ok).toBe(true);
    await app.inject({
      method: 'PATCH',
      url: `/radios/${radio.id}`,
      headers: auth(ownerToken),
      payload: { allowDjOutsideSchedule: false },
    });
  });

  it('live-start/live-stop registam sessão e now-playing com o locutor', async () => {
    const hook = (payload: Record<string, unknown>) =>
      app.inject({
        method: 'POST',
        url: '/internal/metadata',
        headers: { 'x-internal-token': 'test-internal-token' },
        payload: { slug: 'radio-fase2', ...payload },
      });
    await hook({ event: 'live-start', djUsername: 'dj-duarte' });
    let fresh = await store.findRadioById(radio.id);
    expect(fresh?.isLive).toBe(true);
    expect(fresh?.liveDjName).toBe('DJ Duarte');

    await hook({ event: 'metadata', title: 'Mare Alta', artist: 'Os Testes' });
    fresh = await store.findRadioById(radio.id);
    // Capa vem da biblioteca
    expect(fresh?.currentCoverUrl).toContain('/covers/');

    await hook({ event: 'live-stop', djUsername: 'dj-duarte' });
    fresh = await store.findRadioById(radio.id);
    expect(fresh?.isLive).toBe(false);

    const list = await app.inject({
      method: 'GET',
      url: `/radios/${radio.id}/djs`,
      headers: auth(ownerToken),
    });
    const sessions = JSON.parse(list.body).sessions;
    expect(sessions).toHaveLength(1);
    expect(sessions[0].username).toBe('dj-duarte');
    expect(sessions[0].endedAt).toBeTruthy();
    expect(sessions[0].durationSeconds).toBeGreaterThanOrEqual(0);
  });
});
