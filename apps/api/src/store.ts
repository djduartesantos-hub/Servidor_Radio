import { randomUUID } from 'node:crypto';
import {
  DEFAULT_RADIO_SETTINGS,
  DEFAULT_ROTATION,
  type ChatMessage,
  type ChatModerator,
  type ChatSanction,
  type DjSession,
  type ListenerSample,
  type SystemEvent,
  type Invoice,
  type Payment,
  type Plan,
  type PmBlock,
  type PrivateMessage,
  type Programme,
  type RadioDomain,
  type Subscription,
  type PlayHistoryEntry,
  type Playlist,
  type PlaylistTrackEntry,
  type Radio,
  type RadioDj,
  type SongRequest,
  type Track,
  type User,
} from '@servidor-radio/shared';

export interface UserRecord extends User {
  passwordHash: string;
}

/** Locutor com o hash da password harbor (nunca sai da API). */
export interface RadioDjRecord extends RadioDj {
  passwordHash: string;
}

export interface LoginAttempt {
  email: string;
  ip: string;
  success: boolean;
  createdAt: string;
}

export interface Store {
  kind: 'memory' | 'postgres';
  /** Verifica a ligação à base de dados (página de estado). */
  ping(): Promise<boolean>;
  countUsers(): Promise<number>;
  createUser(
    input: Omit<UserRecord, 'id' | 'createdAt' | 'resellerId' | 'planId' | 'quotaOverride' | 'quotaOverrideBy' | 'quotaOverrideAt' | 'resellerLimits'> &
      Partial<Pick<UserRecord, 'resellerId' | 'planId' | 'quotaOverride' | 'quotaOverrideBy' | 'quotaOverrideAt' | 'resellerLimits'>>,
  ): Promise<UserRecord>;
  listUsers(): Promise<UserRecord[]>;
  updateUser(id: string, patch: Partial<UserRecord>): Promise<UserRecord | null>;
  findUserByEmail(email: string): Promise<UserRecord | null>;
  findUserById(id: string): Promise<UserRecord | null>;
  createRadio(input: Omit<Radio, 'id' | 'createdAt' | 'updatedAt'>): Promise<Radio>;
  listRadios(ownerId?: string): Promise<Radio[]>;
  findRadioById(id: string): Promise<Radio | null>;
  findRadioBySlug(slug: string): Promise<Radio | null>;
  updateRadio(id: string, patch: Partial<Radio>): Promise<Radio | null>;
  deleteRadio(id: string): Promise<boolean>;
  listTracks(radioId: string): Promise<Track[]>;
  createTrack(input: Omit<Track, 'id' | 'createdAt'>): Promise<Track>;
  findTrackById(id: string): Promise<Track | null>;
  updateTrack(id: string, patch: Partial<Track>): Promise<Track | null>;
  deleteTrack(id: string): Promise<boolean>;
  /** Bytes ocupados pela biblioteca da rádio (áudio + capas). */
  diskUsageBytes(radioId: string): Promise<number>;
  listRequests(radioId: string): Promise<SongRequest[]>;
  createRequest(
    input: Omit<SongRequest, 'id' | 'createdAt' | 'updatedAt' | 'playedAt'> &
      Partial<Pick<SongRequest, 'playedAt'>>,
  ): Promise<SongRequest>;
  findRequestById(id: string): Promise<SongRequest | null>;
  updateRequest(id: string, patch: Partial<SongRequest>): Promise<SongRequest | null>;
  listChat(radioId: string, limit: number): Promise<ChatMessage[]>;
  createChatMessage(input: Omit<ChatMessage, 'id' | 'createdAt'>): Promise<ChatMessage>;
  findChatMessageById(id: string): Promise<ChatMessage | null>;
  /** Apaga (soft-delete) uma mensagem: corpo substituído, registo mantido. */
  deleteChatMessage(id: string): Promise<ChatMessage | null>;
  /** Remove mensagens mais antigas que a data (retenção). Devolve quantas. */
  pruneChat(radioId: string, olderThanIso: string): Promise<number>;
  /* Moderação de chat (Fase 3/4) */
  listModerators(radioId: string): Promise<ChatModerator[]>;
  addModerator(input: Omit<ChatModerator, 'id' | 'createdAt'>): Promise<ChatModerator>;
  removeModerator(radioId: string, userId: string): Promise<boolean>;
  isModerator(radioId: string, userId: string): Promise<boolean>;
  listSanctions(radioId: string): Promise<ChatSanction[]>;
  createSanction(input: Omit<ChatSanction, 'id' | 'createdAt'>): Promise<ChatSanction>;
  deleteSanction(id: string): Promise<boolean>;
  /** Sanção ativa (mute/ban) para a conta e/ou IP, se existir. */
  findActiveSanction(
    radioId: string,
    kind: 'mute' | 'ban',
    userId: string | null,
    ip: string | null,
  ): Promise<ChatSanction | null>;
  /** Faixas da playlist predefinida da rádio (vazio = usar toda a biblioteca). */
  listDefaultPlaylistTracks(radioId: string): Promise<Track[]>;
  addPlayHistory(
    input: Omit<PlayHistoryEntry, 'id' | 'playedAt'> & Partial<Pick<PlayHistoryEntry, 'playedAt'>>,
  ): Promise<PlayHistoryEntry>;
  listPlayHistory(radioId: string, limit: number): Promise<PlayHistoryEntry[]>;
  /* Playlists e rotação */
  listPlaylists(radioId: string): Promise<Playlist[]>;
  createPlaylist(input: Omit<Playlist, 'id' | 'createdAt' | 'updatedAt'>): Promise<Playlist>;
  findPlaylistById(id: string): Promise<Playlist | null>;
  updatePlaylist(id: string, patch: Partial<Playlist>): Promise<Playlist | null>;
  deletePlaylist(id: string): Promise<boolean>;
  listPlaylistTracks(playlistId: string): Promise<PlaylistTrackEntry[]>;
  /** Substitui as faixas da playlist (ordem do array = posição). */
  setPlaylistTracks(
    playlistId: string,
    entries: { trackId: string; weight: number }[],
  ): Promise<void>;
  getDefaultPlaylist(radioId: string): Promise<Playlist | null>;
  /* Locutores */
  listDjs(radioId: string): Promise<RadioDjRecord[]>;
  createDj(input: Omit<RadioDjRecord, 'id' | 'createdAt' | 'updatedAt'>): Promise<RadioDjRecord>;
  findDjById(id: string): Promise<RadioDjRecord | null>;
  findDjByUsername(radioId: string, username: string): Promise<RadioDjRecord | null>;
  updateDj(id: string, patch: Partial<RadioDjRecord>): Promise<RadioDjRecord | null>;
  deleteDj(id: string): Promise<boolean>;
  createDjSession(input: Omit<DjSession, 'id'>): Promise<DjSession>;
  /** Fecha a sessão aberta do locutor (ou qualquer aberta da rádio). */
  closeOpenDjSession(radioId: string, username?: string): Promise<DjSession | null>;
  listDjSessions(radioId: string, limit: number): Promise<DjSession[]>;
  /* Estatísticas, eventos e segurança (Fase 5) */
  addListenerSample(input: {
    radioId: string;
    listeners: number;
    sampledAt?: string;
  }): Promise<ListenerSample>;
  listListenerSamples(radioIds: string[], fromIso: string, toIso: string): Promise<ListenerSample[]>;
  /** Remove amostras mais antigas que a data (retenção). Devolve quantas. */
  pruneListenerSamples(olderThanIso: string): Promise<number>;
  addSystemEvent(input: Omit<SystemEvent, 'id' | 'createdAt'>): Promise<SystemEvent>;
  listSystemEvents(limit: number, radioId?: string): Promise<SystemEvent[]>;
  recordLoginAttempt(input: Omit<LoginAttempt, 'createdAt'>): Promise<void>;
  /** Falhas de login recentes da conta e/ou do IP (bloqueio progressivo). */
  listLoginFailures(email: string, ip: string, sinceIso: string): Promise<LoginAttempt[]>;
  pruneLoginAttempts(olderThanIso: string): Promise<number>;
  listPlayHistoryInPeriod(radioIds: string[], fromIso: string, toIso: string): Promise<PlayHistoryEntry[]>;
  listRequestsInPeriod(radioIds: string[], fromIso: string, toIso: string): Promise<SongRequest[]>;
  listDjSessionsInPeriod(radioIds: string[], fromIso: string, toIso: string): Promise<DjSession[]>;
  /* Comercial, domínios, grelha e PMs (Fase 6) */
  listPlans(): Promise<Plan[]>;
  createPlan(input: Omit<Plan, 'id' | 'createdAt' | 'updatedAt'>): Promise<Plan>;
  findPlanById(id: string): Promise<Plan | null>;
  updatePlan(id: string, patch: Partial<Plan>): Promise<Plan | null>;
  deletePlan(id: string): Promise<boolean>;
  listSubscriptions(): Promise<Subscription[]>;
  createSubscription(input: Omit<Subscription, 'id' | 'createdAt' | 'updatedAt'>): Promise<Subscription>;
  findSubscriptionById(id: string): Promise<Subscription | null>;
  findSubscriptionByUser(userId: string): Promise<Subscription | null>;
  updateSubscription(id: string, patch: Partial<Subscription>): Promise<Subscription | null>;
  listInvoices(): Promise<Invoice[]>;
  /** Atribui o número sequencial atomicamente (sem buracos). */
  createInvoice(input: Omit<Invoice, 'id' | 'number' | 'createdAt' | 'updatedAt'>): Promise<Invoice>;
  findInvoiceById(id: string): Promise<Invoice | null>;
  updateInvoice(id: string, patch: Partial<Invoice>): Promise<Invoice | null>;
  listPayments(): Promise<Payment[]>;
  createPayment(input: Omit<Payment, 'id' | 'createdAt'>): Promise<Payment>;
  listDomains(radioId?: string): Promise<RadioDomain[]>;
  createDomain(input: Omit<RadioDomain, 'id' | 'createdAt' | 'updatedAt'>): Promise<RadioDomain>;
  findDomainById(id: string): Promise<RadioDomain | null>;
  findDomainByName(domain: string): Promise<RadioDomain | null>;
  updateDomain(id: string, patch: Partial<RadioDomain>): Promise<RadioDomain | null>;
  deleteDomain(id: string): Promise<boolean>;
  listProgrammes(radioId: string): Promise<Programme[]>;
  createProgramme(input: Omit<Programme, 'id' | 'createdAt' | 'updatedAt'>): Promise<Programme>;
  findProgrammeById(id: string): Promise<Programme | null>;
  updateProgramme(id: string, patch: Partial<Programme>): Promise<Programme | null>;
  deleteProgramme(id: string): Promise<boolean>;
  createPrivateMessage(input: Omit<PrivateMessage, 'id' | 'createdAt'>): Promise<PrivateMessage>;
  findPrivateMessageById(id: string): Promise<PrivateMessage | null>;
  updatePrivateMessage(id: string, patch: Partial<PrivateMessage>): Promise<PrivateMessage | null>;
  listPrivateMessages(radioId: string): Promise<PrivateMessage[]>;
  listPmBlocks(radioId: string, userId: string): Promise<PmBlock[]>;
  createPmBlock(input: Omit<PmBlock, 'id' | 'createdAt'>): Promise<PmBlock>;
  deletePmBlock(radioId: string, userId: string, blockedUserId: string): Promise<boolean>;
}

