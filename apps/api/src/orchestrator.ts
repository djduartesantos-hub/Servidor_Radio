import { spawn } from 'node:child_process';
import { connect } from 'node:net';
import { createHash, createHmac } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { Radio, RadioStreamStatus, SongRequest, StreamState, Track } from '@servidor-radio/shared';
import type { Config } from './config.js';
import type { Store } from './store.js';
import {
  generateIcecastConfig,
  generateLiquidsoapScript,
  generatePlaylist,
  parseIcecastStatus,
} from './streaming.js';
import { buildRotationQueue, seededRng } from './library.js';
import { programmeNowNext } from './commercial.js';
import { DEFAULT_ROTATION, cleanDisplayText, displayArtist } from '@servidor-radio/shared';

/**
 * Orquestrador de streaming.
 *
 * Desenho: vive dentro do processo da API (um servidor/VPS, sem peças extra)
 * e gere processos filhos — um Liquidsoap (AutoDJ) por rádio e um Icecast
 * partilhado com um mount por rádio. Criar/ativar uma rádio provisiona a
 * pasta, a playlist e o script e arranca o processo; desativar/apagar para
 * e limpa; limites novos regeneram a config do Icecast e recarregam com
 * SIGHUP (sem derrubar ouvintes); playlist nova é apanhada pelo
 * reload_mode="watch" do Liquidsoap (sem reiniciar).
 *
 * Limites conhecidos: escala vertical (uma máquina). Para várias máquinas,
 * extrair este serviço e trocar o executor por contentores — a interface
 * ProcessExecutor já isola essa decisão e torna tudo testável sem
 * Liquidsoap/Icecast instalados.
 */

export interface ProcessHandle {
  pid: number | null;
  kill(signal?: NodeJS.Signals): void;
  onExit(cb: (code: number | null, signal: NodeJS.Signals | null) => void): void;
  onError(cb: (err: Error) => void): void;
  onOutput(cb: (line: string) => void): void;
}

export interface ProcessExecutor {
  spawn(command: string, args: string[], opts?: { cwd?: string }): ProcessHandle;
}

/** Executor real: processos filhos do sistema operativo. */
export class ChildProcessExecutor implements ProcessExecutor {
  spawn(command: string, args: string[], opts?: { cwd?: string }): ProcessHandle {
    const child = spawn(command, args, { cwd: opts?.cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    const outputCbs: ((line: string) => void)[] = [];
    const emit = (chunk: Buffer) => {
      for (const line of chunk.toString('utf8').split(/\r?\n/)) {
        if (line.trim()) for (const cb of outputCbs) cb(line);
      }
    };
    child.stdout?.on('data', emit);
    child.stderr?.on('data', emit);
    return {
      pid: child.pid ?? null,
      kill: (signal = 'SIGTERM') => {
        try {
          child.kill(signal);
        } catch {
          /* processo já terminou */
        }
      },
      onExit: (cb) => child.on('exit', (code, signal) => cb(code, signal)),
      onError: (cb) => child.on('error', cb),
      onOutput: (cb) => outputCbs.push(cb),
    };
  }
}

export interface Scheduler {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
}

const realScheduler: Scheduler = {
  setTimeout: (fn, ms) => {
    const t = setTimeout(fn, ms);
    t.unref?.();
    return t;
  },
  clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout),
  setInterval: (fn, ms) => {
    const t = setInterval(fn, ms);
    t.unref?.();
    return t;
  },
  clearInterval: (h) => clearInterval(h as NodeJS.Timeout),
};

export interface MetadataEvent {
  event: 'metadata' | 'live-start' | 'live-stop';
  title?: string | null;
  artist?: string | null;
  djName?: string | null;
  /** Utilizador harbor autenticado (identifica o locutor e a sessão). */
  djUsername?: string | null;
  coverUrl?: string | null;
  /** Pedido musical que começou a tocar (annotate sr_request_id). */
  requestId?: string | null;
}

/** Empurra um pedido para a fila do Liquidsoap (telnet local). */
export interface RequestPusher {
  push(port: number, uri: string): Promise<void>;
  /** Envia um comando telnet genérico (ex.: "saida.skip"). */
  command(port: number, command: string): Promise<void>;
}

/**
 * Pusher real: liga ao servidor telnet do Liquidsoap (só 127.0.0.1) e
 * envia `pedidos.push <uri>`. A resposta termina com uma linha END.
 */
export class TcpRequestPusher implements RequestPusher {
  push(port: number, uri: string): Promise<void> {
    return this.send(port, `pedidos.push ${uri}`);
  }

  command(port: number, command: string): Promise<void> {
    return this.send(port, command);
  }

