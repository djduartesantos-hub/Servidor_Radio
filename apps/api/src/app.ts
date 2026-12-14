import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import { z } from 'zod';
import {
  BITRATE_OPTIONS,
  DEFAULT_ROTATION,
  RESERVED_SLUGS,
  type NowPlaying,
  type PlaylistWithTracks,
  type Radio,
} from '@servidor-radio/shared';
import { hashPassword, signToken, verifyPassword, verifyToken, type TokenPayload } from './auth.js';
import type { Config } from './config.js';
import { publicDj, publicUser, type Store, type UserRecord } from './store.js';
import { applyMetadata, type Orchestrator } from './orchestrator.js';
import {
  AUDIO_FORMATS,
  COVER_FORMATS,
  audioExtension,
  contentHash,
  isWithinSchedule,
  markDuplicates,
  parseAudioMetadata,
  safeOriginalFilename,
  sniffAudioFormat,
  sniffImageFormat,
} from './library.js';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, join, resolve, sep } from 'node:path';

declare module 'fastify' {
  interface FastifyRequest {
    auth?: TokenPayload;
  }
}

const credentialsSchema = z.object({
  email: z.string().email().max(254),
  password: z.string().min(8).max(200),
  name: z.string().min(2).max(80).optional(),
});

const radioSchema = z.object({
  slug: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]{1,48}[a-z0-9]$/, 'slug inválido (minúsculas, números e hífens)'),
  name: z.string().min(2).max(80),
  description: z.string().max(300).default(''),
  logoUrl: z.string().url().nullable().optional(),
  accentColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#1db954'),
  maxListeners: z.number().int().min(1).max(100000).default(100),
  bitrateKbps: z
    .number()
    .refine((v) => (BITRATE_OPTIONS as readonly number[]).includes(v), 'bitrate não suportado')
    .default(128),
  diskQuotaMb: z.number().int().min(50).max(1024000).default(1024),
  timezone: z.string().min(3).max(60).default('Europe/Lisbon'),
  allowDjOutsideSchedule: z.boolean().default(false),
});

const rotationSchema = z.object({
  mode: z.enum(['shuffle', 'sequential']).default(DEFAULT_ROTATION.mode),
  weighted: z.boolean().default(DEFAULT_ROTATION.weighted),
  artistSeparationTracks: z.number().int().min(0).max(100).default(DEFAULT_ROTATION.artistSeparationTracks),
  trackSeparationTracks: z.number().int().min(0).max(500).default(DEFAULT_ROTATION.trackSeparationTracks),
  jingleEveryTracks: z.number().int().min(0).max(100).default(DEFAULT_ROTATION.jingleEveryTracks),
  jinglePlaylistId: z.string().uuid().nullable().default(null),
});

const playlistSchema = z.object({
  name: z.string().min(1).max(80),
  isDefault: z.boolean().default(false),
  isJingles: z.boolean().default(false),
  rotation: rotationSchema.default(DEFAULT_ROTATION),
});

const scheduleWindowSchema = z.object({
  dayOfWeek: z.number().int().min(0).max(6),
  startTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'hora inválida (HH:MM)'),
  endTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'hora inválida (HH:MM)'),
});

const djSchema = z.object({
  username: z
    .string()
    .regex(/^[a-z0-9][a-z0-9._-]{2,31}$/, 'utilizador inválido (minúsculas, números, . _ -)'),
  displayName: z.string().min(2).max(80),
  password: z.string().min(8).max(200),
  active: z.boolean().default(true),
  schedules: z.array(scheduleWindowSchema).max(28).default([]),
});

const trackSchema = z.object({
  title: z.string().min(1).max(200),
  artist: z.string().min(1).max(200),
  album: z.string().max(200).nullable().optional(),
  coverUrl: z.string().url().nullable().optional(),
  filePath: z.string().min(1).max(500),
  durationSeconds: z.number().int().positive().nullable().optional(),
});

function fail(reply: FastifyReply, status: number, error: string) {
  return reply.code(status).send({ error });
}

