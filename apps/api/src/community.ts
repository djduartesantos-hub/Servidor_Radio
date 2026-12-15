import { createHash } from 'node:crypto';
import type {
  ChatMessage,
  ChatRole,
  Radio,
  SongRequest,
  Track,
} from '@servidor-radio/shared';
import type { Store, UserRecord } from './store.js';

/**
 * Comunidade da rádio (Fase 3/4): chat estilo xat.com com cargos e
 * moderação, e pedidos musicais com regras. Partilhado entre HTTP
 * (fallback) e WebSocket (tempo real) para as regras serem as mesmas.
 */

export class CommunityError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export interface ChatIdentity {
  name: string;
  role: ChatRole;
  userId: string | null;
  ip: string | null;
}

// Tons contidos, a condizer com a identidade broadcast (sem saturados).
const AVATAR_COLORS = [
  '#b3543f', '#8a6d3b', '#5d6d5a', '#4f6272', '#7a5a72',
  '#96613a', '#64707d', '#7d3b34', '#6b7050', '#546a6a',
];

/** Cor estável do avatar a partir do nome. */
export function avatarColorFor(name: string): string {
  let hash = 0;
  for (const ch of name.toLowerCase()) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return AVATAR_COLORS[hash % AVATAR_COLORS.length];
}

/** Cargo no chat: admin > dono > moderador > locutor > ouvinte > convidado. */
export async function resolveChatIdentity(
  store: Store,
  radio: Radio,
  user: UserRecord | null,
  guestName: string | null,
  ip: string | null,
): Promise<ChatIdentity> {
  if (!user) {
    const name = sanitizeName(guestName) || 'Convidado';
    return { name, role: 'convidado', userId: null, ip };
  }
  let role: ChatRole = 'ouvinte';
  if (user.role === 'admin') role = 'admin';
  else if (radio.ownerId === user.id) role = 'dono';
  else if (await store.isModerator(radio.id, user.id)) role = 'moderador';
  else if (user.role === 'locutor') role = 'locutor';
  return { name: user.name, role, userId: user.id, ip };
}

export function sanitizeName(name: string | null | undefined): string {
  return (name ?? '').replace(/\s+/g, ' ').trim().slice(0, 40);
}

const isStaff = (role: ChatRole) => role === 'admin' || role === 'dono' || role === 'moderador';

/** Substitui palavras/frases bloqueadas por *** (sem distinguir maiúsculas). */
export function applyWordFilter(body: string, words: string[]): string {
  let out = body;
  for (const word of words) {
    const clean = word.trim();
    if (!clean) continue;
    const escaped = clean.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    out = out.replace(new RegExp(escaped, 'gi'), '***');
  }
  return out;
}

/** Anti-spam de conteúdo: links, GRITOS e caracteres repetidos. */
export function antiSpamError(body: string, radio: Radio, role: ChatRole): string | null {
  if (isStaff(role)) return null;
  if (!radio.settings.chatAllowLinks && /(https?:\/\/|www\.)\S+/i.test(body)) {
    return 'links não são permitidos neste chat';
  }
  const letters = body.replace(/[^A-Za-zÀ-ÿ]/g, '');
  if (letters.length >= 12) {
    const upper = letters.replace(/[^A-ZÀ-Þ]/g, '').length;
    if (upper / letters.length > 0.8) return 'evita escrever tudo em maiúsculas';
  }
  if (/(.)\1{9,}/.test(body)) return 'mensagem com caracteres repetidos demais';
  return null;
}

/** Nomes mencionados com @nome (nomes com espaços usam @PrimeiroNome). */
export function extractMentions(body: string): string[] {
  const mentions = new Set<string>();
  for (const match of body.matchAll(/@([\p{L}\p{N}_.-]{2,40})/gu)) {
    mentions.add(match[1]);
  }
  return [...mentions];
}

/**
 * Envia uma mensagem de chat aplicando todas as regras da rádio:
 * chat ligado, ban/mute ativos, anti-spam e filtro de palavras.
 */
export async function sendChatMessage(
  store: Store,
  radio: Radio,
  identity: ChatIdentity,
  rawBody: string,
): Promise<ChatMessage> {
  if (!radio.settings.chatEnabled) throw new CommunityError(403, 'o chat está desligado nesta rádio');
  const body = rawBody.replace(/\s+\n/g, '\n').trim().slice(0, 500);
  if (!body) throw new CommunityError(400, 'mensagem vazia');
  if (!isStaff(identity.role)) {
    const ban = await store.findActiveSanction(radio.id, 'ban', identity.userId, identity.ip);
    if (ban) throw new CommunityError(403, 'estás banido deste chat');
    const mute = await store.findActiveSanction(radio.id, 'mute', identity.userId, identity.ip);
    if (mute) {
      throw new CommunityError(
        403,
        mute.expiresAt
          ? `estás silenciado até ${new Date(mute.expiresAt).toLocaleTimeString('pt-PT')}`
          : 'estás silenciado neste chat',
      );
    }
    const spam = antiSpamError(body, radio, identity.role);
    if (spam) throw new CommunityError(400, spam);
  }
  const message = await store.createChatMessage({
    radioId: radio.id,
    authorName: identity.name,
    authorRole: identity.role,
    authorId: identity.userId,
    avatarColor: avatarColorFor(identity.name),
    body: applyWordFilter(body, radio.settings.chatWordFilter),
    isSystem: false,
    mentions: extractMentions(body),
    deleted: false,
  });
  // Retenção configurável: limpa o histórico antigo ao escrever.
  if (radio.settings.chatRetentionDays > 0) {
    const cutoff = new Date(
      Date.now() - radio.settings.chatRetentionDays * 24 * 60 * 60 * 1000,
    ).toISOString();
    await store.pruneChat(radio.id, cutoff).catch(() => undefined);
  }
  return message;
}

