import { randomUUID } from 'node:crypto';
import {
  DEFAULT_ROTATION,
  type ChatMessage,
  type DjSession,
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

export interface Store {
  kind: 'memory' | 'postgres';
  createUser(input: Omit<UserRecord, 'id' | 'createdAt'>): Promise<UserRecord>;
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
  createRequest(input: Omit<SongRequest, 'id' | 'createdAt'>): Promise<SongRequest>;
  listChat(radioId: string, limit: number): Promise<ChatMessage[]>;
  createChatMessage(input: Omit<ChatMessage, 'id' | 'createdAt'>): Promise<ChatMessage>;
  /** Faixas da playlist predefinida da rádio (vazio = usar toda a biblioteca). */
  listDefaultPlaylistTracks(radioId: string): Promise<Track[]>;
  addPlayHistory(input: Omit<PlayHistoryEntry, 'id' | 'playedAt'>): Promise<PlayHistoryEntry>;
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
}

const now = () => new Date().toISOString();

/** Preenche defaults de campos novos em registos antigos/legados. */
export function normalizeRadio(radio: Radio): Radio {
  return {
    ...radio,
    timezone: radio.timezone || 'Europe/Lisbon',
    allowDjOutsideSchedule: radio.allowDjOutsideSchedule ?? false,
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

  async createUser(input: Omit<UserRecord, 'id' | 'createdAt'>) {
    const user: UserRecord = { ...input, id: randomUUID(), createdAt: now() };
    this.users.set(user.id, user);
    return user;
  }
  async findUserByEmail(email: string) {
    return [...this.users.values()].find((u) => u.email === email.toLowerCase()) ?? null;
  }
  async findUserById(id: string) {
    return this.users.get(id) ?? null;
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
    return this.requests.filter((r) => r.radioId === radioId);
  }
  async createRequest(input: Omit<SongRequest, 'id' | 'createdAt'>) {
    const req: SongRequest = { ...input, id: randomUUID(), createdAt: now() };
    this.requests.push(req);
    return req;
  }
  async listChat(radioId: string, limit: number) {
    return this.chat.filter((m) => m.radioId === radioId).slice(-limit);
  }
  async createChatMessage(input: Omit<ChatMessage, 'id' | 'createdAt'>) {
    const msg: ChatMessage = { ...input, id: randomUUID(), createdAt: now() };
    this.chat.push(msg);
    return msg;
  }
  async listDefaultPlaylistTracks(radioId: string) {
    const playlist = await this.getDefaultPlaylist(radioId);
    if (!playlist) return [];
    return (await this.listPlaylistTracks(playlist.id)).map((e) => e.track);
  }
  async addPlayHistory(input: Omit<PlayHistoryEntry, 'id' | 'playedAt'>) {
    const entry: PlayHistoryEntry = { ...input, id: randomUUID(), playedAt: now() };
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
}

export function publicUser(user: UserRecord): User {
  const { passwordHash: _ignored, ...rest } = user;
  return rest;
}