const now = () => new Date().toISOString();

export function normalizeUser(user: UserRecord): UserRecord {
  const limits = typeof user.resellerLimits === 'string'
    ? (JSON.parse(user.resellerLimits) as UserRecord['resellerLimits'])
    : user.resellerLimits;
  return {
    ...user,
    resellerId: user.resellerId ?? null,
    planId: user.planId ?? null,
    quotaOverride: user.quotaOverride ?? false,
    quotaOverrideBy: user.quotaOverrideBy ?? null,
    quotaOverrideAt: user.quotaOverrideAt ?? null,
    resellerLimits: limits ?? null,
  };
}

export function normalizePlan(plan: Plan): Plan {
  const limits = typeof plan.limits === 'string' ? (JSON.parse(plan.limits) as Plan['limits']) : plan.limits;
  return { ...plan, limits, priceMonthlyCents: Number(plan.priceMonthlyCents), priceYearlyCents: Number(plan.priceYearlyCents) };
}

/** Preenche defaults de campos novos em registos antigos/legados. */
export function normalizeRadio(radio: Radio): Radio {
  const settings =
    typeof radio.settings === 'string'
      ? (JSON.parse(radio.settings) as Radio['settings'])
      : radio.settings;
  return {
    ...radio,
    timezone: radio.timezone || 'Europe/Lisbon',
    allowDjOutsideSchedule: radio.allowDjOutsideSchedule ?? false,
    settings: { ...DEFAULT_RADIO_SETTINGS, ...(settings ?? {}) },
  };
}

