import type {
  DjSession,
  ListenerSample,
  ListenerSeriesPoint,
  PlayHistoryEntry,
  Radio,
  RadioStats,
  SongRequest,
  StatsPeriod,
  Track,
} from '@servidor-radio/shared';
import type { Config } from './config.js';
import type { Store } from './store.js';

/**
 * Estatísticas (Fase 5): amostragem periódica de ouvintes, agregações por
 * período e exportação CSV. As funções de agregação são puras e testáveis;
 * o amostrador lê os ouvintes que o polling do Icecast mantém na BD.
 */

export const PERIOD_HOURS: Record<StatsPeriod, number> = { '24h': 24, '7d': 24 * 7, '30d': 24 * 30 };

export function parsePeriod(value: unknown): StatsPeriod {
  return value === '7d' || value === '30d' ? value : '24h';
}

export function periodRange(period: StatsPeriod, now: Date = new Date()): { from: Date; to: Date } {
  return { from: new Date(now.getTime() - PERIOD_HOURS[period] * 3600_000), to: now };
}

const BUCKET_SECONDS: Record<StatsPeriod, number> = {
  '24h': 3600, // pontos de hora a hora
  '7d': 6 * 3600, // pontos de 6 em 6 horas
  '30d': 24 * 3600, // pontos diários
};

/**
 * Série temporal de ouvintes: média e pico por intervalo. A média usa o
 * intervalo de amostragem (ouvintes × segundos / tamanho do intervalo),
 * o que soma corretamente várias rádios amostradas ao mesmo ritmo.
 */
export function bucketSeries(
  samples: ListenerSample[],
  period: StatsPeriod,
  from: Date,
  to: Date,
  sampleIntervalSeconds: number,
): ListenerSeriesPoint[] {
  const bucketMs = BUCKET_SECONDS[period] * 1000;
  const start = Math.floor(from.getTime() / bucketMs) * bucketMs;
  const points: ListenerSeriesPoint[] = [];
  // Pico por minuto (soma das rádios amostradas nesse minuto).
  const perMinute = new Map<number, number>();
  for (const sample of samples) {
    const minute = Math.floor(Date.parse(sample.sampledAt) / 60_000);
    perMinute.set(minute, (perMinute.get(minute) ?? 0) + sample.listeners);
  }
  for (let t = start; t <= to.getTime(); t += bucketMs) {
    const inBucket = samples.filter((s) => {
      const at = Date.parse(s.sampledAt);
      return at >= t && at < t + bucketMs;
    });
    const listenerSeconds = inBucket.reduce((sum, s) => sum + s.listeners, 0) * sampleIntervalSeconds;
    let peak = 0;
    for (const [minute, total] of perMinute) {
      const at = minute * 60_000;
      if (at >= t && at < t + bucketMs) peak = Math.max(peak, total);
    }
    points.push({
      t: new Date(t).toISOString(),
      avgListeners: Math.round((listenerSeconds / (bucketMs / 1000)) * 10) / 10,
      peakListeners: peak,
    });
  }
  return points;
}

export interface StatsInput {
  period: StatsPeriod;
  from: Date;
  to: Date;
  radios: Radio[];
  samples: ListenerSample[];
  history: PlayHistoryEntry[];
  requests: SongRequest[];
  djSessions: DjSession[];
  tracks: Track[];
  sampleIntervalSeconds: number;
}

const topN = <T>(rows: T[], n = 10) => rows.slice(0, n);

export function computeStats(input: StatsInput): RadioStats {
  const { period, from, to, radios, samples, history, requests, djSessions, tracks } = input;
  const interval = Math.max(1, input.sampleIntervalSeconds);
  const listeningHours =
    Math.round(((samples.reduce((sum, s) => sum + s.listeners, 0) * interval) / 3600) * 10) / 10;
  const series = bucketSeries(samples, period, from, to, interval);

  const trackCounts = new Map<string, { title: string; artist: string; plays: number }>();
  const artistCounts = new Map<string, number>();
  for (const entry of history) {
    const key = `${entry.artist.toLowerCase()}|${entry.title.toLowerCase()}`;
    const row = trackCounts.get(key) ?? { title: entry.title, artist: entry.artist, plays: 0 };
    row.plays += 1;
    trackCounts.set(key, row);
    if (entry.artist) artistCounts.set(entry.artist, (artistCounts.get(entry.artist) ?? 0) + 1);
  }

  const requestCounts = new Map<string, { title: string; artist: string; requests: number }>();
  for (const request of requests) {
    if (!request.trackTitle) continue;
    const key = `${(request.trackArtist ?? '').toLowerCase()}|${request.trackTitle.toLowerCase()}`;
    const row =
      requestCounts.get(key) ??
      { title: request.trackTitle, artist: request.trackArtist ?? '', requests: 0 };
    row.requests += 1;
    requestCounts.set(key, row);
  }

  const djMap = new Map<string, { username: string; displayName: string; sessions: number; seconds: number }>();
  for (const session of djSessions) {
    const row =
      djMap.get(session.username) ??
      { username: session.username, displayName: session.displayName, sessions: 0, seconds: 0 };
    row.sessions += 1;
    row.seconds +=
      session.durationSeconds ??
      Math.max(0, Math.round((to.getTime() - Date.parse(session.startedAt)) / 1000));
    djMap.set(session.username, row);
  }

  return {
    period,
    from: from.toISOString(),
    to: to.toISOString(),
    radioIds: radios.map((r) => r.id),
    currentListeners: radios.reduce((sum, r) => sum + r.listeners, 0),
    peakListeners: series.reduce((max, p) => Math.max(max, p.peakListeners), 0),
    avgListeners:
      Math.round((listeningHours / Math.max(1, PERIOD_HOURS[period])) * 10) / 10,
    listeningHours,
    samples: samples.length,
    series,
    plays: history.length,
    topTracks: topN([...trackCounts.values()].sort((a, b) => b.plays - a.plays)),
    topArtists: topN(
      [...artistCounts.entries()]
        .map(([artist, plays]) => ({ artist, plays }))
        .sort((a, b) => b.plays - a.plays),
    ),
    mostRequested: topN([...requestCounts.values()].sort((a, b) => b.requests - a.requests)),
    requests: {
      total: requests.length,
      played: requests.filter((r) => r.status === 'played' || r.status === 'playing').length,
      rejected: requests.filter((r) => r.status === 'rejected' || r.status === 'expired').length,
      pending: requests.filter((r) => r.status === 'pending' || r.status === 'queued').length,
    },
    djHours: [...djMap.values()].sort((a, b) => b.seconds - a.seconds),
    library: {
      tracks: tracks.length,
      addedInPeriod: tracks.filter(
        (t) => t.createdAt >= from.toISOString() && t.createdAt <= to.toISOString(),
      ).length,
      usedBytes: tracks.reduce((sum, t) => sum + Number(t.sizeBytes ?? 0), 0),
    },
  };
}