  private send(port: number, line: string): Promise<void> {
    return new Promise((resolvePromise, reject) => {
      const socket = connect(port, '127.0.0.1');
      let buffer = '';
      const timer = setTimeout(() => {
        socket.destroy();
        reject(new Error('timeout a falar com o Liquidsoap (telnet local)'));
      }, 3000);
      socket.on('connect', () => socket.write(`${line}\n`));
      socket.on('data', (chunk) => {
        buffer += chunk.toString('utf8');
        if (/^END$/m.test(buffer)) {
          clearTimeout(timer);
          socket.end();
          resolvePromise();
        }
      });
      socket.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });
  }
}


/** Chave normalizada de faixa para comparar webhook vs polling. */
function trackKey(title: string | null | undefined, artist: string | null | undefined): string {
  return `${cleanDisplayText(title).toLowerCase()}|${(displayArtist(artist) ?? '').toLowerCase()}`;
}

/**
 * Regista uma reprodução sem duplicar: webhook do Liquidsoap e polling do
 * Icecast podem anunciar a mesma faixa (por vezes com artista vazio num
 * deles, ou em corrida). Se a entrada mais recente for a mesma faixa há
 * menos de 15 minutos, não grava outra — era isto que enchia o histórico
 * público com a mesma faixa 6× seguidas.
 */
async function recordPlayOnce(
  store: Store,
  radio: Radio,
  title: string,
  artist: string | null,
  coverUrl: string | null,
): Promise<void> {
  const [latest] = await store.listPlayHistory(radio.id, 1);
  if (latest) {
    const sameTitle =
      cleanDisplayText(latest.title).toLowerCase() === cleanDisplayText(title).toLowerCase();
    const latestArtist = (displayArtist(latest.artist) ?? '').toLowerCase();
    const newArtist = (displayArtist(artist) ?? '').toLowerCase();
    const sameArtist = latestArtist === newArtist || !latestArtist || !newArtist;
    const ageMs = Date.now() - new Date(latest.playedAt).getTime();
    if (sameTitle && sameArtist && ageMs >= 0 && ageMs < 15 * 60_000) return;
  }
  await store.addPlayHistory({
    radioId: radio.id,
    title,
    artist: artist ?? '',
    coverUrl,
    wasLive: radio.isLive,
    djName: radio.liveDjName,
  });
}

/**
 * Aplica um evento de metadados (webhook do Liquidsoap) à rádio:
 * atualiza o "a tocar agora" e regista no histórico quando a música muda.
 */
export async function applyMetadata(
  store: Store,
  slug: string,
  event: MetadataEvent,
): Promise<Radio | null> {
  const radio = await store.findRadioBySlug(slug);
  if (!radio) return null;
  if (event.event === 'live-start') {
    const username = event.djUsername?.trim().toLowerCase() || null;
    const dj = username ? await store.findDjByUsername(radio.id, username) : null;
    const displayName = dj?.displayName ?? (cleanDisplayText(event.djName) || null) ?? radio.liveDjName;
    if (username) {
      const open = (await store.listDjSessions(radio.id, 5)).find(
        (s) => !s.endedAt && s.username === username,
      );
      if (!open) {
        await store.createDjSession({
          radioId: radio.id,
          djId: dj?.id ?? null,
          username,
          displayName: displayName ?? username,
          startedAt: new Date().toISOString(),
          endedAt: null,
          durationSeconds: null,
        });
      }
    }
    return store.updateRadio(radio.id, { isLive: true, liveDjName: displayName });
  }
  if (event.event === 'live-stop') {
    await store.closeOpenDjSession(radio.id, event.djUsername?.trim().toLowerCase() || undefined);
    return store.updateRadio(radio.id, { isLive: false, liveDjName: null });
  }
  // Liquidsoap/Icecast enviam entidades HTML; gravar já descodificado.
  const title = cleanDisplayText(event.title) || null;
  const artist = displayArtist(event.artist);
  if (!title && !artist) return radio;
  // Capa da biblioteca quando a faixa é conhecida (AutoDJ ou locutor).
  let coverUrl = event.coverUrl ?? null;
  if (!coverUrl && title) {
    const tracks = await store.listTracks(radio.id);
    const match = tracks.find(
      (t) =>
        cleanDisplayText(t.title).toLowerCase() === title.toLowerCase() &&
        (!artist || cleanDisplayText(t.artist).toLowerCase() === artist.toLowerCase()) &&
        t.coverUrl,
    );
    coverUrl = match?.coverUrl ?? null;
  }
  const changed = trackKey(title, artist) !== trackKey(radio.currentTitle, radio.currentArtist);
  const updated = await store.updateRadio(radio.id, {
    currentTitle: title ?? radio.currentTitle,
    currentArtist: artist ?? radio.currentArtist,
    currentCoverUrl: coverUrl ?? (changed ? null : radio.currentCoverUrl),
  });
  if (changed && title) {
    await recordPlayOnce(store, radio, title, artist, coverUrl ?? null);
  }
  return updated;
}

interface Runtime {
  radio: Radio;
  state: StreamState;
  handle: ProcessHandle | null;
  pid: number | null;
  startedAt: string | null;
  restartCount: number;
  attempts: number;
  lastError: string | null;
  logs: string[];
  generation: number;
  scriptHash: string | null;
  restartTimer: unknown;
  stableTimer: unknown;
}

export interface OrchestratorOptions {
  executor?: ProcessExecutor;
  /** Empurrar pedidos para o Liquidsoap (injetável para testes). */
  requestPusher?: RequestPusher;
  /** Avisado quando ouvintes/título mudam no polling do Icecast. */
  onNowPlayingChanged?: (radio: Radio) => void;
  scheduler?: Scheduler;
  /** Leitura do estado do Icecast (injetável para testes). */
  fetchIcecastStatus?: () => Promise<unknown>;
  logger?: Pick<Console, 'info' | 'warn' | 'error'>;
  /** Registo de eventos do sistema (Fase 5); por omissão grava no store. */
  /** Relógio injetável (grelha de programas; testes com relógio fake). */
  now?: () => Date;
  onSystemEvent?: (event: {
    kind: string;
    level: 'info' | 'warn' | 'error';
    radioId: string | null;
    message: string;
  }) => void;
}

const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const MAX_LOG_LINES = 200;
const STABLE_AFTER_MS = 60_000;

export class Orchestrator {
  private readonly executor: ProcessExecutor;
  private readonly scheduler: Scheduler;
  private readonly fetchStatus: () => Promise<unknown>;
  private readonly requestPusher: RequestPusher;
  private onNowPlayingChanged?: (radio: Radio) => void;
  private readonly log: Pick<Console, 'info' | 'warn' | 'error'>;
  private readonly dataDir: string;
  private runtimes = new Map<string, Runtime>();
  private icecast: {
    handle: ProcessHandle | null;
    configHash: string | null;
    attempts: number;
    generation: number;
    restartTimer: unknown;
    lastError: string | null;
    startedAt: string | null;
  } = {
    handle: null,
    configHash: null,
    attempts: 0,
    generation: 0,
    restartTimer: null,
    lastError: null,
    startedAt: null,
  };
  private readonly onSystemEvent?: OrchestratorOptions['onSystemEvent'];
  private pollTimer: unknown = null;
  private programmeTimer: unknown = null;
  private readonly nowFn: () => Date;
  private programmeByRadio = new Map<string, string | null>();
  private shuttingDown = false;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly config: Config,
    private readonly store: Store,
    opts: OrchestratorOptions = {},
  ) {
    this.executor = opts.executor ?? new ChildProcessExecutor();
    this.requestPusher = opts.requestPusher ?? new TcpRequestPusher();
    this.onNowPlayingChanged = opts.onNowPlayingChanged;
    this.scheduler = opts.scheduler ?? realScheduler;
    this.log = opts.logger ?? console;
    this.onSystemEvent = opts.onSystemEvent;
    this.nowFn = opts.now ?? (() => new Date());
    this.dataDir = resolve(config.orchestrator.dataDir);
    this.fetchStatus =
      opts.fetchIcecastStatus ??
      (async () => {
        const { host, port } = config.icecast;
        const res = await fetch(`http://${host}:${port}/status-json.xsl`, {
          signal: AbortSignal.timeout(5000),
        });
        if (!res.ok) throw new Error(`Icecast status HTTP ${res.status}`);
        return res.json();
      });
  }