export function normalizeRequest(request: SongRequest): SongRequest {
  return {
    ...request,
    trackTitle: request.trackTitle ?? null,
    trackArtist: request.trackArtist ?? null,
    requestedByUserId: request.requestedByUserId ?? null,
    requesterKey: request.requesterKey ?? null,
    updatedAt: request.updatedAt ?? request.createdAt,
    playedAt: request.playedAt ?? null,
  };
}

const LEGACY_CHAT_ROLES: Record<string, ChatMessage['authorRole']> = {
  admin: 'admin',
  cliente: 'dono',
  locutor: 'locutor',
  ouvinte: 'ouvinte',
};

export function normalizeChatMessage(message: ChatMessage): ChatMessage {
  const mentions =
    typeof message.mentions === 'string'
      ? (JSON.parse(message.mentions) as string[])
      : message.mentions;
  return {
    ...message,
    authorRole: LEGACY_CHAT_ROLES[message.authorRole] ?? message.authorRole ?? 'ouvinte',
    authorId: message.authorId ?? null,
    avatarColor: message.avatarColor || '#1db954',
    isSystem: message.isSystem ?? false,
    mentions: mentions ?? [],
    deleted: message.deleted ?? false,
  };
}

export function normalizeTrack(track: Track): Track {
  return {
    ...track,
    coverPath: track.coverPath ?? null,
    originalFilename: track.originalFilename ?? null,
    sizeBytes: Number(track.sizeBytes ?? 0),
    bitrateKbps: track.bitrateKbps ?? null,
    format: track.format ?? null,
    contentHash: track.contentHash ?? null,
  };
}

export function normalizePlaylist(playlist: Playlist): Playlist {
  const rotation =
    typeof playlist.rotation === 'string'
      ? (JSON.parse(playlist.rotation) as Playlist['rotation'])
      : playlist.rotation;
  return {
    ...playlist,
    isJingles: playlist.isJingles ?? false,
    rotation: { ...DEFAULT_ROTATION, ...(rotation ?? {}) },
  };
}

