import { createHash } from 'node:crypto';
import { basename } from 'node:path';
import { parseBuffer, selectCover } from 'music-metadata';
import type {
  DjScheduleWindow,
  LibraryTrack,
  PlaylistTrackEntry,
  RotationRules,
  Track,
} from '@servidor-radio/shared';

/**
 * Domínio da biblioteca (Fase 2): validação de uploads, metadados/capas,
 * duplicados, rotação do AutoDJ e horários dos locutores.
 *
 * Parsing de tags com `music-metadata` (MIT, mantido, puro JS — sem
 * binários externos como ffprobe, por isso funciona igual em dev, testes
 * e no contentor). Se um dia for preciso ffprobe, isola-se atrás de
 * `parseAudioMetadata` mantendo esta interface.
 */

export const AUDIO_FORMATS: Record<string, { mime: string; label: string }> = {
  '.mp3': { mime: 'audio/mpeg', label: 'MP3' },
  '.aac': { mime: 'audio/aac', label: 'AAC' },
  '.m4a': { mime: 'audio/mp4', label: 'AAC' },
  '.ogg': { mime: 'audio/ogg', label: 'OGG' },
  '.oga': { mime: 'audio/ogg', label: 'OGG' },
  '.flac': { mime: 'audio/flac', label: 'FLAC' },
  '.wav': { mime: 'audio/wav', label: 'WAV' },
};

export const COVER_FORMATS: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
};

/** Nome de ficheiro seguro para mostrar/guardar como original (sem caminhos). */
export function safeOriginalFilename(filename: string): string {
  const base = basename(filename.replace(/\\/g, '/')).replace(/[^\w.\- ]+/g, '_').trim();
  return (base || 'ficheiro').slice(0, 200);
}

export function audioExtension(filename: string): string | null {
  const match = safeOriginalFilename(filename).toLowerCase().match(/\.[a-z0-9]+$/);
  const ext = match?.[0] ?? '';
  return ext in AUDIO_FORMATS ? ext : null;
}

/**
 * Confirma pelos magic bytes que o conteúdo corresponde à extensão —
 * um .exe renomeado para .mp3 é recusado.
 */
export function sniffAudioFormat(buffer: Buffer, ext: string): boolean {
  if (buffer.length < 12) return false;
  const ascii = (from: number, len: number) => buffer.toString('ascii', from, from + len);
  switch (ext) {
    case '.mp3':
      return ascii(0, 3) === 'ID3' || (buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0);
    case '.flac':
      return ascii(0, 4) === 'fLaC';
    case '.ogg':
    case '.oga':
      return ascii(0, 4) === 'OggS';
    case '.wav':
      return ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WAVE';
    case '.aac':
      // ADTS: sync 0xFFF, layer sempre 00
      return buffer[0] === 0xff && (buffer[1] & 0xf6) === 0xf0;
    case '.m4a':
      return ascii(4, 4) === 'ftyp';
    default:
      return false;
  }
}