  /** Grava um evento do sistema sem nunca falhar o orquestrador. */
  private emitEvent(
    kind: string,
    level: 'info' | 'warn' | 'error',
    radioId: string | null,
    message: string,
  ): void {
    try {
      if (this.onSystemEvent) this.onSystemEvent({ kind, level, radioId, message });
      else void this.store.addSystemEvent({ kind, level, radioId, message }).catch(() => undefined);
    } catch {
      /* eventos nunca derrubam o streaming */
    }
  }

  /** Estado do processo Icecast partilhado (página de estado). */
  icecastStatus(): {
    running: boolean;
    pid: number | null;
    restarts: number;
    lastError: string | null;
    startedAt: string | null;
  } {
    return {
      running: this.icecast.handle !== null,
      pid: this.icecast.handle?.pid ?? null,
      restarts: this.icecast.attempts,
      lastError: this.icecast.lastError,
      startedAt: this.icecast.startedAt,
    };
  }

  /** O Icecast responde ao /status-json.xsl? */
  async checkIcecastReachable(): Promise<boolean> {
    try {
      await this.fetchStatus();
      return true;
    } catch {
      return false;
    }
  }

  /** Liga o tempo real ao polling do Icecast (chamado pela API). */
  setNowPlayingListener(cb: (radio: Radio) => void): void {
    this.onNowPlayingChanged = cb;
  }

  /* ---------- caminhos e segredos derivados ---------- */