/** Mensagem automática da rádio (locutor no ar, pedido a tocar, …). */
export async function systemChatMessage(
  store: Store,
  radio: Radio,
  body: string,
): Promise<ChatMessage> {
  return store.createChatMessage({
    radioId: radio.id,
    authorName: radio.name,
    authorRole: 'admin',
    authorId: null,
    avatarColor: radio.accentColor || '#1db954',
    body: body.slice(0, 500),
    isSystem: true,
    mentions: [],
    deleted: false,
  });
}

/* ---------------- Pedidos musicais ---------------- */

/** Chave de quem pede para cooldown/limites (hash, sem guardar o IP). */
export function requesterKey(userId: string | null, ip: string | null, name: string): string {
  const raw = userId ? `user:${userId}` : `guest:${ip ?? '?'}:${name.toLowerCase()}`;
  return createHash('sha256').update(raw).digest('hex').slice(0, 32);
}

/** Pedidos pendentes antigos expiram (locutor não tratou deles). */
export async function expireStaleRequests(
  store: Store,
  radio: Radio,
  maxAgeMs = 2 * 60 * 60 * 1000,
): Promise<SongRequest[]> {
  const requests = await store.listRequests(radio.id);
  const cutoff = Date.now() - maxAgeMs;
  const out: SongRequest[] = [];
  for (const request of requests) {
    if (request.status === 'pending' && Date.parse(request.createdAt) < cutoff) {
      out.push((await store.updateRequest(request.id, { status: 'expired' })) ?? request);
    } else {
      out.push(request);
    }
  }
  return out;
}

export interface CreateRequestInput {
  /** null = pedido livre legado (texto), fica pendente para o painel. */
  track: Track | null;
  requestedBy: string;
  userId: string | null;
  ip: string | null;
  dedication: string | null;
}

/**
 * Cria um pedido aplicando as regras da rádio. Com locutor ao vivo fica
 * 'pending' (ele/dono aceita no painel); em AutoDJ entra logo 'queued'
 * para o orquestrador o encaixar a seguir à música atual.
 */
export async function createSongRequest(
  store: Store,
  radio: Radio,
  input: CreateRequestInput,
): Promise<SongRequest> {
  const settings = radio.settings;
  if (!settings.requestsEnabled) {
    throw new CommunityError(403, 'os pedidos estão desligados nesta rádio');
  }
  if (settings.requestsRequireAuth && !input.userId) {
    throw new CommunityError(401, 'entra na tua conta para pedir músicas nesta rádio');
  }
  if (input.track && input.track.radioId !== radio.id) {
    throw new CommunityError(400, 'essa música não está na biblioteca desta rádio');
  }
  const track = input.track;
  const key = requesterKey(input.userId, input.ip, input.requestedBy);
  const requests = await expireStaleRequests(store, radio);
  const mine = requests.filter(
    (r) => r.requesterKey === key && r.status !== 'rejected' && r.status !== 'expired',
  );
  const now = Date.now();
  if (settings.requestCooldownSeconds > 0 && mine.length > 0) {
    const last = Math.max(...mine.map((r) => Date.parse(r.createdAt)));
    const waitSeconds = Math.ceil((last + settings.requestCooldownSeconds * 1000 - now) / 1000);
    if (waitSeconds > 0) {
      throw new CommunityError(429, `espera ${waitSeconds}s antes de pedir outra música`);
    }
  }
  if (settings.requestMaxPerHour > 0) {
    const lastHour = mine.filter((r) => Date.parse(r.createdAt) > now - 60 * 60 * 1000);
    if (lastHour.length >= settings.requestMaxPerHour) {
      throw new CommunityError(429, `limite de ${settings.requestMaxPerHour} pedidos por hora atingido`);
    }
  }
  if (input.track && settings.requestRecentBlockMinutes > 0) {
    const cutoff = now - settings.requestRecentBlockMinutes * 60 * 1000;
    const recentlyRequested = requests.some(
      (r) =>
        r.trackId === track?.id &&
        r.status !== 'rejected' &&
        r.status !== 'expired' &&
        Date.parse(r.createdAt) > cutoff,
    );
    if (recentlyRequested) {
      throw new CommunityError(409, 'essa música foi pedida há pouco tempo');
    }
    const history = await store.listPlayHistory(radio.id, 100);
    const recentlyPlayed = history.some(
      (h) =>
        h.title.toLowerCase() === track?.title.toLowerCase() &&
        h.artist.toLowerCase() === track?.artist.toLowerCase() &&
        Date.parse(h.playedAt) > cutoff,
    );
    if (recentlyPlayed) {
      throw new CommunityError(409, 'essa música tocou há pouco tempo');
    }
  }
  const alreadyQueued =
    track !== null &&
    requests.some(
      (r) =>
        r.trackId === track.id &&
        (r.status === 'pending' || r.status === 'queued' || r.status === 'playing'),
    );
  if (alreadyQueued) throw new CommunityError(409, 'essa música já está na fila de pedidos');

  return store.createRequest({
    radioId: radio.id,
    trackId: track?.id ?? null,
    trackTitle: track?.title ?? null,
    trackArtist: track?.artist ?? null,
    requestedBy: sanitizeName(input.requestedBy) || 'Ouvinte',
    requestedByUserId: input.userId,
    requesterKey: key,
    dedication: input.dedication?.trim().slice(0, 200) || null,
    status: radio.isLive || !track ? 'pending' : 'queued',
  });
}

/** Sem a chave interna de quem pediu (não sai da API). */
export function publicRequest(request: SongRequest): SongRequest {
  return { ...request, requesterKey: null };
}

export function publicRequests(requests: SongRequest[]): SongRequest[] {
  return requests.map(publicRequest);
}
