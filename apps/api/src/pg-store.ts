import pg from 'pg';
import type { ChatMessage, PlayHistoryEntry, Radio, SongRequest, Track } from '@servidor-radio/shared';
import type { Store, UserRecord } from './store.js';

type Row = Record<string, unknown>;

const camel = (s: string) => s.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
const snake = (s: string) => s.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

function fromRow<T>(row: Row): T {
  const out: Row = {};
  for (const [key, value] of Object.entries(row)) {
    out[camel(key)] = value instanceof Date ? value.toISOString() : value;
  }
  return out as T;
}

/** Implementação PostgreSQL do Store (schema em migrations/001_init.sql). */
export class PgStore implements Store {
  kind = 'postgres' as const;
  private pool: pg.Pool;

  constructor(connectionString: string) {
    this.pool = new pg.Pool({ connectionString });
  }

  private async insert<T>(table: string, input: Record<string, unknown>): Promise<T> {
    const entries = Object.entries(input).filter(([, v]) => v !== undefined);
    const columns = entries.map(([k]) => snake(k));
    const placeholders = entries.map((_, i) => `$${i + 1}`);
    const { rows } = await this.pool.query(
      `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${placeholders.join(', ')}) RETURNING *`,
      entries.map(([, v]) => v),
    );
    return fromRow<T>(rows[0]);
  }

  private async one<T>(sql: string, params: unknown[]): Promise<T | null> {
    const { rows } = await this.pool.query(sql, params);
    return rows[0] ? fromRow<T>(rows[0]) : null;
  }

  private async many<T>(sql: string, params: unknown[]): Promise<T[]> {
    const { rows } = await this.pool.query(sql, params);
    return rows.map((r) => fromRow<T>(r));
  }

  createUser(input: Omit<UserRecord, 'id' | 'createdAt'>) {
    return this.insert<UserRecord>('users', { ...input });
  }
  findUserByEmail(email: string) {
    return this.one<UserRecord>('SELECT * FROM users WHERE email = $1', [email.toLowerCase()]);
  }
  findUserById(id: string) {
    return this.one<UserRecord>('SELECT * FROM users WHERE id = $1', [id]);
  }
  createRadio(input: Omit<Radio, 'id' | 'createdAt' | 'updatedAt'>) {
    return this.insert<Radio>('radios', { ...input });
  }
  listRadios(ownerId?: string) {
    return ownerId
      ? this.many<Radio>('SELECT * FROM radios WHERE owner_id = $1 ORDER BY created_at', [ownerId])
      : this.many<Radio>('SELECT * FROM radios ORDER BY created_at', []);
  }
  findRadioById(id: string) {
    return this.one<Radio>('SELECT * FROM radios WHERE id = $1', [id]);
  }
  findRadioBySlug(slug: string) {
    return this.one<Radio>('SELECT * FROM radios WHERE slug = $1', [slug]);
  }
  async updateRadio(id: string, patch: Partial<Radio>) {
    const entries = Object.entries(patch).filter(
      ([k, v]) => v !== undefined && k !== 'id' && k !== 'createdAt',
    );
    if (entries.length === 0) return this.findRadioById(id);
    const sets = entries.map(([k], i) => `${snake(k)} = $${i + 2}`);
    const { rows } = await this.pool.query(
      `UPDATE radios SET ${sets.join(', ')}, updated_at = now() WHERE id = $1 RETURNING *`,
      [id, ...entries.map(([, v]) => v)],
    );
    return rows[0] ? fromRow<Radio>(rows[0]) : null;
  }
  async deleteRadio(id: string) {
    const { rowCount } = await this.pool.query('DELETE FROM radios WHERE id = $1', [id]);
    return (rowCount ?? 0) > 0;
  }
  listTracks(radioId: string) {
    return this.many<Track>('SELECT * FROM tracks WHERE radio_id = $1 ORDER BY created_at', [radioId]);
  }
  createTrack(input: Omit<Track, 'id' | 'createdAt'>) {
    return this.insert<Track>('tracks', { ...input });
  }
  listRequests(radioId: string) {
    return this.many<SongRequest>(
      'SELECT * FROM song_requests WHERE radio_id = $1 ORDER BY created_at DESC LIMIT 100',
      [radioId],
    );
  }
  createRequest(input: Omit<SongRequest, 'id' | 'createdAt'>) {
    return this.insert<SongRequest>('song_requests', { ...input });
  }
  async listChat(radioId: string, limit: number) {
    const rows = await this.many<ChatMessage>(
      'SELECT * FROM chat_messages WHERE radio_id = $1 ORDER BY created_at DESC LIMIT $2',
      [radioId, limit],
    );
    return rows.reverse();
  }
  createChatMessage(input: Omit<ChatMessage, 'id' | 'createdAt'>) {
    return this.insert<ChatMessage>('chat_messages', { ...input });
  }
  listDefaultPlaylistTracks(radioId: string) {
    return this.many<Track>(
      `SELECT t.* FROM tracks t
       JOIN playlist_tracks pt ON pt.track_id = t.id
       JOIN playlists p ON p.id = pt.playlist_id
       WHERE p.radio_id = $1 AND p.is_default = true
       ORDER BY pt.position, t.created_at`,
      [radioId],
    );
  }
  addPlayHistory(input: Omit<PlayHistoryEntry, 'id' | 'playedAt'>) {
    return this.insert<PlayHistoryEntry>('play_history', { ...input });
  }
  listPlayHistory(radioId: string, limit: number) {
    return this.many<PlayHistoryEntry>(
      'SELECT * FROM play_history WHERE radio_id = $1 ORDER BY played_at DESC LIMIT $2',
      [radioId, limit],
    );
  }
}