  private radioDir(slug: string) {
    return join(this.dataDir, 'radios', slug);
  }
  private icecastConfigFile() {
    return join(this.dataDir, 'icecast', 'icecast.xml');
  }

  /** Password harbor da rádio: derivada do token interno, nunca guardada na BD. */
  harborPassword(slug: string): string {
    return createHmac('sha256', this.config.orchestrator.internalToken)
      .update(`harbor:${slug}`)
      .digest('hex')
      .slice(0, 24);
  }

  private redact(line: string, slug?: string): string {
    const secrets = [
      this.config.icecast.sourcePassword,
      this.config.icecast.adminPassword,
      this.config.icecast.relayPassword,
      this.config.orchestrator.internalToken,
      ...(slug ? [this.harborPassword(slug)] : []),
    ].filter((s) => s.length >= 4);
    let out = line;
    for (const secret of secrets) out = out.split(secret).join('***');
    return out;
  }

  /** Serializa operações para criações/edições simultâneas não colidirem. */
  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => undefined);
    return run;
  }

  /* ---------- ciclo de vida global ---------- */

  /** Arranque: Icecast + reconciliação (rádios ativas voltam a tocar). */
  async start(): Promise<void> {
    this.shuttingDown = false;
    await mkdir(join(this.dataDir, 'icecast', 'logs'), { recursive: true });
    await this.syncIcecastConfig();
    this.startIcecast();
    await this.reconcile();
    const interval = this.config.orchestrator.pollIntervalMs;
    if (interval > 0) {
      this.pollTimer = this.scheduler.setInterval(() => {
        void this.pollIcecastOnce().catch(() => undefined);
      }, interval);
    }
    // Grelha de programas: a cada minuto, se o programa no ar mudou,
    // regenera a playlist (reload watch, sem derrubar ouvintes).
    this.programmeTimer = this.scheduler.setInterval(() => {
      void this.checkProgrammes().catch(() => undefined);
    }, 60_000);
    this.log.info('[orquestrador] iniciado');
    this.emitEvent('orchestrator.started', 'info', null, 'Orquestrador de streaming iniciado');
  }

  async shutdown(): Promise<void> {
    this.shuttingDown = true;
    if (this.pollTimer) this.scheduler.clearInterval(this.pollTimer);
    if (this.programmeTimer) this.scheduler.clearInterval(this.programmeTimer);
    for (const rt of this.runtimes.values()) this.stopProcess(rt);
    this.icecast.generation += 1;
    if (this.icecast.restartTimer) this.scheduler.clearTimeout(this.icecast.restartTimer);
    this.icecast.handle?.kill('SIGTERM');
    this.icecast.handle = null;
  }

  /** Garante que o estado dos processos corresponde ao estado na BD. */
  async reconcile(): Promise<void> {
    const radios = await this.store.listRadios();
    const known = new Set(radios.map((r) => r.id));
    for (const [id, rt] of this.runtimes) {
      if (!known.has(id)) {
        this.stopProcess(rt);
        this.runtimes.delete(id);
      }
    }
    for (const radio of radios) await this.syncRadio(radio);
  }

  /* ---------- sincronização por rádio ---------- */

  /**
   * Provisiona e (se ativa e ligada) arranca a rádio. Chamado ao criar,
   * editar limites/playlist e na reconciliação. Mudanças só de limites
   * recarregam o Icecast; playlist nova não reinicia o processo.
   */
  syncRadio(radio: Radio): Promise<void> {
    return this.enqueue(() => this.syncRadioInner(radio));
  }

  private async syncRadioInner(radioIn: Radio): Promise<void> {
    let radio = radioIn;
    const rt = this.runtimeFor(radio);
    rt.radio = radio;

    if (radio.status !== 'active' || !radio.streamEnabled) {
      this.stopProcess(rt);
      await this.syncIcecastConfig();
      return;
    }

    if (!radio.harborPort) {
      const port = await this.allocateHarborPort();
      radio = (await this.store.updateRadio(radio.id, { harborPort: port })) ?? { ...radio, harborPort: port };
      rt.radio = radio;
    }

    const scriptHash = await this.provision(radio);
    await this.syncIcecastConfig();

    if (!rt.handle) {
      rt.scriptHash = scriptHash;
      this.startProcess(rt);
    } else if (rt.scriptHash !== scriptHash) {
      // Bitrate/nome/harbor mudaram: reinicia só esta rádio.
      this.log.info(`[orquestrador] ${radio.slug}: configuração mudou, a reiniciar`);
      this.stopProcess(rt);
      rt.scriptHash = scriptHash;
      this.startProcess(rt);
    }
    // Playlist/limites apenas: ficheiros já atualizados, processo continua.
  }

  /**
   * Verifica transições da grelha: quando o programa no ar muda (e tem
   * playlist própria, ou deixa de ter), regenera a fila do AutoDJ.
   * O Liquidsoap apanha o playlist.m3u novo via reload watch.
   */
  async checkProgrammes(): Promise<string[]> {
    const changed: string[] = [];
    for (const radio of await this.store.listRadios()) {
      if (radio.status !== 'active' || !radio.streamEnabled) continue;
      const programmes = await this.store.listProgrammes(radio.id).catch(() => []);
      if (programmes.length === 0) continue;
      const current = programmeNowNext(programmes, radio.timezone, this.nowFn()).now;
      const currentId = current?.id ?? null;
      if (this.programmeByRadio.get(radio.id) !== currentId) {
        this.programmeByRadio.set(radio.id, currentId);
        await this.syncRadio(radio);
        changed.push(radio.slug);
        this.log.info(
          `[orquestrador] ${radio.slug}: programa agora é ${current ? `"${current.title}"` : 'AutoDJ predefinido'}`,
        );
      }
    }
    return changed;
  }

  /** Apaga a rádio do streaming: para o processo e limpa a pasta. */
  removeRadio(radio: Radio): Promise<void> {
    return this.enqueue(async () => {
      const rt = this.runtimes.get(radio.id);
      if (rt) {
        this.stopProcess(rt);
        this.runtimes.delete(radio.id);
      }
      await rm(this.radioDir(radio.slug), { recursive: true, force: true });
      await this.syncIcecastConfig();
    });
  }

  /** Liga/desliga manualmente (estado desejado persistido na BD). */
  async setStreamEnabled(radio: Radio, enabled: boolean): Promise<Radio> {
    const updated = (await this.store.updateRadio(radio.id, { streamEnabled: enabled })) ?? {
      ...radio,
      streamEnabled: enabled,
    };
    await this.syncRadio(updated);
    return updated;
  }

  /** Reinício manual imediato, com contador de tentativas a zero. */
  restartRadio(radio: Radio): Promise<void> {
    return this.enqueue(async () => {
      const rt = this.runtimeFor(radio);
      rt.radio = radio;
      rt.attempts = 0;
      this.stopProcess(rt);
      if (radio.status === 'active' && radio.streamEnabled) {
        await this.syncRadioInner(radio);
      }
    });
  }

  private runtimeFor(radio: Radio): Runtime {
    let rt = this.runtimes.get(radio.id);
    if (!rt) {
      rt = {
        radio,
        state: 'stopped',
        handle: null,
        pid: null,
        startedAt: null,
        restartCount: 0,
        attempts: 0,
        lastError: null,
        logs: [],
        generation: 0,
        scriptHash: null,
        restartTimer: null,
        stableTimer: null,
      };
      this.runtimes.set(radio.id, rt);
    }
    return rt;
  }

  private async allocateHarborPort(): Promise<number> {
    const radios = await this.store.listRadios();
    const used = new Set(radios.map((r) => r.harborPort).filter((p): p is number => !!p));
    let port = this.config.orchestrator.harborBasePort;
    while (used.has(port)) port += 1;
    return port;
  }

  /** Escreve pasta, playlist e script da rádio. Devolve o hash do script. */
  private async provision(radio: Radio): Promise<string> {
    const dir = this.radioDir(radio.slug);
    const mediaDir = join(dir, 'media');
    await mkdir(mediaDir, { recursive: true });

    // Fila de rotação: playlist predefinida (com pesos/regras/jingles) ou,
    // sem playlist predefinida, toda a biblioteca em shuffle.
    // Grelha de programas: playlist do programa no ar ganha à predefinida.
    const programmes = await this.store.listProgrammes(radio.id).catch(() => []);
    const currentProgramme = programmeNowNext(programmes, radio.timezone, this.nowFn()).now;
    this.programmeByRadio.set(radio.id, currentProgramme?.id ?? null);
    const scheduledPlaylist = currentProgramme?.playlistId
      ? await this.store.findPlaylistById(currentProgramme.playlistId)
      : null;
    const defaultPlaylist =
      scheduledPlaylist && scheduledPlaylist.radioId === radio.id
        ? scheduledPlaylist
        : await this.store.getDefaultPlaylist(radio.id);
    let queue;
    if (defaultPlaylist) {
      const entries = await this.store.listPlaylistTracks(defaultPlaylist.id);
      const rules = defaultPlaylist.rotation;
      let jingles: Awaited<ReturnType<Store['listTracks']>> = [];
      if (rules.jingleEveryTracks > 0 && rules.jinglePlaylistId) {
        const jinglePlaylist = await this.store.findPlaylistById(rules.jinglePlaylistId);
        if (jinglePlaylist && jinglePlaylist.radioId === radio.id) {
          jingles = (await this.store.listPlaylistTracks(jinglePlaylist.id)).map((e) => e.track);
        }
      }
      const seed = `${radio.slug}:${defaultPlaylist.id}:${entries.map((e) => `${e.track.id}:${e.weight}`).join(',')}:${JSON.stringify(rules)}`;
      queue = buildRotationQueue(entries, rules, jingles, seededRng(seed));
    } else {
      const tracks = await this.store.listTracks(radio.id);
      queue = buildRotationQueue(
        tracks.map((track, i) => ({ track, position: i, weight: 1 })),
        DEFAULT_ROTATION,
        [],
        seededRng(`${radio.slug}:biblioteca:${tracks.map((t) => t.id).join(',')}`),
      );
    }
    // Pedidos aceites ainda em fila vão à frente da rotação: fallback para
    // quando o AutoDJ (re)arranca e a fila telnet se perdeu.
    const queued = (await this.store.listRequests(radio.id))
      .filter((r) => r.status === 'queued' && r.trackId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const priority: { track: Track; requestId: string }[] = [];
    for (const request of queued) {
      const track = await this.store.findTrackById(request.trackId!);
      if (track && track.radioId === radio.id) priority.push({ track, requestId: request.id });
    }
    const playlistFile = join(dir, 'playlist.m3u');
    await writeFile(playlistFile, generatePlaylist(queue, mediaDir, priority), 'utf8');

    const script = generateLiquidsoapScript(radio, {
      icecastHost: this.config.icecast.host,
      icecastPort: this.config.icecast.port,
      sourcePassword: this.config.icecast.sourcePassword,
      harborPort: radio.harborPort ?? this.config.orchestrator.harborBasePort,
      harborPassword: this.harborPassword(radio.slug),
      requestTelnetPort: this.requestTelnetPort(radio),
      mediaDir,
      playlistFile,
      metadataWebhook: {
        url: `${this.config.orchestrator.apiInternalBaseUrl}/internal/metadata`,
        token: this.config.orchestrator.internalToken,
      },
    });
    // O script contém passwords: só o dono do processo o pode ler.
    await writeFile(join(dir, 'autodj.liq'), script, { encoding: 'utf8', mode: 0o600 });
    return hash(script);
  }

  /* ---------- processos Liquidsoap ---------- */

  private startProcess(rt: Runtime): void {
    const { slug } = rt.radio;
    const generation = ++rt.generation;
    rt.state = 'starting';
    let handle: ProcessHandle;
    try {
      handle = this.executor.spawn(this.config.orchestrator.liquidsoapBin, [
        join(this.radioDir(slug), 'autodj.liq'),
      ]);
    } catch (err) {
      this.onProcessGone(rt, generation, err instanceof Error ? err.message : String(err));
      return;
    }
    rt.handle = handle;
    rt.pid = handle.pid;
    rt.startedAt = new Date().toISOString();
    rt.state = 'running';
    rt.lastError = null;
    this.pushLog(rt, `[orquestrador] AutoDJ arrancado (pid ${handle.pid ?? '?'})`);
    handle.onOutput((line) => this.pushLog(rt, line));
    handle.onError((err) => this.onProcessGone(rt, generation, err.message));
    handle.onExit((code, signal) =>
      this.onProcessGone(rt, generation, `terminou (code=${code ?? '—'}, signal=${signal ?? '—'})`),
    );
    if (rt.stableTimer) this.scheduler.clearTimeout(rt.stableTimer);
    rt.stableTimer = this.scheduler.setTimeout(() => {
      rt.attempts = 0;
    }, STABLE_AFTER_MS);
  }

  private onProcessGone(rt: Runtime, generation: number, reason: string): void {
    if (generation !== rt.generation || this.shuttingDown) return;
    rt.handle = null;
    rt.pid = null;
    rt.lastError = this.redact(reason, rt.radio.slug);
    this.pushLog(rt, `[orquestrador] processo caiu: ${rt.lastError}`);
    if (rt.radio.status !== 'active' || !rt.radio.streamEnabled) {
      rt.state = 'stopped';
      return;
    }
    rt.attempts += 1;
    rt.restartCount += 1;
    const delay = Math.min(
      this.config.orchestrator.restartMaxDelayMs,
      this.config.orchestrator.restartBaseDelayMs * 2 ** (rt.attempts - 1),
    );
    rt.state = 'restarting';
    this.pushLog(rt, `[orquestrador] novo arranque em ${delay}ms (tentativa ${rt.attempts})`);
    this.emitEvent(
      'radio.crash',
      'error',
      rt.radio.id,
      `AutoDJ de ${rt.radio.slug} caiu (${rt.lastError}); novo arranque em ${delay}ms (tentativa ${rt.attempts})`,
    );
    if (rt.restartTimer) this.scheduler.clearTimeout(rt.restartTimer);
    rt.restartTimer = this.scheduler.setTimeout(() => {
      if (!this.shuttingDown && rt.radio.status === 'active' && rt.radio.streamEnabled) {
        this.startProcess(rt);
      }
    }, delay);
  }

  private stopProcess(rt: Runtime): void {
    rt.generation += 1;
    if (rt.restartTimer) this.scheduler.clearTimeout(rt.restartTimer);
    if (rt.stableTimer) this.scheduler.clearTimeout(rt.stableTimer);
    rt.restartTimer = null;
    rt.stableTimer = null;
    if (rt.handle) {
      rt.handle.kill('SIGTERM');
      this.pushLog(rt, '[orquestrador] AutoDJ parado');
    }
    rt.handle = null;
    rt.pid = null;
    rt.state = 'stopped';
  }

  private pushLog(rt: Runtime, line: string): void {
    rt.logs.push(`${new Date().toISOString()} ${this.redact(line, rt.radio.slug)}`);
    if (rt.logs.length > MAX_LOG_LINES) rt.logs.splice(0, rt.logs.length - MAX_LOG_LINES);
  }

  /* ---------- Icecast ---------- */

  /** Regenera a config com os mounts ativos e recarrega (SIGHUP) se mudou. */
  private async syncIcecastConfig(): Promise<void> {
    const radios = await this.store.listRadios();
    const xml = generateIcecastConfig(radios, {
      hostname: this.config.icecast.hostname,
      port: this.config.icecast.port,
      sourcePassword: this.config.icecast.sourcePassword,
      adminPassword: this.config.icecast.adminPassword,
      relayPassword: this.config.icecast.relayPassword,
      maxClients: this.config.icecast.maxClients,
      baseDir: '/usr/share/icecast2',
      logDir: join(this.dataDir, 'icecast', 'logs'),
      webRoot: '/usr/share/icecast2/web',
      adminRoot: '/usr/share/icecast2/admin',
    });
    const nextHash = hash(xml);
    if (nextHash === this.icecast.configHash) return;
    await mkdir(join(this.dataDir, 'icecast', 'logs'), { recursive: true });
    // Contém passwords de fonte/admin: permissões restritas.
    await writeFile(this.icecastConfigFile(), xml, { encoding: 'utf8', mode: 0o600 });
    const first = this.icecast.configHash === null;
    this.icecast.configHash = nextHash;
    if (!first && this.icecast.handle) {
      // SIGHUP recarrega mounts/limites sem derrubar os ouvintes ligados.
      this.icecast.handle.kill('SIGHUP');
      this.log.info('[orquestrador] config Icecast recarregada (SIGHUP)');
    }
  }

  private startIcecast(): void {
    if (this.icecast.handle || this.shuttingDown) return;
    const generation = ++this.icecast.generation;
    let handle: ProcessHandle;
    try {
      handle = this.executor.spawn(this.config.orchestrator.icecastBin, [
        '-c',
        this.icecastConfigFile(),
      ]);
    } catch (err) {
      this.onIcecastGone(generation, err instanceof Error ? err.message : String(err));
      return;
    }
    this.icecast.handle = handle;
    this.icecast.startedAt = new Date().toISOString();
    this.icecast.lastError = null;
    handle.onOutput((line) => this.log.info(`[icecast] ${this.redact(line)}`));
    handle.onError((err) => this.onIcecastGone(generation, err.message));
    handle.onExit((code, signal) =>
      this.onIcecastGone(generation, `terminou (code=${code ?? '—'}, signal=${signal ?? '—'})`),
    );
  }

  private onIcecastGone(generation: number, reason: string): void {
    if (generation !== this.icecast.generation || this.shuttingDown) return;
    this.icecast.handle = null;
    this.icecast.lastError = this.redact(reason);
    this.icecast.attempts += 1;
    const delay = Math.min(
      this.config.orchestrator.restartMaxDelayMs,
      this.config.orchestrator.restartBaseDelayMs * 2 ** (this.icecast.attempts - 1),
    );
    this.log.error(
      `[orquestrador] Icecast caiu (${this.redact(reason)}); novo arranque em ${delay}ms`,
    );
    this.emitEvent(
      'icecast.crash',
      'error',
      null,
      `Icecast caiu (${this.icecast.lastError}); novo arranque em ${delay}ms`,
    );
    if (this.icecast.restartTimer) this.scheduler.clearTimeout(this.icecast.restartTimer);
    this.icecast.restartTimer = this.scheduler.setTimeout(() => this.startIcecast(), delay);
  }

  /* ---------- estado, logs e metadados ---------- */

  /** Porta telnet local da fila de pedidos desta rádio. */
  requestTelnetPort(radio: Radio): number {
    const offset = Math.max(
      0,
      (radio.harborPort ?? this.config.orchestrator.harborBasePort) -
        this.config.orchestrator.harborBasePort,
    );
    return this.config.realtime.requestTelnetBasePort + offset;
  }

  /**
   * Empurra um pedido aceite para a fila do Liquidsoap: toca a seguir à
   * música atual. Devolve false se o AutoDJ não está a correr ou o push
   * falhou — nesse caso o pedido fica 'queued' e entra à frente da
   * playlist no próximo provisionamento (fallback sem derrubar ouvintes).
   */
  async pushRequest(radio: Radio, request: SongRequest, track: Track): Promise<boolean> {
    if (!this.isOnAir(radio.id)) return false;
    const annotate = (v: string) =>
      v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/:/g, '\\:');
    const path = join(this.radioDir(radio.slug), 'media', track.filePath);
    const uri =
      `annotate:title="${annotate(track.title)}",artist="${annotate(track.artist)}",` +
      `sr_request_id="${request.id}":${path}`;
    try {
      await this.requestPusher.push(this.requestTelnetPort(radio), uri);
      return true;
    } catch (err) {
      this.log.warn(
        `[orquestrador] ${radio.slug}: push de pedido falhou (${err instanceof Error ? err.message : err}); fica em fila na playlist`,
      );
      return false;
    }
  }

  /**
   * Salta a música atual do AutoDJ via telnet local ("saida.skip", o
   * comando de skip da fonte de saída com id="saida" no script gerado).
   * Devolve false se o AutoDJ não está a correr; lança se o telnet falhar.
   * Com locutor ao vivo o skip não tem efeito útil sobre a emissão dele.
   */
  async skipTrack(radio: Radio): Promise<boolean> {
    if (!this.isOnAir(radio.id)) return false;
    await this.requestPusher.command(this.requestTelnetPort(radio), 'saida.skip');
    this.pushLog(this.runtimes.get(radio.id)!, '[orquestrador] skip da música atual pedido no painel');
    return true;
  }

  isOnAir(radioId: string): boolean {
    return this.runtimes.get(radioId)?.state === 'running';
  }

  status(radio: Radio): RadioStreamStatus {
    const rt = this.runtimes.get(radio.id);
    return {
      radioId: radio.id,
      slug: radio.slug,
      state: rt?.state ?? 'stopped',
      pid: rt?.pid ?? null,
      startedAt: rt?.startedAt ?? null,
      restartCount: rt?.restartCount ?? 0,
      lastError: rt?.lastError ?? null,
      mount: radio.mount,
      streamUrl: `${this.config.streamPublicBaseUrl}${radio.mount}`,
      currentTitle: radio.currentTitle,
      currentArtist: radio.currentArtist,
      isLive: radio.isLive,
      listeners: radio.listeners,
      harbor: {
        host: this.config.orchestrator.harborPublicHost,
        port: radio.harborPort,
        mount: `/${radio.slug}`,
        user: 'source',
        password: this.harborPassword(radio.slug),
      },
    };
  }

  logs(radioId: string, limit = 100): string[] {
    const rt = this.runtimes.get(radioId);
    if (!rt) return [];
    return rt.logs.slice(-Math.max(1, Math.min(limit, MAX_LOG_LINES)));
  }

  /**
   * Lê /status-json.xsl do Icecast e atualiza ouvintes e título na BD.
   * Complementa o webhook do Liquidsoap; se o Icecast não responder,
   * mantém os últimos valores conhecidos (fallback gracioso).
   */
  async pollIcecastOnce(): Promise<void> {
    let sources;
    try {
      sources = parseIcecastStatus(await this.fetchStatus());
    } catch {
      return;
    }
    const byMount = new Map(sources.map((s) => [s.mount, s]));
    for (const radio of await this.store.listRadios()) {
      if (radio.status !== 'active') continue;
      const source = byMount.get(radio.mount);
      if (!source) {
        if (radio.listeners !== 0) await this.store.updateRadio(radio.id, { listeners: 0 });
        continue;
      }
      const patch: Partial<Radio> = {};
      if (source.listeners !== radio.listeners) patch.listeners = source.listeners;
      const sourceTitle = cleanDisplayText(source.title) || null;
      const sourceArtist = displayArtist(source.artist);
      const titleChanged =
        sourceTitle &&
        trackKey(sourceTitle, sourceArtist) !==
          trackKey(radio.currentTitle, radio.currentArtist);
      let historyCover: string | null = null;
      if (titleChanged) {
        patch.currentTitle = sourceTitle;
        patch.currentArtist = sourceArtist;
        const tracks = await this.store.listTracks(radio.id);
        const match = tracks.find(
          (t) =>
            cleanDisplayText(t.title).toLowerCase() === sourceTitle.toLowerCase() &&
            (!sourceArtist ||
              cleanDisplayText(t.artist).toLowerCase() === sourceArtist.toLowerCase()) &&
            t.coverUrl,
        );
        historyCover = match?.coverUrl ?? null;
        patch.currentCoverUrl = historyCover;
      }
      if (Object.keys(patch).length > 0) {
        const updated = await this.store.updateRadio(radio.id, patch);
        if (updated) this.onNowPlayingChanged?.(updated);
      }
      if (titleChanged && sourceTitle) {
        await recordPlayOnce(this.store, radio, sourceTitle, sourceArtist, historyCover);
      }
    }
  }
}