export function sniffImageFormat(buffer: Buffer): string | null {
  if (buffer.length < 12) return null;
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg';
  if (buffer.toString('hex', 0, 8) === '89504e470d0a1a0a') return 'image/png';
  if (
    buffer.toString('ascii', 0, 4) === 'RIFF' &&
    buffer.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
}

export interface ParsedAudio {
  title: string;
  artist: string;
  album: string | null;
  durationSeconds: number | null;
  bitrateKbps: number | null;
  cover: { data: Buffer; mime: string } | null;
}

/** "Artista - Título.mp3" -> { artist, title } (fallback sem tags). */
export function titleFromFilename(filename: string): { artist: string; title: string } {
  const stem = safeOriginalFilename(filename).replace(/\.[a-z0-9]+$/i, '').trim();
  const idx = stem.indexOf(' - ');
  if (idx > 0) {
    return { artist: stem.slice(0, idx).trim(), title: stem.slice(idx + 3).trim() || stem };
  }
  return { artist: 'Artista desconhecido', title: stem || 'Sem título' };
}

/** Extrai tags, duração, bitrate e capa embebida. Nunca lança. */
export async function parseAudioMetadata(
  buffer: Buffer,
  filename: string,
  ext: string,
): Promise<ParsedAudio> {
  const fallback = titleFromFilename(filename);
  try {
    const metadata = await parseBuffer(buffer, AUDIO_FORMATS[ext]?.mime, { duration: true });
    const cover = selectCover(metadata.common.picture);
    return {
      title: metadata.common.title?.trim() || fallback.title,
      artist: (metadata.common.artist ?? metadata.common.albumArtist)?.trim() || fallback.artist,
      album: metadata.common.album?.trim() || null,
      durationSeconds: metadata.format.duration ? Math.round(metadata.format.duration) : null,
      bitrateKbps: metadata.format.bitrate ? Math.round(metadata.format.bitrate / 1000) : null,
      cover:
        cover && cover.format in COVER_FORMATS
          ? { data: Buffer.from(cover.data), mime: cover.format }
          : null,
    };
  } catch {
    return { ...fallback, album: null, durationSeconds: null, bitrateKbps: null, cover: null };
  }
}

export const contentHash = (buffer: Buffer) =>
  createHash('sha256').update(buffer).digest('hex');

const normalizeKey = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/**
 * Marca duplicados: mesmo hash de conteúdo OU mesmo artista+título
 * (normalizados). A primeira ocorrência é a "original"; as seguintes
 * ficam assinaladas com duplicateOf.
 */
export function markDuplicates(tracks: Track[]): LibraryTrack[] {
  const byHash = new Map<string, string>();
  const byName = new Map<string, string>();
  return tracks.map((track) => {
    const nameKey = `${normalizeKey(track.artist)}|${normalizeKey(track.title)}`;
    const duplicateOf =
      (track.contentHash ? byHash.get(track.contentHash) : undefined) ?? byName.get(nameKey) ?? null;
    if (track.contentHash && !byHash.has(track.contentHash)) byHash.set(track.contentHash, track.id);
    if (!byName.has(nameKey)) byName.set(nameKey, track.id);
    return { ...track, isDuplicate: duplicateOf !== null && duplicateOf !== track.id, duplicateOf };
  });
}

/* ---------- Rotação do AutoDJ ---------- */

/** RNG determinístico (mulberry32) para a fila ser estável entre syncs. */
export function seededRng(seedText: string): () => number {
  let seed = 0;
  for (const ch of seedText) seed = (seed * 31 + ch.charCodeAt(0)) >>> 0;
  return () => {
    seed = (seed + 0x6d2b79f5) >>> 0;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Constrói a fila de rotação que vai para a playlist.m3u do AutoDJ
 * (Liquidsoap em modo normal sobre esta fila, com reload watch).
 *
 * - sequential: ordem da playlist, repetida em ciclos.
 * - shuffle: escolha aleatória (com pesos se weighted), respeitando a
 *   separação de artista/faixa; se as regras forem impossíveis de cumprir
 *   (biblioteca pequena), relaxa em vez de bloquear.
 * - jingles: um jingle a cada N músicas, em ciclo pela playlist de jingles.
 */
export function buildRotationQueue(
  entries: PlaylistTrackEntry[],
  rules: RotationRules,
  jingles: Track[] = [],
  rng: () => number = Math.random,
): Track[] {
  if (entries.length === 0) return [];
  const ordered = [...entries].sort((a, b) => a.position - b.position);
  const queue: Track[] = [];
  const targetLength = Math.min(Math.max(ordered.length * 3, ordered.length), 500);

  if (rules.mode === 'sequential') {
    while (queue.length < targetLength) {
      for (const entry of ordered) {
        if (queue.length >= targetLength) break;
        queue.push(entry.track);
      }
    }
  } else {
    while (queue.length < targetLength) {
      const recent = queue.slice(-Math.max(rules.artistSeparationTracks, rules.trackSeparationTracks));
      let candidates = ordered.filter((entry) => {
        const artistBlocked =
          rules.artistSeparationTracks > 0 &&
          recent.slice(-rules.artistSeparationTracks).some((t) => t.artist === entry.track.artist);
        const trackBlocked =
          rules.trackSeparationTracks > 0 &&
          recent.slice(-rules.trackSeparationTracks).some((t) => t.id === entry.track.id);
        return !artistBlocked && !trackBlocked;
      });
      if (candidates.length === 0) {
        // Regras impossíveis com esta biblioteca: evita só repetir a anterior.
        const last = queue[queue.length - 1];
        candidates = ordered.filter((e) => e.track.id !== last?.id);
        if (candidates.length === 0) candidates = ordered;
      }
      let pick: PlaylistTrackEntry;
      if (rules.weighted) {
        const total = candidates.reduce((sum, e) => sum + Math.max(1, e.weight), 0);
        let roll = rng() * total;
        pick = candidates[candidates.length - 1];
        for (const candidate of candidates) {
          roll -= Math.max(1, candidate.weight);
          if (roll <= 0) {
            pick = candidate;
            break;
          }
        }
      } else {
        pick = candidates[Math.floor(rng() * candidates.length)];
      }
      queue.push(pick.track);
    }
  }

  if (rules.jingleEveryTracks > 0 && jingles.length > 0) {
    const withJingles: Track[] = [];
    let jingleIndex = 0;
    queue.forEach((track, i) => {
      withJingles.push(track);
      if ((i + 1) % rules.jingleEveryTracks === 0 && i < queue.length - 1) {
        withJingles.push(jingles[jingleIndex % jingles.length]);
        jingleIndex += 1;
      }
    });
    return withJingles;
  }
  return queue;
}

/* ---------- Horários dos locutores ---------- */

const WEEKDAYS: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

/** Dia da semana e minutos desde a meia-noite num fuso horário. */
export function zonedDayAndMinutes(
  date: Date,
  timeZone: string,
): { dayOfWeek: number; minutes: number } {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(date);
    const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
    return {
      dayOfWeek: WEEKDAYS[get('weekday')] ?? date.getDay(),
      minutes: Number(get('hour')) * 60 + Number(get('minute')),
    };
  } catch {
    return { dayOfWeek: date.getDay(), minutes: date.getHours() * 60 + date.getMinutes() };
  }
}

const toMinutes = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
};

/**
 * O locutor pode entrar agora? Sem janelas definidas = sem restrição.
 * Janela com endTime <= startTime atravessa a meia-noite (ex.: 22:00–02:00
 * de sexta cobre sexta 22h até sábado 02h).
 */
export function isWithinSchedule(
  schedules: DjScheduleWindow[],
  timeZone: string,
  now: Date = new Date(),
): boolean {
  if (!schedules || schedules.length === 0) return true;
  const { dayOfWeek, minutes } = zonedDayAndMinutes(now, timeZone);
  return schedules.some((window) => {
    const start = toMinutes(window.startTime);
    const end = toMinutes(window.endTime);
    if (end > start) {
      return window.dayOfWeek === dayOfWeek && minutes >= start && minutes < end;
    }
    // Atravessa a meia-noite: parte da noite no próprio dia, madrugada no seguinte.
    if (window.dayOfWeek === dayOfWeek && minutes >= start) return true;
    const previousDay = (dayOfWeek + 6) % 7;
    return window.dayOfWeek === previousDay && minutes < end;
  });
}
