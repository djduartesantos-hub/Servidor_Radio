import pg from 'pg';
import type {
  ChatMessage,
  ChatModerator,
  ChatSanction,
  DjSession,
  ListenerSample,
  SystemEvent,
  PlayHistoryEntry,
  Playlist,
  PlaylistTrackEntry,
  Radio,
  SongRequest,
  Track,
  Invoice,
  Payment,
  Plan,
  PmBlock,
  PrivateMessage,
  Programme,
  RadioDomain,
  Subscription,
} from '@servidor-radio/shared';
import {
  normalizeChatMessage,
  normalizeDj,
  normalizePlaylist,
  normalizeRadio,
  normalizeRequest,
  normalizeTrack,
  normalizePlan,
  normalizeUser,
  type LoginAttempt,
  type RadioDjRecord,
  type Store,
  type UserRecord,
} from './store.js';

type Row = Record<string, unknown>;

const camel = (s: string) => s.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
const snake = (s: string) => s.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

function fromRow<T>(row: Row): T {
  const out: Row = {};
  for (const [key, value] of Object.entries(row)) {
    out[camel(key)] =
      value instanceof Date ? value.toISOString() : typeof value === 'string' && /^-?\d+$/.test(value) && key.endsWith('_bytes') ? Number(value) : value;
  }
  return out as T;
}

/** Colunas JSONB: o node-pg não serializa arrays de objetos como JSON. */
const JSON_COLUMNS = new Set(['rotation', 'schedules', 'settings', 'mentions', 'limits', 'resellerLimits']);
const dbValue = (key: string, value: unknown) =>
  JSON_COLUMNS.has(key) && value !== null && value !== undefined ? JSON.stringify(value) : value;

