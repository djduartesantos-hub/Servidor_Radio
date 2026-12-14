import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import cors from '@fastify/cors';
import { z } from 'zod';
import { BITRATE_OPTIONS, RESERVED_SLUGS, type NowPlaying, type Radio } from '@servidor-radio/shared';
import { hashPassword, signToken, verifyPassword, verifyToken, type TokenPayload } from './auth.js';
import type { Config } from './config.js';
import { publicUser, type Store, type UserRecord } from './store.js';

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

export async function buildApp(config: Config, store: Store): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });
  await app.register(cors, { origin: true });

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
      isLive: false,
      liveDjName: null,
      currentTitle: null,
      currentArtist: null,
      currentCoverUrl: null,
      listeners: 0,
    });
    return reply.code(201).send({ radio });
  });

  app.patch('/radios/:id', { preHandler: requireAuth }, async (req, reply) => {
    const user = await currentUser(req);
    if (!user) return fail(reply, 401, 'não autenticado');
    const { id } = req.params as { id: string };
    const radio = await store.findRadioById(id);
    if (!radio) return fail(reply, 404, 'rádio não encontrada');
    if (!canManage(user, radio)) return fail(reply, 403, 'sem permissão');
    const parsed = radioSchema.partial().omit({ slug: true }).safeParse(req.body);
    if (!parsed.success) return fail(reply, 400, parsed.error.issues[0]?.message ?? 'dados inválidos');
    const updated = await store.updateRadio(id, parsed.data);
    return { radio: updated };
  });

  app.delete('/radios/:id', { preHandler: requireAuth }, async (req, reply) => {
    const user = await currentUser(req);
    if (!user) return fail(reply, 401, 'não autenticado');
    const { id } = req.params as { id: string };
    const radio = await store.findRadioById(id);
    if (!radio) return fail(reply, 404, 'rádio não encontrada');
    if (!canManage(user, radio)) return fail(reply, 403, 'sem permissão');
    await store.deleteRadio(id);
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
    };
    return body;
  });

  // ---------- Biblioteca, pedidos e chat (endpoints base) ----------
  app.get('/radios/:id/tracks', { preHandler: requireAuth }, async (req, reply) => {
    const user = await currentUser(req);
    const { id } = req.params as { id: string };
    const radio = await store.findRadioById(id);
    if (!user || !radio) return fail(reply, 404, 'rádio não encontrada');
    if (!canManage(user, radio)) return fail(reply, 403, 'sem permissão');
    return { tracks: await store.listTracks(id) };
  });

  app.post('/radios/:id/tracks', { preHandler: requireAuth }, async (req, reply) => {
    const user = await currentUser(req);
    const { id } = req.params as { id: string };
    const radio = await store.findRadioById(id);
    if (!user || !radio) return fail(reply, 404, 'rádio não encontrada');
    if (!canManage(user, radio)) return fail(reply, 403, 'sem permissão');
    const parsed = trackSchema.safeParse(req.body);
    if (!parsed.success) return fail(reply, 400, parsed.error.issues[0]?.message ?? 'dados inválidos');
    const track = await store.createTrack({
      radioId: id,
      title: parsed.data.title,
      artist: parsed.data.artist,
      album: parsed.data.album ?? null,
      coverUrl: parsed.data.coverUrl ?? null,
      filePath: parsed.data.filePath,
      durationSeconds: parsed.data.durationSeconds ?? null,
    });
    return reply.code(201).send({ track });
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

  return app;
}