export async function buildApp(
  config: Config,
  store: Store,
  orchestrator: Orchestrator | null = null,
): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });
  await app.register(cors, { origin: true });
  await app.register(multipart, {
    limits: {
      fileSize: Math.max(config.uploads.maxFileMb, config.uploads.maxCoverMb) * 1024 * 1024,
      files: config.uploads.maxFiles,
    },
  });

  const requireAuth = async (req: FastifyRequest, reply: FastifyReply) => {
    const header = req.headers.authorization;
    const token = header?.startsWith('Bearer ') ? header.slice(7) : null;
    const payload = token ? verifyToken(token, config.jwtSecret) : null;
    if (!payload) return fail(reply, 401, 'não autenticado');
    req.auth = payload;
  };

  const currentUser = async (req: FastifyRequest): Promise<UserRecord | null> =>
    req.auth ? store.findUserById(req.auth.sub) : null;

  const canManage = (user: UserRecord, radio: Radio) =>
    user.role === 'admin' || radio.ownerId === user.id;

  const issueToken = (user: UserRecord) =>
    signToken(
      { sub: user.id, email: user.email, role: user.role },
      config.jwtSecret,
      config.jwtExpiresInSeconds,
    );

  // Sincroniza o streaming sem falhar o pedido se o orquestrador tiver um
  // problema (a rádio fica criada; o estado vê-se em /radios/:id/stream).
  const syncStream = async (radio: Radio) => {
    if (!orchestrator) return;
    try {
      await orchestrator.syncRadio(radio);
    } catch (err) {
      console.error(`[api] orquestrador falhou para ${radio.slug}:`, err);
    }
  };

  const streamStatus = (radio: Radio) =>
    orchestrator
      ? orchestrator.status(radio)
      : {
          radioId: radio.id,
          slug: radio.slug,
          state: 'stopped' as const,
          pid: null,
          startedAt: null,
          restartCount: 0,
          lastError: 'orquestrador desativado',
          mount: radio.mount,
          streamUrl: `${config.streamPublicBaseUrl}${radio.mount}`,
          harbor: null,
        };

  /* ---------- helpers de ficheiros da biblioteca ---------- */
  const radioDir = (slug: string) =>
    resolve(join(config.orchestrator.dataDir, 'radios', slug));

  /** Resolve um caminho relativo dentro da pasta da rádio; null se escapar. */
  const safeRadioPath = (slug: string, relative: string): string | null => {
    const base = radioDir(slug);
    const target = resolve(join(base, relative));
    return target === base || target.startsWith(base + sep) ? target : null;
  };

  const libraryUsage = async (radio: Radio) => ({
    usedBytes: await store.diskUsageBytes(radio.id),
    quotaBytes: radio.diskQuotaMb * 1024 * 1024,
    trackCount: (await store.listTracks(radio.id)).length,
  });

  const playlistWithTracks = async (playlistId: string): Promise<PlaylistWithTracks | null> => {
    const playlist = await store.findPlaylistById(playlistId);
    if (!playlist) return null;
    return { ...playlist, tracks: await store.listPlaylistTracks(playlistId) };
  };

  const internalTokenOk = (req: FastifyRequest) => {
    const token = req.headers['x-internal-token'];
    const expected = Buffer.from(config.orchestrator.internalToken);
    const given = Buffer.from(typeof token === 'string' ? token : '');
    return given.length === expected.length && timingSafeEqual(given, expected);
  };

  app.get('/health', async () => ({
    status: 'ok',
    service: 'servidor-radio-api',
    store: store.kind,
    time: new Date().toISOString(),
  }));

  // ---------- Autenticação ----------
  app.post('/auth/register', async (req, reply) => {
    const parsed = credentialsSchema.safeParse(req.body);
    if (!parsed.success) return fail(reply, 400, parsed.error.issues[0]?.message ?? 'dados inválidos');
    const { email, password, name } = parsed.data;
    if (await store.findUserByEmail(email)) return fail(reply, 409, 'email já registado');
    const user = await store.createUser({
      email: email.toLowerCase(),
      name: name ?? email.split('@')[0],
      passwordHash: hashPassword(password),
      role: 'ouvinte',
      maxRadios: 1,
      maxListenersPerRadio: 100,
      maxBitrateKbps: 128,
      maxDiskMb: 1024,
    });
    return reply.code(201).send({ token: issueToken(user), user: publicUser(user) });
  });

  app.post('/auth/login', async (req, reply) => {
    const parsed = credentialsSchema.omit({ name: true }).safeParse(req.body);
    if (!parsed.success) return fail(reply, 400, 'dados inválidos');
    const user = await store.findUserByEmail(parsed.data.email);
    if (!user || !verifyPassword(parsed.data.password, user.passwordHash)) {
      return fail(reply, 401, 'credenciais inválidas');
    }
    return { token: issueToken(user), user: publicUser(user) };
  });

  app.get('/auth/me', { preHandler: requireAuth }, async (req, reply) => {
    const user = await currentUser(req);
    if (!user) return fail(reply, 401, 'não autenticado');
    return { user: publicUser(user) };
  });

  // ---------- Rádios ----------
  app.get('/radios', { preHandler: requireAuth }, async (req, reply) => {
    const user = await currentUser(req);
    if (!user) return fail(reply, 401, 'não autenticado');
    const radios = await store.listRadios(user.role === 'admin' ? undefined : user.id);
    return { radios };
  });

  app.post('/radios', { preHandler: requireAuth }, async (req, reply) => {
    const user = await currentUser(req);
    if (!user) return fail(reply, 401, 'não autenticado');
    if (user.role !== 'admin' && user.role !== 'cliente') {
      return fail(reply, 403, 'a tua conta não pode criar rádios');
    }
    const parsed = radioSchema.safeParse(req.body);
    if (!parsed.success) return fail(reply, 400, parsed.error.issues[0]?.message ?? 'dados inválidos');
    const data = parsed.data;
    if (RESERVED_SLUGS.includes(data.slug)) return fail(reply, 400, 'slug reservado');
    if (await store.findRadioBySlug(data.slug)) return fail(reply, 409, 'slug já em uso');

    // Quotas do plano, aplicadas no servidor.
    if (user.role !== 'admin') {
      const mine = await store.listRadios(user.id);
      if (mine.length >= user.maxRadios) return fail(reply, 403, 'limite de rádios do plano atingido');
      if (data.maxListeners > user.maxListenersPerRadio) {
        return fail(reply, 403, `máximo de ${user.maxListenersPerRadio} ouvintes no teu plano`);
      }
      if (data.bitrateKbps > user.maxBitrateKbps) {
        return fail(reply, 403, `bitrate máximo do plano: ${user.maxBitrateKbps} kbps`);
      }
      if (data.diskQuotaMb > user.maxDiskMb) {
        return fail(reply, 403, `espaço máximo do plano: ${user.maxDiskMb} MB`);
      }
    }

    const radio = await store.createRadio({
      ownerId: user.id,
      slug: data.slug,
      name: data.name,
      description: data.description,
      logoUrl: data.logoUrl ?? null,
      accentColor: data.accentColor,
      status: 'active',
      maxListeners: data.maxListeners,
      bitrateKbps: data.bitrateKbps,
      diskQuotaMb: data.diskQuotaMb,
      mount: `/${data.slug}`,
      timezone: data.timezone,
      allowDjOutsideSchedule: data.allowDjOutsideSchedule,
      harborPort: null,
      streamEnabled: true,
      isLive: false,
      liveDjName: null,
      currentTitle: null,
      currentArtist: null,
      currentCoverUrl: null,
      listeners: 0,
    });
    await syncStream(radio);
    const fresh = (await store.findRadioById(radio.id)) ?? radio;
    return reply.code(201).send({ radio: fresh, stream: streamStatus(fresh) });
  });

  app.patch('/radios/:id', { preHandler: requireAuth }, async (req, reply) => {
    const user = await currentUser(req);
    if (!user) return fail(reply, 401, 'não autenticado');
    const { id } = req.params as { id: string };
    const radio = await store.findRadioById(id);
    if (!radio) return fail(reply, 404, 'rádio não encontrada');
    if (!canManage(user, radio)) return fail(reply, 403, 'sem permissão');
    const parsed = radioSchema
      .partial()
      .omit({ slug: true })
      .extend({
        status: z.enum(['active', 'suspended']).optional(),
        streamEnabled: z.boolean().optional(),
      })
      .safeParse(req.body);
    if (!parsed.success) return fail(reply, 400, parsed.error.issues[0]?.message ?? 'dados inválidos');
    if (user.role !== 'admin') {
      const merged = { ...radio, ...parsed.data };
      if (merged.maxListeners > user.maxListenersPerRadio) {
        return fail(reply, 403, `máximo de ${user.maxListenersPerRadio} ouvintes no teu plano`);
      }
      if (merged.bitrateKbps > user.maxBitrateKbps) {
        return fail(reply, 403, `bitrate máximo do plano: ${user.maxBitrateKbps} kbps`);
      }
      if (merged.diskQuotaMb > user.maxDiskMb) {
        return fail(reply, 403, `espaço máximo do plano: ${user.maxDiskMb} MB`);
      }
    }
    const updated = await store.updateRadio(id, parsed.data);
    if (updated) await syncStream(updated);
    return { radio: updated, stream: updated ? streamStatus(updated) : null };
  });

  app.delete('/radios/:id', { preHandler: requireAuth }, async (req, reply) => {
    const user = await currentUser(req);
    if (!user) return fail(reply, 401, 'não autenticado');
    const { id } = req.params as { id: string };
    const radio = await store.findRadioById(id);
    if (!radio) return fail(reply, 404, 'rádio não encontrada');
    if (!canManage(user, radio)) return fail(reply, 403, 'sem permissão');
    await store.deleteRadio(id);
    if (orchestrator) {
      try {
        await orchestrator.removeRadio(radio);
      } catch (err) {
        console.error(`[api] orquestrador falhou ao remover ${radio.slug}:`, err);
      }
    }
    return reply.code(204).send();
  });

  // ---------- Público: a tocar agora ----------
  app.get('/public/radios/:slug/now-playing', async (req, reply) => {
    const { slug } = req.params as { slug: string };
    const radio = await store.findRadioBySlug(slug);
    if (!radio || radio.status !== 'active') return fail(reply, 404, 'rádio não encontrada');
    const body: NowPlaying = {
      radio: {
        slug: radio.slug,
        name: radio.name,
        description: radio.description,
        logoUrl: radio.logoUrl,
        accentColor: radio.accentColor,
      },
      isLive: radio.isLive,
      mode: radio.isLive ? 'live' : 'autodj',
      djName: radio.liveDjName,
      title: radio.currentTitle,
      artist: radio.currentArtist,
      coverUrl: radio.currentCoverUrl,
      listeners: radio.listeners,
      bitrateKbps: radio.bitrateKbps,
      streamUrl: `${config.streamPublicBaseUrl}${radio.mount}`,
      onAir: orchestrator?.isOnAir(radio.id) ?? false,
    };
    return body;
  });

  // ---------- Biblioteca: upload, tags/capas, duplicados, quota ----------
  app.get('/radios/:id/tracks', { preHandler: requireAuth }, async (req, reply) => {
    const radio = await manageRadio(req, reply);
    if (!radio) return reply;
    const query = req.query as { q?: string; sort?: string; order?: string };
    let tracks = markDuplicates(await store.listTracks(radio.id));
    const q = (query.q ?? '').trim().toLowerCase();
    if (q) {
      tracks = tracks.filter((t) =>
        `${t.artist} ${t.title} ${t.album ?? ''}`.toLowerCase().includes(q),
      );
    }
    const dir = query.order === 'desc' ? -1 : 1;
    const by: Record<string, (a: (typeof tracks)[0], b: (typeof tracks)[0]) => number> = {
      artist: (a, b) => a.artist.localeCompare(b.artist) || a.title.localeCompare(b.title),
      title: (a, b) => a.title.localeCompare(b.title),
      duration: (a, b) => (a.durationSeconds ?? 0) - (b.durationSeconds ?? 0),
      createdAt: (a, b) => a.createdAt.localeCompare(b.createdAt),
    };
    tracks.sort((a, b) => dir * (by[query.sort ?? 'createdAt'] ?? by.createdAt)(a, b));
    return { tracks, usage: await libraryUsage(radio) };
  });

  app.post('/radios/:id/tracks/upload', { preHandler: requireAuth }, async (req, reply) => {
    const radio = await manageRadio(req, reply);
    if (!radio) return reply;
    if (!req.isMultipart()) return fail(reply, 400, 'esperado multipart/form-data');
    const mediaDir = join(radioDir(radio.slug), 'media');
    const coversDir = join(radioDir(radio.slug), 'covers');
    await mkdir(mediaDir, { recursive: true });
    await mkdir(coversDir, { recursive: true });

    const quotaBytes = radio.diskQuotaMb * 1024 * 1024;
    let usedBytes = await store.diskUsageBytes(radio.id);
    const existing = await store.listTracks(radio.id);
    const created = [];
    const errors: { filename: string; error: string }[] = [];
    let sawQuotaError = false;

    for await (const part of req.files()) {
      const originalFilename = safeOriginalFilename(part.filename || 'ficheiro');
      let buffer: Buffer;
      try {
        buffer = await part.toBuffer();
      } catch {
        errors.push({
          filename: originalFilename,
          error: `ficheiro maior que ${config.uploads.maxFileMb} MB`,
        });
        continue;
      }
      if (part.file.truncated || buffer.length > config.uploads.maxFileMb * 1024 * 1024) {
        errors.push({
          filename: originalFilename,
          error: `ficheiro maior que ${config.uploads.maxFileMb} MB`,
        });
        continue;
      }
      const ext = audioExtension(originalFilename);
      if (!ext) {
        errors.push({
          filename: originalFilename,
          error: 'formato não suportado (MP3, AAC/M4A, OGG, FLAC ou WAV)',
        });
        continue;
      }
      if (!sniffAudioFormat(buffer, ext)) {
        errors.push({
          filename: originalFilename,
          error: 'o conteúdo não corresponde ao formato do ficheiro',
        });
        continue;
      }
      const parsed = await parseAudioMetadata(buffer, originalFilename, ext);
      const totalBytes = buffer.length + (parsed.cover?.data.length ?? 0);
      if (usedBytes + totalBytes > quotaBytes) {
        sawQuotaError = true;
        errors.push({
          filename: originalFilename,
          error: `quota de disco da rádio excedida (${radio.diskQuotaMb} MB)`,
        });
        continue;
      }

      // Nome guardado gerado por nós: sem colisões nem path traversal.
      const storedBase = randomUUID();
      const filePath = `${storedBase}${ext}`;
      await writeFile(join(mediaDir, filePath), buffer);
      let coverPath: string | null = null;
      if (parsed.cover) {
        coverPath = `covers/${storedBase}${COVER_FORMATS[parsed.cover.mime]}`;
        await writeFile(join(radioDir(radio.slug), coverPath), parsed.cover.data);
      }
      const track = await store.createTrack({
        radioId: radio.id,
        title: parsed.title,
        artist: parsed.artist,
        album: parsed.album,
        coverUrl: null,
        coverPath,
        filePath,
        originalFilename,
        durationSeconds: parsed.durationSeconds,
        sizeBytes: totalBytes,
        bitrateKbps: parsed.bitrateKbps,
        format: AUDIO_FORMATS[ext].label,
        contentHash: contentHash(buffer),
      });
      const withCover = coverPath
        ? ((await store.updateTrack(track.id, {
            coverUrl: `/public/radios/${radio.slug}/covers/${track.id}`,
          })) ?? track)
        : track;
      usedBytes += totalBytes;
      created.push(withCover);
      existing.push(withCover);
    }

    if (created.length > 0) await syncStream(radio);
    const marked = markDuplicates(existing);
    const createdMarked = created.map(
      (t) => marked.find((m) => m.id === t.id) ?? { ...t, isDuplicate: false, duplicateOf: null },
    );
    const status = created.length > 0 ? 201 : sawQuotaError ? 413 : 400;
    return reply
      .code(status)
      .send({ tracks: createdMarked, errors, usage: await libraryUsage(radio) });
  });

  // Criação manual/legada de faixa (metadados sem upload).
  app.post('/radios/:id/tracks', { preHandler: requireAuth }, async (req, reply) => {
    const radio = await manageRadio(req, reply);
    if (!radio) return reply;
    const parsed = trackSchema.safeParse(req.body);
    if (!parsed.success) return fail(reply, 400, parsed.error.issues[0]?.message ?? 'dados inválidos');
    if (parsed.data.filePath.includes('..') || parsed.data.filePath.startsWith('/')) {
      return fail(reply, 400, 'filePath inválido');
    }
    const track = await store.createTrack({
      radioId: radio.id,
      title: parsed.data.title,
      artist: parsed.data.artist,
      album: parsed.data.album ?? null,
      coverUrl: parsed.data.coverUrl ?? null,
      coverPath: null,
      filePath: basename(parsed.data.filePath),
      originalFilename: null,
      durationSeconds: parsed.data.durationSeconds ?? null,
      sizeBytes: 0,
      bitrateKbps: null,
      format: null,
      contentHash: null,
    });
    await syncStream(radio);
    return reply.code(201).send({ track });
  });

  const manageTrack = async (req: FastifyRequest, reply: FastifyReply) => {
    const radio = await manageRadio(req, reply);
    if (!radio) return null;
    const { trackId } = req.params as { trackId: string };
    const track = await store.findTrackById(trackId);
    if (!track || track.radioId !== radio.id) {
      fail(reply, 404, 'faixa não encontrada');
      return null;
    }
    return { radio, track };
  };

  app.patch('/radios/:id/tracks/:trackId', { preHandler: requireAuth }, async (req, reply) => {
    const found = await manageTrack(req, reply);
    if (!found) return reply;
    const parsed = z
      .object({
        title: z.string().min(1).max(200).optional(),
        artist: z.string().min(1).max(200).optional(),
        album: z.string().max(200).nullable().optional(),
        coverUrl: z.string().url().nullable().optional(),
      })
      .safeParse(req.body);
    if (!parsed.success) return fail(reply, 400, 'dados inválidos');
    const track = await store.updateTrack(found.track.id, parsed.data);
    await syncStream(found.radio);
    return { track };
  });

  app.post('/radios/:id/tracks/:trackId/cover', { preHandler: requireAuth }, async (req, reply) => {
    const found = await manageTrack(req, reply);
    if (!found) return reply;
    if (!req.isMultipart()) return fail(reply, 400, 'esperado multipart/form-data');
    const part = await req.file();
    if (!part) return fail(reply, 400, 'sem ficheiro de capa');
    const buffer = await part.toBuffer().catch(() => null);
    if (!buffer || buffer.length > config.uploads.maxCoverMb * 1024 * 1024) {
      return fail(reply, 413, `capa maior que ${config.uploads.maxCoverMb} MB`);
    }
    const mime = sniffImageFormat(buffer);
    if (!mime) return fail(reply, 400, 'capa tem de ser JPEG, PNG ou WebP');
    const coversDir = join(radioDir(found.radio.slug), 'covers');
    await mkdir(coversDir, { recursive: true });
    const coverPath = `covers/${found.track.id}${COVER_FORMATS[mime]}`;
    await writeFile(join(radioDir(found.radio.slug), coverPath), buffer);
    if (found.track.coverPath && found.track.coverPath !== coverPath) {
      const old = safeRadioPath(found.radio.slug, found.track.coverPath);
      if (old) await rm(old, { force: true });
    }
    const track = await store.updateTrack(found.track.id, {
      coverPath,
      coverUrl: `/public/radios/${found.radio.slug}/covers/${found.track.id}`,
    });
    return { track };
  });

  app.delete('/radios/:id/tracks/:trackId', { preHandler: requireAuth }, async (req, reply) => {
    const found = await manageTrack(req, reply);
    if (!found) return reply;
    await store.deleteTrack(found.track.id);
    const audioPath = safeRadioPath(found.radio.slug, join('media', found.track.filePath));
    if (audioPath) await rm(audioPath, { force: true });
    if (found.track.coverPath) {
      const coverPath = safeRadioPath(found.radio.slug, found.track.coverPath);
      if (coverPath) await rm(coverPath, { force: true });
    }
    await syncStream(found.radio);
    return reply.code(204).send();
  });

  // Capa pública da faixa (player/now-playing).
  app.get('/public/radios/:slug/covers/:trackId', async (req, reply) => {
    const { slug, trackId } = req.params as { slug: string; trackId: string };
    const radio = await store.findRadioBySlug(slug);
    const track = trackId ? await store.findTrackById(trackId) : null;
    if (!radio || !track || track.radioId !== radio.id || !track.coverPath) {
      return fail(reply, 404, 'capa não encontrada');
    }
    const path = safeRadioPath(slug, track.coverPath);
    if (!path) return fail(reply, 404, 'capa não encontrada');
    const data = await readFile(path).catch(() => null);
    if (!data) return fail(reply, 404, 'capa não encontrada');
    const mime =
      Object.entries(COVER_FORMATS).find(([, ext]) => track.coverPath?.endsWith(ext))?.[0] ??
      'image/jpeg';
    return reply
      .header('content-type', mime)
      .header('cache-control', 'public, max-age=86400')
      .send(data);
  });

  // ---------- Playlists e rotação ----------
  app.get('/radios/:id/playlists', { preHandler: requireAuth }, async (req, reply) => {
    const radio = await manageRadio(req, reply);
    if (!radio) return reply;
    const playlists = await store.listPlaylists(radio.id);
    const withTracks = await Promise.all(playlists.map((p) => playlistWithTracks(p.id)));
    return { playlists: withTracks.filter(Boolean) };
  });

  app.post('/radios/:id/playlists', { preHandler: requireAuth }, async (req, reply) => {
    const radio = await manageRadio(req, reply);
    if (!radio) return reply;
    const parsed = playlistSchema.safeParse(req.body);
    if (!parsed.success) return fail(reply, 400, parsed.error.issues[0]?.message ?? 'dados inválidos');
    const playlist = await store.createPlaylist({ radioId: radio.id, ...parsed.data });
    await syncStream(radio);
    return reply.code(201).send({ playlist: await playlistWithTracks(playlist.id) });
  });

  const managePlaylist = async (req: FastifyRequest, reply: FastifyReply) => {
    const radio = await manageRadio(req, reply);
    if (!radio) return null;
    const { playlistId } = req.params as { playlistId: string };
    const playlist = await store.findPlaylistById(playlistId);
    if (!playlist || playlist.radioId !== radio.id) {
      fail(reply, 404, 'playlist não encontrada');
      return null;
    }
    return { radio, playlist };
  };

  app.patch('/radios/:id/playlists/:playlistId', { preHandler: requireAuth }, async (req, reply) => {
    const found = await managePlaylist(req, reply);
    if (!found) return reply;
    const parsed = playlistSchema.partial().safeParse(req.body);
    if (!parsed.success) return fail(reply, 400, parsed.error.issues[0]?.message ?? 'dados inválidos');
    if (parsed.data.rotation?.jinglePlaylistId) {
      const jingles = await store.findPlaylistById(parsed.data.rotation.jinglePlaylistId);
      if (!jingles || jingles.radioId !== found.radio.id) {
        return fail(reply, 400, 'playlist de jingles inválida');
      }
    }
    const playlist = await store.updatePlaylist(found.playlist.id, parsed.data);
    await syncStream(found.radio);
    return { playlist: playlist ? await playlistWithTracks(playlist.id) : null };
  });

  app.delete('/radios/:id/playlists/:playlistId', { preHandler: requireAuth }, async (req, reply) => {
    const found = await managePlaylist(req, reply);
    if (!found) return reply;
    await store.deletePlaylist(found.playlist.id);
    await syncStream(found.radio);
    return reply.code(204).send();
  });

  app.put('/radios/:id/playlists/:playlistId/tracks', { preHandler: requireAuth }, async (req, reply) => {
    const found = await managePlaylist(req, reply);
    if (!found) return reply;
    const parsed = z
      .object({
        tracks: z
          .array(
            z.object({
              trackId: z.string().uuid(),
              weight: z.number().int().min(1).max(100).default(1),
            }),
          )
          .max(5000),
      })
      .safeParse(req.body);
    if (!parsed.success) return fail(reply, 400, 'dados inválidos');
    const seen = new Set<string>();
    for (const entry of parsed.data.tracks) {
      if (seen.has(entry.trackId)) return fail(reply, 400, 'faixa repetida na playlist');
      seen.add(entry.trackId);
      const track = await store.findTrackById(entry.trackId);
      if (!track || track.radioId !== found.radio.id) {
        return fail(reply, 400, 'faixa não pertence a esta rádio');
      }
    }
    await store.setPlaylistTracks(found.playlist.id, parsed.data.tracks);
    await syncStream(found.radio);
    return { playlist: await playlistWithTracks(found.playlist.id) };
  });

  // ---------- Locutores: contas, horários, histórico ----------
  const djConnection = (radio: Radio) => ({
    host: config.orchestrator.harborPublicHost,
    port: radio.harborPort,
    mount: `/${radio.slug}`,
    timezone: radio.timezone,
    allowDjOutsideSchedule: radio.allowDjOutsideSchedule,
  });

  app.get('/radios/:id/djs', { preHandler: requireAuth }, async (req, reply) => {
    const radio = await manageRadio(req, reply);
    if (!radio) return reply;
    return {
      djs: (await store.listDjs(radio.id)).map(publicDj),
      sessions: await store.listDjSessions(radio.id, 50),
      connection: djConnection(radio),
    };
  });

  app.post('/radios/:id/djs', { preHandler: requireAuth }, async (req, reply) => {
    const radio = await manageRadio(req, reply);
    if (!radio) return reply;
    const parsed = djSchema.safeParse(req.body);
    if (!parsed.success) return fail(reply, 400, parsed.error.issues[0]?.message ?? 'dados inválidos');
    if (await store.findDjByUsername(radio.id, parsed.data.username)) {
      return fail(reply, 409, 'utilizador já existe nesta rádio');
    }
    const { password, ...rest } = parsed.data;
    const dj = await store.createDj({
      radioId: radio.id,
      ...rest,
      passwordHash: hashPassword(password),
    });
    return reply.code(201).send({ dj: publicDj(dj), connection: djConnection(radio) });
  });

  const manageDj = async (req: FastifyRequest, reply: FastifyReply) => {
    const radio = await manageRadio(req, reply);
    if (!radio) return null;
    const { djId } = req.params as { djId: string };
    const dj = await store.findDjById(djId);
    if (!dj || dj.radioId !== radio.id) {
      fail(reply, 404, 'locutor não encontrado');
      return null;
    }
    return { radio, dj };
  };

  app.patch('/radios/:id/djs/:djId', { preHandler: requireAuth }, async (req, reply) => {
    const found = await manageDj(req, reply);
    if (!found) return reply;
    const parsed = djSchema
      .omit({ username: true, password: true })
      .partial()
      .safeParse(req.body);
    if (!parsed.success) return fail(reply, 400, parsed.error.issues[0]?.message ?? 'dados inválidos');
    const dj = await store.updateDj(found.dj.id, parsed.data);
    return { dj: dj ? publicDj(dj) : null };
  });

  app.post('/radios/:id/djs/:djId/reset-password', { preHandler: requireAuth }, async (req, reply) => {
    const found = await manageDj(req, reply);
    if (!found) return reply;
    const parsed = z.object({ password: z.string().min(8).max(200) }).safeParse(req.body);
    if (!parsed.success) return fail(reply, 400, 'password tem de ter pelo menos 8 caracteres');
    const dj = await store.updateDj(found.dj.id, {
      passwordHash: hashPassword(parsed.data.password),
    });
    return { dj: dj ? publicDj(dj) : null, connection: djConnection(found.radio) };
  });

  app.delete('/radios/:id/djs/:djId', { preHandler: requireAuth }, async (req, reply) => {
    const found = await manageDj(req, reply);
    if (!found) return reply;
    await store.deleteDj(found.dj.id);
    return reply.code(204).send();
  });

  app.post('/public/radios/:slug/requests', async (req, reply) => {
    const { slug } = req.params as { slug: string };
    const radio = await store.findRadioBySlug(slug);
    if (!radio || radio.status !== 'active') return fail(reply, 404, 'rádio não encontrada');
    const parsed = z
      .object({
        trackId: z.string().uuid().nullable().optional(),
        requestedBy: z.string().min(2).max(60),
        dedication: z.string().max(200).nullable().optional(),
      })
      .safeParse(req.body);
    if (!parsed.success) return fail(reply, 400, 'dados inválidos');
    const request = await store.createRequest({
      radioId: radio.id,
      trackId: parsed.data.trackId ?? null,
      requestedBy: parsed.data.requestedBy,
      dedication: parsed.data.dedication ?? null,
      status: 'pending',
    });
    return reply.code(201).send({ request });
  });

  app.get('/public/radios/:slug/chat', async (req, reply) => {
    const { slug } = req.params as { slug: string };
    const radio = await store.findRadioBySlug(slug);
    if (!radio || radio.status !== 'active') return fail(reply, 404, 'rádio não encontrada');
    return { messages: await store.listChat(radio.id, 50) };
  });

  app.post('/public/radios/:slug/chat', async (req, reply) => {
    const { slug } = req.params as { slug: string };
    const radio = await store.findRadioBySlug(slug);
    if (!radio || radio.status !== 'active') return fail(reply, 404, 'rádio não encontrada');
    const parsed = z
      .object({ authorName: z.string().min(2).max(40), body: z.string().min(1).max(500) })
      .safeParse(req.body);
    if (!parsed.success) return fail(reply, 400, 'dados inválidos');
    const message = await store.createChatMessage({
      radioId: radio.id,
      authorName: parsed.data.authorName,
      authorRole: 'ouvinte',
      body: parsed.data.body,
    });
    return reply.code(201).send({ message });
  });

  // ---------- Controlo de streaming (dono/admin) ----------
  const manageRadio = async (req: FastifyRequest, reply: FastifyReply) => {
    const user = await currentUser(req);
    if (!user) {
      fail(reply, 401, 'não autenticado');
      return null;
    }
    const { id } = req.params as { id: string };
    const radio = await store.findRadioById(id);
    if (!radio) {
      fail(reply, 404, 'rádio não encontrada');
      return null;
    }
    if (!canManage(user, radio)) {
      fail(reply, 403, 'sem permissão');
      return null;
    }
    return radio;
  };

  app.get('/radios/:id/stream', { preHandler: requireAuth }, async (req, reply) => {
    const radio = await manageRadio(req, reply);
    if (!radio) return reply;
    return { stream: streamStatus(radio) };
  });

  app.get('/radios/:id/stream/logs', { preHandler: requireAuth }, async (req, reply) => {
    const radio = await manageRadio(req, reply);
    if (!radio) return reply;
    const limit = Number((req.query as { limit?: string }).limit ?? 100) || 100;
    return { logs: orchestrator?.logs(radio.id, limit) ?? [] };
  });

  for (const action of ['start', 'stop', 'restart'] as const) {
    app.post(`/radios/:id/stream/${action}`, { preHandler: requireAuth }, async (req, reply) => {
      const radio = await manageRadio(req, reply);
      if (!radio) return reply;
      if (!orchestrator) return fail(reply, 503, 'orquestrador desativado');
      try {
        if (action === 'restart') await orchestrator.restartRadio(radio);
        else await orchestrator.setStreamEnabled(radio, action === 'start');
      } catch (err) {
        console.error(`[api] stream ${action} falhou para ${radio.slug}:`, err);
        return fail(reply, 500, 'falha no orquestrador de streaming');
      }
      const fresh = (await store.findRadioById(radio.id)) ?? radio;
      return { radio: fresh, stream: streamStatus(fresh) };
    });
  }

  app.get('/public/radios/:slug/history', async (req, reply) => {
    const { slug } = req.params as { slug: string };
    const radio = await store.findRadioBySlug(slug);
    if (!radio || radio.status !== 'active') return fail(reply, 404, 'rádio não encontrada');
    return { history: await store.listPlayHistory(radio.id, 20) };
  });

  // ---------- Webhooks internos (Liquidsoap -> API) ----------
  app.post('/internal/metadata', async (req, reply) => {
    if (!internalTokenOk(req)) return fail(reply, 401, 'token interno inválido');
    const parsed = z
      .object({
        slug: z.string().min(1).max(60),
        event: z.enum(['metadata', 'live-start', 'live-stop']),
        title: z.string().max(300).nullable().optional(),
        artist: z.string().max(300).nullable().optional(),
        djName: z.string().max(80).nullable().optional(),
        djUsername: z.string().max(40).nullable().optional(),
        coverUrl: z.string().url().nullable().optional(),
      })
      .safeParse(req.body);
    if (!parsed.success) return fail(reply, 400, 'dados inválidos');
    const radio = await applyMetadata(store, parsed.data.slug, parsed.data);
    if (!radio) return fail(reply, 404, 'rádio não encontrada');
    return { ok: true };
  });

  /**
   * Autenticação do locutor no harbor (chamada pelo Liquidsoap).
   * Regra: conta ativa + password certa + dentro da janela de horário
   * (fuso da rádio), salvo se a rádio permitir fora de horário ou o
   * locutor não tiver janelas definidas. Sem contas de locutor ativas,
   * aceita a credencial legada source/<password derivada do token>.
   */
  app.post('/internal/dj-auth', async (req, reply) => {
    if (!internalTokenOk(req)) return fail(reply, 401, 'token interno inválido');
    const parsed = z
      .object({
        slug: z.string().min(1).max(60),
        username: z.string().min(1).max(60),
        password: z.string().min(1).max(200),
      })
      .safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ ok: false, error: 'dados inválidos' });
    const radio = await store.findRadioBySlug(parsed.data.slug);
    if (!radio || radio.status !== 'active') {
      return reply.code(404).send({ ok: false, error: 'rádio não encontrada' });
    }
    const username = parsed.data.username.toLowerCase();
    const djs = await store.listDjs(radio.id);
    const dj = djs.find((d) => d.username === username);
    if (!dj) {
      const legacyOk =
        username === 'source' &&
        orchestrator !== null &&
        parsed.data.password === orchestrator.harborPassword(radio.slug) &&
        !djs.some((d) => d.active);
      if (legacyOk) return { ok: true, displayName: 'Locutor' };
      return reply.code(401).send({ ok: false, error: 'credenciais inválidas' });
    }
    if (!dj.active) return reply.code(403).send({ ok: false, error: 'conta de locutor desativada' });
    if (!verifyPassword(parsed.data.password, dj.passwordHash)) {
      return reply.code(401).send({ ok: false, error: 'credenciais inválidas' });
    }
    if (
      !radio.allowDjOutsideSchedule &&
      !isWithinSchedule(dj.schedules, radio.timezone || 'Europe/Lisbon')
    ) {
      return reply
        .code(403)
        .send({ ok: false, error: 'fora do horário permitido para este locutor' });
    }
    return { ok: true, displayName: dj.displayName };
  });

  return app;
}