/** Implementação PostgreSQL do Store (schema em migrations/). */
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
      entries.map(([k, v]) => dbValue(k, v)),
    );
    return fromRow<T>(rows[0]);
  }

  private async update<T>(
    table: string,
    id: string,
    patch: Record<string, unknown>,
    touchUpdatedAt = false,
  ): Promise<T | null> {
    const entries = Object.entries(patch).filter(
      ([k, v]) => v !== undefined && k !== 'id' && k !== 'createdAt',
    );
    if (entries.length === 0) return this.one<T>(`SELECT * FROM ${table} WHERE id = $1`, [id]);
    const sets = entries.map(([k], i) => `${snake(k)} = $${i + 2}`);
    if (touchUpdatedAt) sets.push('updated_at = now()');
    const { rows } = await this.pool.query(
      `UPDATE ${table} SET ${sets.join(', ')} WHERE id = $1 RETURNING *`,
      [id, ...entries.map(([k, v]) => dbValue(k, v))],
    );
    return rows[0] ? fromRow<T>(rows[0]) : null;
  }

  private async one<T>(sql: string, params: unknown[]): Promise<T | null> {
    const { rows } = await this.pool.query(sql, params);
    return rows[0] ? fromRow<T>(rows[0]) : null;
  }

  private async many<T>(sql: string, params: unknown[]): Promise<T[]> {
    const { rows } = await this.pool.query(sql, params);
    return rows.map((r) => fromRow<T>(r));
  }

  async ping() {
    try {
      await this.pool.query('SELECT 1');
      return true;
    } catch {
      return false;
    }
  }
  async countUsers() {
    const { rows } = await this.pool.query('SELECT COUNT(*)::int AS total FROM users');
    return Number(rows[0]?.total ?? 0);
  }
  async createUser(input: Parameters<Store['createUser']>[0]) {
    return normalizeUser(await this.insert<UserRecord>('users', { ...input }));
  }
  async listUsers() {
    return (await this.many<UserRecord>('SELECT * FROM users ORDER BY created_at', [])).map(normalizeUser);
  }
  async updateUser(id: string, patch: Partial<UserRecord>) {
    const user = await this.update<UserRecord>('users', id, { ...patch });
    return user ? normalizeUser(user) : null;
  }
  async findUserByEmail(email: string) {
    const user = await this.one<UserRecord>('SELECT * FROM users WHERE email = $1', [email.toLowerCase()]);
    return user ? normalizeUser(user) : null;
  }
  async findUserById(id: string) {
    const user = await this.one<UserRecord>('SELECT * FROM users WHERE id = $1', [id]);
    return user ? normalizeUser(user) : null;
  }
  async createRadio(input: Omit<Radio, 'id' | 'createdAt' | 'updatedAt'>) {
    return normalizeRadio(await this.insert<Radio>('radios', { ...input }));
  }
  async listRadios(ownerId?: string) {
    const radios = ownerId
      ? await this.many<Radio>('SELECT * FROM radios WHERE owner_id = $1 ORDER BY created_at', [ownerId])
      : await this.many<Radio>('SELECT * FROM radios ORDER BY created_at', []);
    return radios.map(normalizeRadio);
  }
  async findRadioById(id: string) {
    const radio = await this.one<Radio>('SELECT * FROM radios WHERE id = $1', [id]);
    return radio ? normalizeRadio(radio) : null;
  }
  async findRadioBySlug(slug: string) {
    const radio = await this.one<Radio>('SELECT * FROM radios WHERE slug = $1', [slug]);
    return radio ? normalizeRadio(radio) : null;
  }
  async updateRadio(id: string, patch: Partial<Radio>) {
    const radio = await this.update<Radio>('radios', id, { ...patch }, true);
    return radio ? normalizeRadio(radio) : null;
  }
  async deleteRadio(id: string) {
    const { rowCount } = await this.pool.query('DELETE FROM radios WHERE id = $1', [id]);
    return (rowCount ?? 0) > 0;
  }
  async listTracks(radioId: string) {
    const tracks = await this.many<Track>(
      'SELECT * FROM tracks WHERE radio_id = $1 ORDER BY created_at',
      [radioId],
    );
    return tracks.map(normalizeTrack);
  }
  async createTrack(input: Omit<Track, 'id' | 'createdAt'>) {
    return normalizeTrack(await this.insert<Track>('tracks', { ...input }));
  }
  async findTrackById(id: string) {
    const track = await this.one<Track>('SELECT * FROM tracks WHERE id = $1', [id]);
    return track ? normalizeTrack(track) : null;
  }
  async updateTrack(id: string, patch: Partial<Track>) {
    const track = await this.update<Track>('tracks', id, { ...patch });
    return track ? normalizeTrack(track) : null;
  }
  async deleteTrack(id: string) {
    const { rowCount } = await this.pool.query('DELETE FROM tracks WHERE id = $1', [id]);
    return (rowCount ?? 0) > 0;
  }
  async diskUsageBytes(radioId: string) {
    const { rows } = await this.pool.query(
      'SELECT COALESCE(SUM(size_bytes), 0) AS total FROM tracks WHERE radio_id = $1',
      [radioId],
    );
    return Number(rows[0]?.total ?? 0);
  }
  async listRequests(radioId: string) {
    const rows = await this.many<SongRequest>(
      'SELECT * FROM song_requests WHERE radio_id = $1 ORDER BY created_at DESC LIMIT 100',
      [radioId],
    );
    return rows.map(normalizeRequest);
  }
  async createRequest(
    input: Omit<SongRequest, 'id' | 'createdAt' | 'updatedAt' | 'playedAt'> &
      Partial<Pick<SongRequest, 'playedAt'>>,
  ) {
    return normalizeRequest(
      await this.insert<SongRequest>('song_requests', {
        ...input,
        playedAt: input.playedAt ?? null,
      }),
    );
  }
  async findRequestById(id: string) {
    const request = await this.one<SongRequest>('SELECT * FROM song_requests WHERE id = $1', [id]);
    return request ? normalizeRequest(request) : null;
  }
  async updateRequest(id: string, patch: Partial<SongRequest>) {
    const request = await this.update<SongRequest>('song_requests', id, { ...patch }, true);
    return request ? normalizeRequest(request) : null;
  }
  async listChat(radioId: string, limit: number) {
    const rows = await this.many<ChatMessage>(
      'SELECT * FROM chat_messages WHERE radio_id = $1 ORDER BY created_at DESC LIMIT $2',
      [radioId, limit],
    );
    return rows.reverse().map(normalizeChatMessage);
  }
  async createChatMessage(input: Omit<ChatMessage, 'id' | 'createdAt'>) {
    return normalizeChatMessage(
      await this.insert<ChatMessage>('chat_messages', { ...input }),
    );
  }
  async findChatMessageById(id: string) {
    const message = await this.one<ChatMessage>('SELECT * FROM chat_messages WHERE id = $1', [id]);
    return message ? normalizeChatMessage(message) : null;
  }
  async deleteChatMessage(id: string) {
    const { rows } = await this.pool.query(
      `UPDATE chat_messages
       SET deleted = true, body = '🚫 mensagem removida pela moderação', mentions = '[]'::jsonb
       WHERE id = $1 RETURNING *`,
      [id],
    );
    return rows[0] ? normalizeChatMessage(fromRow<ChatMessage>(rows[0])) : null;
  }
  async pruneChat(radioId: string, olderThanIso: string) {
    const { rowCount } = await this.pool.query(
      'DELETE FROM chat_messages WHERE radio_id = $1 AND created_at < $2',
      [radioId, olderThanIso],
    );
    return rowCount ?? 0;
  }

  /* Moderação de chat */
  listModerators(radioId: string) {
    return this.many<ChatModerator>(
      'SELECT * FROM chat_moderators WHERE radio_id = $1 ORDER BY created_at',
      [radioId],
    );
  }
  async addModerator(input: Omit<ChatModerator, 'id' | 'createdAt'>) {
    const { rows } = await this.pool.query(
      `INSERT INTO chat_moderators (radio_id, user_id, user_name, user_email)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (radio_id, user_id) DO UPDATE SET user_name = EXCLUDED.user_name
       RETURNING *`,
      [input.radioId, input.userId, input.userName, input.userEmail],
    );
    return fromRow<ChatModerator>(rows[0]);
  }
  async removeModerator(radioId: string, userId: string) {
    const { rowCount } = await this.pool.query(
      'DELETE FROM chat_moderators WHERE radio_id = $1 AND user_id = $2',
      [radioId, userId],
    );
    return (rowCount ?? 0) > 0;
  }
  async isModerator(radioId: string, userId: string) {
    const { rows } = await this.pool.query(
      'SELECT 1 FROM chat_moderators WHERE radio_id = $1 AND user_id = $2',
      [radioId, userId],
    );
    return rows.length > 0;
  }
  listSanctions(radioId: string) {
    return this.many<ChatSanction>(
      'SELECT * FROM chat_sanctions WHERE radio_id = $1 ORDER BY created_at DESC',
      [radioId],
    );
  }
  createSanction(input: Omit<ChatSanction, 'id' | 'createdAt'>) {
    return this.insert<ChatSanction>('chat_sanctions', { ...input });
  }
  async deleteSanction(id: string) {
    const { rowCount } = await this.pool.query('DELETE FROM chat_sanctions WHERE id = $1', [id]);
    return (rowCount ?? 0) > 0;
  }
  findActiveSanction(
    radioId: string,
    kind: 'mute' | 'ban',
    userId: string | null,
    ip: string | null,
  ) {
    return this.one<ChatSanction>(
      `SELECT * FROM chat_sanctions
       WHERE radio_id = $1 AND kind = $2
         AND (expires_at IS NULL OR expires_at > now())
         AND (($3::uuid IS NOT NULL AND user_id = $3) OR ($4::text IS NOT NULL AND ip = $4))
       ORDER BY created_at DESC LIMIT 1`,
      [radioId, kind, userId, ip],
    );
  }
  async listDefaultPlaylistTracks(radioId: string) {
    const playlist = await this.getDefaultPlaylist(radioId);
    if (!playlist) return [];
    return (await this.listPlaylistTracks(playlist.id)).map((e) => e.track);
  }
  addPlayHistory(
    input: Omit<PlayHistoryEntry, 'id' | 'playedAt'> & Partial<Pick<PlayHistoryEntry, 'playedAt'>>,
  ) {
    const { playedAt, ...rest } = input;
    return this.insert<PlayHistoryEntry>('play_history', {
      ...rest,
      ...(playedAt ? { playedAt } : {}),
    });
  }
  listPlayHistory(radioId: string, limit: number) {
    return this.many<PlayHistoryEntry>(
      'SELECT * FROM play_history WHERE radio_id = $1 ORDER BY played_at DESC LIMIT $2',
      [radioId, limit],
    );
  }

  /* Playlists */
  async listPlaylists(radioId: string) {
    const playlists = await this.many<Playlist>(
      'SELECT * FROM playlists WHERE radio_id = $1 ORDER BY created_at',
      [radioId],
    );
    return playlists.map(normalizePlaylist);
  }
  async createPlaylist(input: Omit<Playlist, 'id' | 'createdAt' | 'updatedAt'>) {
    if (input.isDefault) await this.unsetDefault(input.radioId);
    return normalizePlaylist(await this.insert<Playlist>('playlists', { ...input }));
  }
  async findPlaylistById(id: string) {
    const playlist = await this.one<Playlist>('SELECT * FROM playlists WHERE id = $1', [id]);
    return playlist ? normalizePlaylist(playlist) : null;
  }
  async updatePlaylist(id: string, patch: Partial<Playlist>) {
    if (patch.isDefault) {
      const current = await this.findPlaylistById(id);
      if (current) await this.unsetDefault(current.radioId, id);
    }
    const playlist = await this.update<Playlist>('playlists', id, { ...patch }, true);
    return playlist ? normalizePlaylist(playlist) : null;
  }
  private async unsetDefault(radioId: string, exceptId?: string) {
    await this.pool.query(
      'UPDATE playlists SET is_default = false WHERE radio_id = $1 AND is_default = true AND ($2::uuid IS NULL OR id <> $2)',
      [radioId, exceptId ?? null],
    );
  }
  async deletePlaylist(id: string) {
    const { rowCount } = await this.pool.query('DELETE FROM playlists WHERE id = $1', [id]);
    return (rowCount ?? 0) > 0;
  }
  async listPlaylistTracks(playlistId: string) {
    const { rows } = await this.pool.query(
      `SELECT t.*, pt.position AS pt_position, pt.weight AS pt_weight
       FROM playlist_tracks pt JOIN tracks t ON t.id = pt.track_id
       WHERE pt.playlist_id = $1 ORDER BY pt.position, t.created_at`,
      [playlistId],
    );
    return rows.map((row) => {
      const { pt_position, pt_weight, ...trackRow } = row as Row;
      return {
        track: normalizeTrack(fromRow<Track>(trackRow)),
        position: Number(pt_position),
        weight: Number(pt_weight),
      } satisfies PlaylistTrackEntry;
    });
  }
  async setPlaylistTracks(playlistId: string, entries: { trackId: string; weight: number }[]) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('DELETE FROM playlist_tracks WHERE playlist_id = $1', [playlistId]);
      for (const [i, entry] of entries.entries()) {
        await client.query(
          'INSERT INTO playlist_tracks (playlist_id, track_id, position, weight) VALUES ($1, $2, $3, $4)',
          [playlistId, entry.trackId, i, entry.weight],
        );
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }
  async getDefaultPlaylist(radioId: string) {
    const playlist = await this.one<Playlist>(
      'SELECT * FROM playlists WHERE radio_id = $1 AND is_default = true LIMIT 1',
      [radioId],
    );
    return playlist ? normalizePlaylist(playlist) : null;
  }

  /* Locutores */
  async listDjs(radioId: string) {
    const djs = await this.many<RadioDjRecord>(
      'SELECT * FROM radio_djs WHERE radio_id = $1 ORDER BY created_at',
      [radioId],
    );
    return djs.map((dj) => normalizeDj({ ...dj, passwordHash: (dj as unknown as Row).harborPasswordHash as string }));
  }
  async createDj(input: Omit<RadioDjRecord, 'id' | 'createdAt' | 'updatedAt'>) {
    const { passwordHash, ...rest } = input;
    const dj = await this.insert<RadioDjRecord>('radio_djs', {
      ...rest,
      harborPasswordHash: passwordHash,
    });
    return normalizeDj({ ...dj, passwordHash: (dj as unknown as Row).harborPasswordHash as string });
  }
  async findDjById(id: string) {
    const dj = await this.one<RadioDjRecord>('SELECT * FROM radio_djs WHERE id = $1', [id]);
    return dj
      ? normalizeDj({ ...dj, passwordHash: (dj as unknown as Row).harborPasswordHash as string })
      : null;
  }
  async findDjByUsername(radioId: string, username: string) {
    const dj = await this.one<RadioDjRecord>(
      'SELECT * FROM radio_djs WHERE radio_id = $1 AND lower(username) = $2',
      [radioId, username.toLowerCase()],
    );
    return dj
      ? normalizeDj({ ...dj, passwordHash: (dj as unknown as Row).harborPasswordHash as string })
      : null;
  }
  async updateDj(id: string, patch: Partial<RadioDjRecord>) {
    const { passwordHash, ...rest } = patch;
    const dj = await this.update<RadioDjRecord>(
      'radio_djs',
      id,
      { ...rest, ...(passwordHash ? { harborPasswordHash: passwordHash } : {}) },
      true,
    );
    return dj
      ? normalizeDj({ ...dj, passwordHash: (dj as unknown as Row).harborPasswordHash as string })
      : null;
  }
  async deleteDj(id: string) {
    const { rowCount } = await this.pool.query('DELETE FROM radio_djs WHERE id = $1', [id]);
    return (rowCount ?? 0) > 0;
  }
  createDjSession(input: Omit<DjSession, 'id'>) {
    return this.insert<DjSession>('dj_sessions', { ...input });
  }
  async closeOpenDjSession(radioId: string, username?: string) {
    const { rows } = await this.pool.query(
      `UPDATE dj_sessions
       SET ended_at = now(),
           duration_seconds = GREATEST(0, EXTRACT(EPOCH FROM (now() - started_at))::int)
       WHERE id = (
         SELECT id FROM dj_sessions
         WHERE radio_id = $1 AND ended_at IS NULL
           AND ($2::text IS NULL OR username = $2)
         ORDER BY started_at DESC LIMIT 1
       )
       RETURNING *`,
      [radioId, username?.toLowerCase() ?? null],
    );
    return rows[0] ? fromRow<DjSession>(rows[0]) : null;
  }
  listDjSessions(radioId: string, limit: number) {
    return this.many<DjSession>(
      'SELECT * FROM dj_sessions WHERE radio_id = $1 ORDER BY started_at DESC LIMIT $2',
      [radioId, limit],
    );
  }
  /* Estatísticas, eventos e segurança (Fase 5) */
  addListenerSample(input: { radioId: string; listeners: number; sampledAt?: string }) {
    const { sampledAt, ...rest } = input;
    return this.insert<ListenerSample>('listener_samples', {
      ...rest,
      ...(sampledAt ? { sampledAt } : {}),
    });
  }
  listListenerSamples(radioIds: string[], fromIso: string, toIso: string) {
    return this.many<ListenerSample>(
      `SELECT * FROM listener_samples
       WHERE radio_id = ANY($1::uuid[]) AND sampled_at >= $2 AND sampled_at <= $3
       ORDER BY sampled_at`,
      [radioIds, fromIso, toIso],
    );
  }
  async pruneListenerSamples(olderThanIso: string) {
    const { rowCount } = await this.pool.query(
      'DELETE FROM listener_samples WHERE sampled_at < $1',
      [olderThanIso],
    );
    return rowCount ?? 0;
  }
  addSystemEvent(input: Omit<SystemEvent, 'id' | 'createdAt'>) {
    return this.insert<SystemEvent>('system_events', { ...input });
  }
  listSystemEvents(limit: number, radioId?: string) {
    return radioId
      ? this.many<SystemEvent>(
          'SELECT * FROM system_events WHERE radio_id = $1 ORDER BY created_at DESC LIMIT $2',
          [radioId, limit],
        )
      : this.many<SystemEvent>(
          'SELECT * FROM system_events ORDER BY created_at DESC LIMIT $1',
          [limit],
        );
  }
  async recordLoginAttempt(input: Omit<LoginAttempt, 'createdAt'>) {
    await this.pool.query(
      'INSERT INTO login_attempts (email, ip, success) VALUES ($1, $2, $3)',
      [input.email.toLowerCase(), input.ip, input.success],
    );
  }
  async listLoginFailures(email: string, ip: string, sinceIso: string) {
    // Só falhas depois do último sucesso (da conta ou do IP) contam.
    const { rows } = await this.pool.query(
      `SELECT email, ip, success, created_at FROM login_attempts
       WHERE success = false AND created_at >= $3
         AND (email = $1 OR ip = $2)
         AND created_at > COALESCE(
           (SELECT MAX(created_at) FROM login_attempts
            WHERE success = true AND (email = $1 OR ip = $2) AND created_at >= $3),
           '-infinity'::timestamptz)
       ORDER BY created_at`,
      [email.toLowerCase(), ip, sinceIso],
    );
    return rows.map((r) => fromRow<LoginAttempt>(r as Row));
  }
  async pruneLoginAttempts(olderThanIso: string) {
    const { rowCount } = await this.pool.query(
      'DELETE FROM login_attempts WHERE created_at < $1',
      [olderThanIso],
    );
    return rowCount ?? 0;
  }
  listPlayHistoryInPeriod(radioIds: string[], fromIso: string, toIso: string) {
    return this.many<PlayHistoryEntry>(
      `SELECT * FROM play_history
       WHERE radio_id = ANY($1::uuid[]) AND played_at >= $2 AND played_at <= $3
       ORDER BY played_at`,
      [radioIds, fromIso, toIso],
    );
  }
  async listRequestsInPeriod(radioIds: string[], fromIso: string, toIso: string) {
    const rows = await this.many<SongRequest>(
      `SELECT * FROM song_requests
       WHERE radio_id = ANY($1::uuid[]) AND created_at >= $2 AND created_at <= $3
       ORDER BY created_at`,
      [radioIds, fromIso, toIso],
    );
    return rows.map(normalizeRequest);
  }
  listDjSessionsInPeriod(radioIds: string[], fromIso: string, toIso: string) {
    return this.many<DjSession>(
      `SELECT * FROM dj_sessions
       WHERE radio_id = ANY($1::uuid[]) AND started_at >= $2 AND started_at <= $3
       ORDER BY started_at`,
      [radioIds, fromIso, toIso],
    );
  }
  /* Comercial, domínios, grelha e PMs (Fase 6) */
  async listPlans() {
    return (await this.many<Plan>('SELECT * FROM plans ORDER BY created_at', [])).map(normalizePlan);
  }
  async createPlan(input: Omit<Plan, 'id' | 'createdAt' | 'updatedAt'>) {
    return normalizePlan(await this.insert<Plan>('plans', { ...input }));
  }
  async findPlanById(id: string) {
    const plan = await this.one<Plan>('SELECT * FROM plans WHERE id = $1', [id]);
    return plan ? normalizePlan(plan) : null;
  }
  async updatePlan(id: string, patch: Partial<Plan>) {
    const plan = await this.update<Plan>('plans', id, { ...patch }, true);
    return plan ? normalizePlan(plan) : null;
  }
  async deletePlan(id: string) {
    const { rowCount } = await this.pool.query('DELETE FROM plans WHERE id = $1', [id]);
    return (rowCount ?? 0) > 0;
  }
  listSubscriptions() {
    return this.many<Subscription>('SELECT * FROM subscriptions ORDER BY created_at', []);
  }
  createSubscription(input: Omit<Subscription, 'id' | 'createdAt' | 'updatedAt'>) {
    return this.insert<Subscription>('subscriptions', { ...input });
  }
  findSubscriptionById(id: string) {
    return this.one<Subscription>('SELECT * FROM subscriptions WHERE id = $1', [id]);
  }
  findSubscriptionByUser(userId: string) {
    return this.one<Subscription>(
      'SELECT * FROM subscriptions WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1', [userId]);
  }
  updateSubscription(id: string, patch: Partial<Subscription>) {
    return this.update<Subscription>('subscriptions', id, { ...patch }, true);
  }
  listInvoices() {
    return this.many<Invoice>('SELECT * FROM invoices ORDER BY number', []);
  }
  /** Número sequencial sem buracos: contador com lock de linha, na mesma transação. */
  async createInvoice(input: Omit<Invoice, 'id' | 'number' | 'createdAt' | 'updatedAt'>) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query(
        'UPDATE invoice_counter SET value = value + 1 WHERE id = 1 RETURNING value');
      const number = Number(rows[0].value);
      const entries = Object.entries({ ...input, number }).filter(([, v]) => v !== undefined);
      const columns = entries.map(([k]) => snake(k));
      const placeholders = entries.map((_, i) => `$${i + 1}`);
      const inserted = await client.query(
        `INSERT INTO invoices (${columns.join(', ')}) VALUES (${placeholders.join(', ')}) RETURNING *`,
        entries.map(([k, v]) => dbValue(k, v)));
      await client.query('COMMIT');
      return fromRow<Invoice>(inserted.rows[0]);
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }
  findInvoiceById(id: string) {
    return this.one<Invoice>('SELECT * FROM invoices WHERE id = $1', [id]);
  }
  updateInvoice(id: string, patch: Partial<Invoice>) {
    const { number: _n, ...rest } = patch;
    return this.update<Invoice>('invoices', id, { ...rest }, true);
  }
  listPayments() {
    return this.many<Payment>('SELECT * FROM payments ORDER BY created_at', []);
  }
  createPayment(input: Omit<Payment, 'id' | 'createdAt'>) {
    return this.insert<Payment>('payments', { ...input });
  }
  listDomains(radioId?: string) {
    return radioId
      ? this.many<RadioDomain>('SELECT * FROM radio_domains WHERE radio_id = $1 ORDER BY created_at', [radioId])
      : this.many<RadioDomain>('SELECT * FROM radio_domains ORDER BY created_at', []);
  }
  createDomain(input: Omit<RadioDomain, 'id' | 'createdAt' | 'updatedAt'>) {
    return this.insert<RadioDomain>('radio_domains', { ...input, domain: input.domain.toLowerCase() });
  }
  findDomainById(id: string) {
    return this.one<RadioDomain>('SELECT * FROM radio_domains WHERE id = $1', [id]);
  }
  findDomainByName(domain: string) {
    return this.one<RadioDomain>('SELECT * FROM radio_domains WHERE domain = $1', [domain.toLowerCase()]);
  }
  updateDomain(id: string, patch: Partial<RadioDomain>) {
    return this.update<RadioDomain>('radio_domains', id, { ...patch }, true);
  }
  async deleteDomain(id: string) {
    const { rowCount } = await this.pool.query('DELETE FROM radio_domains WHERE id = $1', [id]);
    return (rowCount ?? 0) > 0;
  }
  listProgrammes(radioId: string) {
    return this.many<Programme>(
      'SELECT * FROM programmes WHERE radio_id = $1 ORDER BY day_of_week, start_time', [radioId]);
  }
  createProgramme(input: Omit<Programme, 'id' | 'createdAt' | 'updatedAt'>) {
    return this.insert<Programme>('programmes', { ...input });
  }
  findProgrammeById(id: string) {
    return this.one<Programme>('SELECT * FROM programmes WHERE id = $1', [id]);
  }
  updateProgramme(id: string, patch: Partial<Programme>) {
    return this.update<Programme>('programmes', id, { ...patch }, true);
  }
  async deleteProgramme(id: string) {
    const { rowCount } = await this.pool.query('DELETE FROM programmes WHERE id = $1', [id]);
    return (rowCount ?? 0) > 0;
  }
  createPrivateMessage(input: Omit<PrivateMessage, 'id' | 'createdAt'>) {
    return this.insert<PrivateMessage>('private_messages', { ...input });
  }
  findPrivateMessageById(id: string) {
    return this.one<PrivateMessage>('SELECT * FROM private_messages WHERE id = $1', [id]);
  }
  updatePrivateMessage(id: string, patch: Partial<PrivateMessage>) {
    return this.update<PrivateMessage>('private_messages', id, { ...patch });
  }
  listPrivateMessages(radioId: string) {
    return this.many<PrivateMessage>(
      'SELECT * FROM private_messages WHERE radio_id = $1 ORDER BY created_at', [radioId]);
  }
  listPmBlocks(radioId: string, userId: string) {
    return this.many<PmBlock>(
      'SELECT * FROM pm_blocks WHERE radio_id = $1 AND user_id = $2', [radioId, userId]);
  }
  async createPmBlock(input: Omit<PmBlock, 'id' | 'createdAt'>) {
    const { rows } = await this.pool.query(
      `INSERT INTO pm_blocks (radio_id, user_id, blocked_user_id) VALUES ($1,$2,$3)
       ON CONFLICT (radio_id, user_id, blocked_user_id) DO UPDATE SET user_id = EXCLUDED.user_id
       RETURNING *`, [input.radioId, input.userId, input.blockedUserId]);
    return fromRow<PmBlock>(rows[0]);
  }
  async deletePmBlock(radioId: string, userId: string, blockedUserId: string) {
    const { rowCount } = await this.pool.query(
      'DELETE FROM pm_blocks WHERE radio_id=$1 AND user_id=$2 AND blocked_user_id=$3',
      [radioId, userId, blockedUserId]);
    return (rowCount ?? 0) > 0;
  }

}