/* ---------- CSV (relatórios; separador ; para Excel em pt-PT) ---------- */

const csvCell = (value: string | number | null | undefined): string => {
  const text = value === null || value === undefined ? '' : String(value);
  return /[";\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

const csvLines = (rows: (string | number | null | undefined)[][]): string =>
  '\uFEFF' + rows.map((row) => row.map(csvCell).join(';')).join('\r\n') + '\r\n';

/**
 * Histórico de reprodução para relatórios/direitos de autor. A duração vem
 * da biblioteca quando a faixa é reconhecida; senão fica vazia.
 */
export function playHistoryCsv(
  history: PlayHistoryEntry[],
  radiosById: Map<string, Radio>,
  tracks: Track[],
): string {
  const durationByKey = new Map<string, number | null>();
  for (const track of tracks) {
    durationByKey.set(
      `${track.radioId}|${track.artist.toLowerCase()}|${track.title.toLowerCase()}`,
      track.durationSeconds,
    );
  }
  const rows: (string | number | null)[][] = [
    ['data_hora', 'radio', 'artista', 'titulo', 'duracao_segundos', 'ao_vivo', 'locutor'],
  ];
  for (const entry of history) {
    rows.push([
      entry.playedAt,
      radiosById.get(entry.radioId)?.slug ?? entry.radioId,
      entry.artist,
      entry.title,
      durationByKey.get(
        `${entry.radioId}|${entry.artist.toLowerCase()}|${entry.title.toLowerCase()}`,
      ) ?? null,
      entry.wasLive ? 'sim' : 'nao',
      entry.djName,
    ]);
  }
  return csvLines(rows);
}

export function listenersCsv(
  samples: ListenerSample[],
  radiosById: Map<string, Radio>,
): string {
  const rows: (string | number | null)[][] = [['data_hora', 'radio', 'ouvintes']];
  for (const sample of samples) {
    rows.push([
      sample.sampledAt,
      radiosById.get(sample.radioId)?.slug ?? sample.radioId,
      sample.listeners,
    ]);
  }
  return csvLines(rows);
}

/* ---------- Amostrador periódico ---------- */

export interface SamplerOptions {
  /** Força uma leitura do Icecast antes de amostrar (orquestrador). */
  pollIcecast?: () => Promise<void>;
  logger?: Pick<Console, 'warn' | 'error'>;
}

/**
 * Grava amostras de ouvintes por rádio ativa e faz a limpeza de retenção
 * (amostras e tentativas de login antigas). Corre no processo da API.
 */
export class StatsSampler {
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly config: Config,
    private readonly store: Store,
    private readonly opts: SamplerOptions = {},
  ) {}

  start(): void {
    const seconds = this.config.stats.sampleIntervalSeconds;
    if (seconds <= 0 || this.timer) return;
    this.timer = setInterval(() => {
      void this.sampleOnce().catch((err) =>
        (this.opts.logger ?? console).error('[estatísticas] amostragem falhou:', err),
      );
    }, seconds * 1000);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async sampleOnce(now: Date = new Date()): Promise<number> {
    // Lê o Icecast primeiro para a amostra refletir o valor atual.
    await this.opts.pollIcecast?.().catch(() => undefined);
    const radios = (await this.store.listRadios()).filter((r) => r.status === 'active');
    for (const radio of radios) {
      await this.store.addListenerSample({
        radioId: radio.id,
        listeners: radio.listeners,
        sampledAt: now.toISOString(),
      });
    }
    const retentionDays = this.config.stats.sampleRetentionDays;
    if (retentionDays > 0) {
      const cutoff = new Date(now.getTime() - retentionDays * 24 * 3600_000).toISOString();
      await this.store.pruneListenerSamples(cutoff).catch(() => 0);
    }
    await this.store
      .pruneLoginAttempts(new Date(now.getTime() - 30 * 24 * 3600_000).toISOString())
      .catch(() => 0);
    return radios.length;
  }
}