export function normalizeDj(dj: RadioDjRecord): RadioDjRecord {
  const schedules =
    typeof dj.schedules === 'string'
      ? (JSON.parse(dj.schedules) as RadioDjRecord['schedules'])
      : dj.schedules;
  const { harborPasswordHash: _legacy, ...clean } = dj as RadioDjRecord & {
    harborPasswordHash?: string;
  };
  return {
    ...clean,
    username: (dj.username || dj.displayName || '').toLowerCase(),
    active: dj.active ?? true,
    schedules: schedules ?? [],
  };
}

export function publicDj(dj: RadioDjRecord): RadioDj {
  const { passwordHash: _ignored, ...rest } = normalizeDj(dj);
  return rest;
}

/** Armazenamento em memória: desenvolvimento e testes sem base de dados. */
export class MemoryStore implements Store {
  kind = 'memory' as const;
  private users = new Map<string, UserRecord>();
  private radios = new Map<string, Radio>();
  private tracks: Track[] = [];
  private requests: SongRequest[] = [];
  private chat: ChatMessage[] = [];
  private history: PlayHistoryEntry[] = [];
  private playlists = new Map<string, Playlist>();
  private playlistTracks = new Map<string, { trackId: string; position: number; weight: number }[]>();
  private djs = new Map<string, RadioDjRecord>();
  private djSessions: DjSession[] = [];
  private moderators: ChatModerator[] = [];
  private sanctions: ChatSanction[] = [];
  private listenerSamples: ListenerSample[] = [];
  private systemEvents: SystemEvent[] = [];
  private loginAttempts: LoginAttempt[] = [];
  private plans = new Map<string, Plan>();
  private subscriptions = new Map<string, Subscription>();
  private invoices: Invoice[] = [];
  private invoiceCounter = 0;
  private payments: Payment[] = [];
  private domains = new Map<string, RadioDomain>();
  private programmes = new Map<string, Programme>();
  private privateMessages: PrivateMessage[] = [];
  private pmBlocks: PmBlock[] = [];

