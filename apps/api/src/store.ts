import { randomUUID } from 'node:crypto';
import type { ChatMessage, PlayHistoryEntry, Radio, SongRequest, Track, User } from '@servidor-radio/shared';

export interface UserRecord extends User {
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
  listRequests(radioId: string): Promise<SongRequest[]>;
  createRequest(input: Omit<SongRequest, 'id' | 'createdAt'>): Promise<SongRequest>;
  listChat(radioId: string, limit: number): Promise<ChatMessage[]>;
  createChatMessage(input: Omit<ChatMessage, 'id' | 'createdAt'>): Promise<ChatMessage>;
  /** Faixas da playlist predefinida da rádio (vazio = usar toda a biblioteca). */
  listDefaultPlaylistTracks(radioId: string): Promise<Track[]>;
  addPlayHistory(input: Omit<PlayHistoryEntry, 'id' | 'playedAt'>): Promise<PlayHistoryEntry>;
  listPlayHistory(radioId: string, limit: number): Promise<PlayHistoryEntry[]>;
}

const now = () => new Date().toISOString();

/** Armazenamento em memória: desenvolvimento e testes sem base de dados. */
export class MemoryStore implements Store {
  kind = 'memory' as const;
  private users = new Map<string, UserRecord>();
  private radios = new Map<string, Radio>();
  private tracks: Track[] = [];
  private requests: SongRequest[] = [];
  private chat: ChatMessage[] = [];
  private history: PlayHistoryEntry[] = [];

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
    const radio: Radio = { ...input, id: randomUUID(), createdAt: now(), updatedAt: now() };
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
    const updated = { ...current, ...patch, id, updatedAt: now() };
    this.radios.set(id, updated);
    return updated;
  }
  async deleteRadio(id: string) {
    return this.radios.delete(id);
  }
  async listTracks(radioId: string) {
    return this.tracks.filter((t) => t.radioId === radioId);
  }
  async createTrack(input: Omit<Track, 'id' | 'createdAt'>) {
    const track: Track = { ...input, id: randomUUID(), createdAt: now() };
    this.tracks.push(track);
    return track;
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
  async listDefaultPlaylistTracks(_radioId: string) {
    return [];
  }
  async addPlayHistory(input: Omit<PlayHistoryEntry, 'id' | 'playedAt'>) {
    const entry: PlayHistoryEntry = { ...input, id: randomUUID(), playedAt: now() };
    this.history.push(entry);
    return entry;
  }
  async listPlayHistory(radioId: string, limit: number) {
    return this.history.filter((h) => h.radioId === radioId).slice(-limit).reverse();
  }
}

export function publicUser(user: UserRecord): User {
  const { passwordHash: _ignored, ...rest } = user;
  return rest;
}