  async ping() {
    return true;
  }
  async countUsers() {
    return this.users.size;
  }
  async createUser(input: Parameters<Store['createUser']>[0]) {
    const user = normalizeUser({
      resellerId: null, planId: null, quotaOverride: false,
      quotaOverrideBy: null, quotaOverrideAt: null, resellerLimits: null,
      ...input, id: randomUUID(), createdAt: now(),
    } as UserRecord);
    this.users.set(user.id, user);
    return user;
  }
  async listUsers() { return [...this.users.values()].map(normalizeUser); }
  async updateUser(id: string, patch: Partial<UserRecord>) {
    const current = this.users.get(id);
    if (!current) return null;
    const updated = normalizeUser({ ...current, ...patch, id });
    this.users.set(id, updated);
    return updated;
  }
  async findUserByEmail(email: string) {
    const u=[...this.users.values()].find((x) => x.email === email.toLowerCase()); return u ? normalizeUser(u) : null;
  }
  async findUserById(id: string) {
    const u = this.users.get(id);
    return u ? normalizeUser(u) : null;
  }
  async createRadio(input: Omit<Radio, 'id' | 'createdAt' | 'updatedAt'>) {
    const radio = normalizeRadio({ ...input, id: randomUUID(), createdAt: now(), updatedAt: now() });
    this.radios.set(radio.id, radio);
    return radio;
  }
  async listRadios(ownerId?: string) {
    return [...this.radios.values()].filter((r) => !ownerId || r.ownerId === ownerId);
  }
  async findRadioById(id: string) {
    return this.radios.get(id) ?? null;
  }
  async findRadioBySlug(slug: string) {
    return [...this.radios.values()].find((r) => r.slug === slug) ?? null;
  }
  async updateRadio(id: string, patch: Partial<Radio>) {
    const current = this.radios.get(id);
    if (!current) return null;
    const updated = normalizeRadio({ ...current, ...patch, id, updatedAt: now() });
    this.radios.set(id, updated);
    return updated;
  }
  async deleteRadio(id: string) {
    this.tracks = this.tracks.filter((t) => t.radioId !== id);
    for (const playlist of [...this.playlists.values()]) {
      if (playlist.radioId === id) {
        this.playlists.delete(playlist.id);
        this.playlistTracks.delete(playlist.id);
      }
    }
    for (const dj of [...this.djs.values()]) {
      if (dj.radioId === id) this.djs.delete(dj.id);
    }
    this.djSessions = this.djSessions.filter((s) => s.radioId !== id);
    this.chat = this.chat.filter((m) => m.radioId !== id);
    this.requests = this.requests.filter((r) => r.radioId !== id);
    this.moderators = this.moderators.filter((m) => m.radioId !== id);
    this.sanctions = this.sanctions.filter((x) => x.radioId !== id);
    this.listenerSamples = this.listenerSamples.filter((x) => x.radioId !== id);
    this.history = this.history.filter((h) => h.radioId !== id);
    for (const d of [...this.domains.values()]) if (d.radioId === id) this.domains.delete(d.id);
    for (const pr of [...this.programmes.values()]) if (pr.radioId === id) this.programmes.delete(pr.id);
    this.privateMessages = this.privateMessages.filter((m) => m.radioId !== id);
    this.pmBlocks = this.pmBlocks.filter((b) => b.radioId !== id);
    return this.radios.delete(id);
  }
  async listTracks(radioId: string) {
    return this.tracks.filter((t) => t.radioId === radioId);
  }
  async createTrack(input: Omit<Track, 'id' | 'createdAt'>) {
    const track = normalizeTrack({ ...input, id: randomUUID(), createdAt: now() });
    this.tracks.push(track);
    return track;
  }
  async findTrackById(id: string) {
    return this.tracks.find((t) => t.id === id) ?? null;
  }
  async updateTrack(id: string, patch: Partial<Track>) {
    const index = this.tracks.findIndex((t) => t.id === id);
    if (index < 0) return null;
    const updated = normalizeTrack({ ...this.tracks[index], ...patch, id });
    this.tracks[index] = updated;
    return updated;
  }
  async deleteTrack(id: string) {
    const before = this.tracks.length;
    this.tracks = this.tracks.filter((t) => t.id !== id);
    for (const [playlistId, entries] of this.playlistTracks) {
      this.playlistTracks.set(
        playlistId,
        entries.filter((e) => e.trackId !== id),
      );
    }
    return this.tracks.length < before;
  }
  async diskUsageBytes(radioId: string) {
    return this.tracks
      .filter((t) => t.radioId === radioId)
      .reduce((sum, t) => sum + Number(t.sizeBytes ?? 0), 0);
  }
  async listRequests(radioId: string) {
    return this.requests
      .filter((r) => r.radioId === radioId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, 100);
  }
  async createRequest(
    input: Omit<SongRequest, 'id' | 'createdAt' | 'updatedAt' | 'playedAt'> &
      Partial<Pick<SongRequest, 'playedAt'>>,
  ) {
    const req = normalizeRequest({
      ...input,
      playedAt: input.playedAt ?? null,
      id: randomUUID(),
      createdAt: now(),
      updatedAt: now(),
    });
    this.requests.push(req);
    return req;
  }
  async findRequestById(id: string) {
    return this.requests.find((r) => r.id === id) ?? null;
  }
  async updateRequest(id: string, patch: Partial<SongRequest>) {
    const index = this.requests.findIndex((r) => r.id === id);
    if (index < 0) return null;
    const updated = normalizeRequest({
      ...this.requests[index],
      ...patch,
      id,
      updatedAt: now(),
    });
    this.requests[index] = updated;
    return updated;
  }
  async listChat(radioId: string, limit: number) {
    return this.chat.filter((m) => m.radioId === radioId).slice(-limit);
  }
  async createChatMessage(input: Omit<ChatMessage, 'id' | 'createdAt'>) {
    const msg = normalizeChatMessage({ ...input, id: randomUUID(), createdAt: now() });
    this.chat.push(msg);
    return msg;
  }
  async findChatMessageById(id: string) {
    return this.chat.find((m) => m.id === id) ?? null;
  }
  async deleteChatMessage(id: string) {
    const msg = this.chat.find((m) => m.id === id);
    if (!msg) return null;
    msg.deleted = true;
    msg.body = '🚫 mensagem removida pela moderação';
    msg.mentions = [];
    return msg;
  }
  async pruneChat(radioId: string, olderThanIso: string) {
    const before = this.chat.length;
    this.chat = this.chat.filter(
      (m) => !(m.radioId === radioId && m.createdAt < olderThanIso),
    );
    return before - this.chat.length;
  }

  /* Moderação de chat */
  async listModerators(radioId: string) {
    return this.moderators.filter((m) => m.radioId === radioId);
  }
  async addModerator(input: Omit<ChatModerator, 'id' | 'createdAt'>) {
    const existing = this.moderators.find(
      (m) => m.radioId === input.radioId && m.userId === input.userId,
    );
    if (existing) return existing;
    const moderator: ChatModerator = { ...input, id: randomUUID(), createdAt: now() };
    this.moderators.push(moderator);
    return moderator;
  }
  async removeModerator(radioId: string, userId: string) {
    const before = this.moderators.length;
    this.moderators = this.moderators.filter(
      (m) => !(m.radioId === radioId && m.userId === userId),
    );
    return this.moderators.length < before;
  }
  async isModerator(radioId: string, userId: string) {
    return this.moderators.some((m) => m.radioId === radioId && m.userId === userId);
  }
  async listSanctions(radioId: string) {
    return this.sanctions
      .filter((x) => x.radioId === radioId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  async createSanction(input: Omit<ChatSanction, 'id' | 'createdAt'>) {
    const sanction: ChatSanction = { ...input, id: randomUUID(), createdAt: now() };
    this.sanctions.push(sanction);
    return sanction;
  }
  async deleteSanction(id: string) {
    const before = this.sanctions.length;
    this.sanctions = this.sanctions.filter((x) => x.id !== id);
    return this.sanctions.length < before;
  }
  async findActiveSanction(
    radioId: string,
    kind: 'mute' | 'ban',
    userId: string | null,
    ip: string | null,
  ) {
    const nowIso = now();
    return (
      this.sanctions.find(
        (x) =>
          x.radioId === radioId &&
          x.kind === kind &&
          (!x.expiresAt || x.expiresAt > nowIso) &&
          ((userId && x.userId === userId) || (ip && x.ip === ip)),
      ) ?? null
    );
  }
  async listDefaultPlaylistTracks(radioId: string) {
    const playlist = await this.getDefaultPlaylist(radioId);
    if (!playlist) return [];
    return (await this.listPlaylistTracks(playlist.id)).map((e) => e.track);
  }
  async addPlayHistory(
    input: Omit<PlayHistoryEntry, 'id' | 'playedAt'> & Partial<Pick<PlayHistoryEntry, 'playedAt'>>,
  ) {
    const entry: PlayHistoryEntry = { ...input, id: randomUUID(), playedAt: input.playedAt ?? now() };
    this.history.push(entry);
    return entry;
  }
  async listPlayHistory(radioId: string, limit: number) {
    return this.history.filter((h) => h.radioId === radioId).slice(-limit).reverse();
  }

  /* Playlists */
  async listPlaylists(radioId: string) {
    return [...this.playlists.values()].filter((p) => p.radioId === radioId);
  }
  async createPlaylist(input: Omit<Playlist, 'id' | 'createdAt' | 'updatedAt'>) {
    const playlist = normalizePlaylist({
      ...input,
      id: randomUUID(),
      createdAt: now(),
      updatedAt: now(),
    });
    if (playlist.isDefault) this.unsetDefault(playlist.radioId);
    this.playlists.set(playlist.id, playlist);
    this.playlistTracks.set(playlist.id, []);
    return playlist;
  }
  async findPlaylistById(id: string) {
    return this.playlists.get(id) ?? null;
  }
  async updatePlaylist(id: string, patch: Partial<Playlist>) {
    const current = this.playlists.get(id);
    if (!current) return null;
    const updated = normalizePlaylist({ ...current, ...patch, id, updatedAt: now() });
    if (updated.isDefault) this.unsetDefault(updated.radioId, id);
    this.playlists.set(id, updated);
    return updated;
  }
  private unsetDefault(radioId: string, exceptId?: string) {
    for (const playlist of this.playlists.values()) {
      if (playlist.radioId === radioId && playlist.id !== exceptId && playlist.isDefault) {
        this.playlists.set(playlist.id, { ...playlist, isDefault: false });
      }
    }
  }
  async deletePlaylist(id: string) {
    this.playlistTracks.delete(id);
    return this.playlists.delete(id);
  }
  async listPlaylistTracks(playlistId: string) {
    const entries = [...(this.playlistTracks.get(playlistId) ?? [])].sort(
      (a, b) => a.position - b.position,
    );
    const out: PlaylistTrackEntry[] = [];
    for (const entry of entries) {
      const track = this.tracks.find((t) => t.id === entry.trackId);
      if (track) out.push({ track, position: entry.position, weight: entry.weight });
    }
    return out;
  }
  async setPlaylistTracks(playlistId: string, entries: { trackId: string; weight: number }[]) {
    this.playlistTracks.set(
      playlistId,
      entries.map((e, i) => ({ trackId: e.trackId, position: i, weight: e.weight })),
    );
  }
  async getDefaultPlaylist(radioId: string) {
    return (
      [...this.playlists.values()].find((p) => p.radioId === radioId && p.isDefault) ?? null
    );
  }

  /* Locutores */
  async listDjs(radioId: string) {
    return [...this.djs.values()].filter((d) => d.radioId === radioId);
  }
  async createDj(input: Omit<RadioDjRecord, 'id' | 'createdAt' | 'updatedAt'>) {
    const dj = normalizeDj({ ...input, id: randomUUID(), createdAt: now(), updatedAt: now() });
    this.djs.set(dj.id, dj);
    return dj;
  }
  async findDjById(id: string) {
    return this.djs.get(id) ?? null;
  }
  async findDjByUsername(radioId: string, username: string) {
    return (
      [...this.djs.values()].find(
        (d) => d.radioId === radioId && d.username === username.toLowerCase(),
      ) ?? null
    );
  }
  async updateDj(id: string, patch: Partial<RadioDjRecord>) {
    const current = this.djs.get(id);
    if (!current) return null;
    const updated = normalizeDj({ ...current, ...patch, id, updatedAt: now() });
    this.djs.set(id, updated);
    return updated;
  }
  async deleteDj(id: string) {
    return this.djs.delete(id);
  }
  async createDjSession(input: Omit<DjSession, 'id'>) {
    const session: DjSession = { ...input, id: randomUUID() };
    this.djSessions.push(session);
    return session;
  }
  async closeOpenDjSession(radioId: string, username?: string) {
    const open = [...this.djSessions]
      .reverse()
      .find(
        (s) =>
          s.radioId === radioId &&
          !s.endedAt &&
          (!username || s.username === username.toLowerCase()),
      );
    if (!open) return null;
    open.endedAt = now();
    open.durationSeconds = Math.max(
      0,
      Math.round((Date.parse(open.endedAt) - Date.parse(open.startedAt)) / 1000),
    );
    return open;
  }
  async listDjSessions(radioId: string, limit: number) {
    return this.djSessions.filter((s) => s.radioId === radioId).slice(-limit).reverse();
  }

  /* Estatísticas, eventos e segurança (Fase 5) */
  async addListenerSample(input: { radioId: string; listeners: number; sampledAt?: string }) {
    const sample: ListenerSample = {
      id: randomUUID(),
      radioId: input.radioId,
      listeners: input.listeners,
      sampledAt: input.sampledAt ?? now(),
    };
    this.listenerSamples.push(sample);
    return sample;
  }
  async listListenerSamples(radioIds: string[], fromIso: string, toIso: string) {
    return this.listenerSamples
      .filter((x) => radioIds.includes(x.radioId) && x.sampledAt >= fromIso && x.sampledAt <= toIso)
      .sort((a, b) => a.sampledAt.localeCompare(b.sampledAt));
  }
  async pruneListenerSamples(olderThanIso: string) {
    const before = this.listenerSamples.length;
    this.listenerSamples = this.listenerSamples.filter((x) => x.sampledAt >= olderThanIso);
    return before - this.listenerSamples.length;
  }
  async addSystemEvent(input: Omit<SystemEvent, 'id' | 'createdAt'>) {
    const event: SystemEvent = { ...input, id: randomUUID(), createdAt: now() };
    this.systemEvents.push(event);
    if (this.systemEvents.length > 5000) {
      this.systemEvents = this.systemEvents.slice(-5000);
    }
    return event;
  }
  async listSystemEvents(limit: number, radioId?: string) {
    return this.systemEvents
      .filter((e) => !radioId || e.radioId === radioId)
      .slice(-limit)
      .reverse();
  }
  async recordLoginAttempt(input: Omit<LoginAttempt, 'createdAt'>) {
    this.loginAttempts.push({ ...input, email: input.email.toLowerCase(), createdAt: now() });
  }
  async listLoginFailures(email: string, ip: string, sinceIso: string) {
    // Só falhas depois do último sucesso (da conta ou do IP) contam:
    // um login certo prova que não é um ataque e repõe a contagem.
    const attempts = this.loginAttempts.filter((a) => a.createdAt >= sinceIso);
    const lastSuccess = attempts
      .filter((a) => a.success && (a.email === email.toLowerCase() || a.ip === ip))
      .map((a) => a.createdAt)
      .sort()
      .pop();
    return attempts.filter(
      (a) =>
        !a.success &&
        (a.email === email.toLowerCase() || a.ip === ip) &&
        (!lastSuccess || a.createdAt > lastSuccess),
    );
  }
  async pruneLoginAttempts(olderThanIso: string) {
    const before = this.loginAttempts.length;
    this.loginAttempts = this.loginAttempts.filter((a) => a.createdAt >= olderThanIso);
    return before - this.loginAttempts.length;
  }
  async listPlayHistoryInPeriod(radioIds: string[], fromIso: string, toIso: string) {
    return this.history
      .filter((h) => radioIds.includes(h.radioId) && h.playedAt >= fromIso && h.playedAt <= toIso)
      .sort((a, b) => a.playedAt.localeCompare(b.playedAt));
  }
  async listRequestsInPeriod(radioIds: string[], fromIso: string, toIso: string) {
    return this.requests
      .filter((r) => radioIds.includes(r.radioId) && r.createdAt >= fromIso && r.createdAt <= toIso)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }
  async listDjSessionsInPeriod(radioIds: string[], fromIso: string, toIso: string) {
    return this.djSessions
      .filter((x) => radioIds.includes(x.radioId) && x.startedAt >= fromIso && x.startedAt <= toIso)
      .sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  }
  /* Comercial, domínios, grelha e PMs (Fase 6) */
  async listPlans() { return [...this.plans.values()].map(normalizePlan); }
  async createPlan(input: Omit<Plan, 'id' | 'createdAt' | 'updatedAt'>) {
    const plan = normalizePlan({ ...input, id: randomUUID(), createdAt: now(), updatedAt: now() });
    this.plans.set(plan.id, plan); return plan;
  }
  async findPlanById(id: string) { const p=this.plans.get(id); return p?normalizePlan(p):null; }
  async updatePlan(id: string, patch: Partial<Plan>) {
    const cur=this.plans.get(id); if(!cur) return null;
    const updated=normalizePlan({...cur,...patch,id,updatedAt:now()}); this.plans.set(id,updated); return updated;
  }
  async deletePlan(id: string) { return this.plans.delete(id); }
  async listSubscriptions() { return [...this.subscriptions.values()]; }
  async createSubscription(input: Omit<Subscription, 'id' | 'createdAt' | 'updatedAt'>) {
    const sub={...input,id:randomUUID(),createdAt:now(),updatedAt:now()}; this.subscriptions.set(sub.id,sub); return sub;
  }
  async findSubscriptionById(id: string) { return this.subscriptions.get(id) ?? null; }
  async findSubscriptionByUser(userId: string) {
    return [...this.subscriptions.values()].filter(s=>s.userId===userId)
      .sort((a,b)=>b.createdAt.localeCompare(a.createdAt))[0] ?? null;
  }
  async updateSubscription(id: string, patch: Partial<Subscription>) {
    const cur=this.subscriptions.get(id); if(!cur) return null;
    const updated={...cur,...patch,id,updatedAt:now()}; this.subscriptions.set(id,updated); return updated;
  }
  async listInvoices() { return [...this.invoices].sort((a,b)=>a.number-b.number); }
  async createInvoice(input: Omit<Invoice, 'id' | 'number' | 'createdAt' | 'updatedAt'>) {
    this.invoiceCounter += 1;
    const invoice: Invoice={...input,number:this.invoiceCounter,id:randomUUID(),createdAt:now(),updatedAt:now()};
    this.invoices.push(invoice); return invoice;
  }
  async findInvoiceById(id: string) { return this.invoices.find(i=>i.id===id) ?? null; }
  async updateInvoice(id: string, patch: Partial<Invoice>) {
    const idx=this.invoices.findIndex(i=>i.id===id); if(idx<0) return null;
    const updated={...this.invoices[idx],...patch,id,number:this.invoices[idx].number,updatedAt:now()};
    this.invoices[idx]=updated; return updated;
  }
  async listPayments() { return [...this.payments]; }
  async createPayment(input: Omit<Payment, 'id' | 'createdAt'>) {
    const payment={...input,id:randomUUID(),createdAt:now()}; this.payments.push(payment); return payment;
  }
  async listDomains(radioId?: string) {
    return [...this.domains.values()].filter(d=>!radioId||d.radioId===radioId);
  }
  async createDomain(input: Omit<RadioDomain, 'id' | 'createdAt' | 'updatedAt'>) {
    const domain={...input,domain:input.domain.toLowerCase(),id:randomUUID(),createdAt:now(),updatedAt:now()};
    this.domains.set(domain.id,domain); return domain;
  }
  async findDomainById(id: string) { return this.domains.get(id) ?? null; }
  async findDomainByName(domain: string) {
    return [...this.domains.values()].find(d=>d.domain===domain.toLowerCase()) ?? null;
  }
  async updateDomain(id: string, patch: Partial<RadioDomain>) {
    const cur=this.domains.get(id); if(!cur) return null;
    const updated={...cur,...patch,id,updatedAt:now()}; this.domains.set(id,updated); return updated;
  }
  async deleteDomain(id: string) { return this.domains.delete(id); }
  async listProgrammes(radioId: string) {
    return [...this.programmes.values()].filter(p=>p.radioId===radioId)
      .sort((a,b)=>a.dayOfWeek-b.dayOfWeek||a.startTime.localeCompare(b.startTime));
  }
  async createProgramme(input: Omit<Programme, 'id' | 'createdAt' | 'updatedAt'>) {
    const programme={...input,id:randomUUID(),createdAt:now(),updatedAt:now()};
    this.programmes.set(programme.id,programme); return programme;
  }
  async findProgrammeById(id: string) { return this.programmes.get(id) ?? null; }
  async updateProgramme(id: string, patch: Partial<Programme>) {
    const cur=this.programmes.get(id); if(!cur) return null;
    const updated={...cur,...patch,id,updatedAt:now()}; this.programmes.set(id,updated); return updated;
  }
  async deleteProgramme(id: string) { return this.programmes.delete(id); }
  async createPrivateMessage(input: Omit<PrivateMessage, 'id' | 'createdAt'>) {
    const msg={...input,id:randomUUID(),createdAt:now()}; this.privateMessages.push(msg); return msg;
  }
  async findPrivateMessageById(id: string) { return this.privateMessages.find(m=>m.id===id) ?? null; }
  async updatePrivateMessage(id: string, patch: Partial<PrivateMessage>) {
    const idx=this.privateMessages.findIndex(m=>m.id===id); if(idx<0) return null;
    const updated={...this.privateMessages[idx],...patch,id}; this.privateMessages[idx]=updated; return updated;
  }
  async listPrivateMessages(radioId: string) {
    return this.privateMessages.filter(m=>m.radioId===radioId)
      .sort((a,b)=>a.createdAt.localeCompare(b.createdAt));
  }
  async listPmBlocks(radioId: string, userId: string) {
    return this.pmBlocks.filter(b=>b.radioId===radioId&&b.userId===userId);
  }
  async createPmBlock(input: Omit<PmBlock, 'id' | 'createdAt'>) {
    const existing=this.pmBlocks.find(b=>b.radioId===input.radioId&&b.userId===input.userId&&b.blockedUserId===input.blockedUserId);
    if(existing) return existing;
    const block={...input,id:randomUUID(),createdAt:now()}; this.pmBlocks.push(block); return block;
  }
  async deletePmBlock(radioId: string, userId: string, blockedUserId: string) {
    const before=this.pmBlocks.length;
    this.pmBlocks=this.pmBlocks.filter(b=>!(b.radioId===radioId&&b.userId===userId&&b.blockedUserId===blockedUserId));
    return this.pmBlocks.length<before;
  }

}

export function publicUser(user: UserRecord): User {
  const { passwordHash: _ignored, ...rest } = normalizeUser(user);
  return rest;
}
