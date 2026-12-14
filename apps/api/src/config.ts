export interface Config {
  port: number;
  databaseUrl: string | null;
  jwtSecret: string;
  jwtExpiresInSeconds: number;
  seedDemo: boolean;
  adminEmail: string;
  adminPassword: string;
  streamPublicBaseUrl: string;
  uploads: {
    /** Tamanho máximo por ficheiro de música (MB). */
    maxFileMb: number;
    /** Máximo de ficheiros por pedido de upload. */
    maxFiles: number;
    /** Tamanho máximo de uma capa enviada manualmente (MB). */
    maxCoverMb: number;
  };
  realtime: {
    /** Heartbeat WebSocket (ping/pong) em ms; 0 desliga. */
    heartbeatMs: number;
    /** Máximo de ligações WS simultâneas por IP. */
    maxConnectionsPerIp: number;
    /** Máximo de mensagens de chat por minuto por ligação/IP. */
    chatMessagesPerMinute: number;
    /** Primeira porta telnet do Liquidsoap (fila de pedidos), uma por rádio. */
    requestTelnetBasePort: number;
  };
  icecast: {
    host: string;
    port: number;
    sourcePassword: string;
    adminPassword: string;
    relayPassword: string;
    hostname: string;
    maxClients: number;
  };
  orchestrator: {
    /** Liga o orquestrador de streaming (processos Liquidsoap + Icecast). */
    enabled: boolean;
    /** Pasta de trabalho: configs geradas, playlists, logs e media por rádio. */
    dataDir: string;
    liquidsoapBin: string;
    icecastBin: string;
    /** Primeira porta harbor; cada rádio recebe uma porta a partir daqui. */
    harborBasePort: number;
    /** Host público onde os locutores ligam (para mostrar no painel). */
    harborPublicHost: string;
    /** Token partilhado entre Liquidsoap e API para o webhook de metadados. */
    internalToken: string;
    /** URL interna onde o Liquidsoap chama o webhook de metadados. */
    apiInternalBaseUrl: string;
    /** Intervalo de leitura do estado do Icecast (ouvintes/título). */
    pollIntervalMs: number;
    restartBaseDelayMs: number;
    restartMaxDelayMs: number;
  };
}

const bool = (v: string | undefined, fallback: boolean) =>
  v === undefined ? fallback : v === 'true' || v === '1';

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const jwtSecret = env.JWT_SECRET ?? 'dev-only-secret-change-me';
  if (env.NODE_ENV === 'production' && jwtSecret === 'dev-only-secret-change-me') {
    throw new Error('JWT_SECRET tem de ser definido em produção');
  }
  const port = Number(env.API_PORT ?? 3333);
  const internalToken = env.INTERNAL_TOKEN ?? 'dev-only-internal-token';
  if (env.NODE_ENV === 'production' && internalToken === 'dev-only-internal-token') {
    throw new Error('INTERNAL_TOKEN tem de ser definido em produção');
  }
  return {
    port,
    databaseUrl: env.DATABASE_URL || null,
    jwtSecret,
    jwtExpiresInSeconds: Number(env.JWT_EXPIRES_IN_SECONDS ?? 604800),
    seedDemo: env.SEED_DEMO === 'true',
    adminEmail: env.ADMIN_EMAIL ?? 'admin@exemplo.pt',
    adminPassword: env.ADMIN_PASSWORD ?? 'admin12345',
    streamPublicBaseUrl: (env.STREAM_PUBLIC_BASE_URL ?? 'http://localhost:8000').replace(/\/$/, ''),
    uploads: {
      maxFileMb: Number(env.UPLOAD_MAX_FILE_MB ?? 50),
      maxFiles: Number(env.UPLOAD_MAX_FILES ?? 50),
      maxCoverMb: Number(env.UPLOAD_MAX_COVER_MB ?? 5),
    },
    realtime: {
      heartbeatMs: Number(env.WS_HEARTBEAT_MS ?? 30000),
      maxConnectionsPerIp: Number(env.WS_MAX_CONNECTIONS_PER_IP ?? 20),
      chatMessagesPerMinute: Number(env.CHAT_MESSAGES_PER_MINUTE ?? 20),
      requestTelnetBasePort: Number(env.REQUEST_TELNET_BASE_PORT ?? 18001),
    },
    icecast: {
      host: env.ICECAST_HOST ?? '127.0.0.1',
      port: Number(env.ICECAST_PORT ?? 8000),
      sourcePassword: env.ICECAST_SOURCE_PASSWORD ?? 'source-password-dev',
      adminPassword: env.ICECAST_ADMIN_PASSWORD ?? 'admin-password-dev',
      relayPassword: env.ICECAST_RELAY_PASSWORD ?? 'relay-password-dev',
      hostname: env.ICECAST_HOSTNAME ?? 'localhost',
      maxClients: Number(env.ICECAST_MAX_CLIENTS ?? 1000),
    },
    orchestrator: {
      enabled: bool(env.ORCHESTRATOR_ENABLED, true),
      dataDir: env.STREAM_DATA_DIR ?? './data',
      liquidsoapBin: env.LIQUIDSOAP_BIN ?? 'liquidsoap',
      icecastBin: env.ICECAST_BIN ?? 'icecast2',
      harborBasePort: Number(env.HARBOR_BASE_PORT ?? 8001),
      harborPublicHost: env.HARBOR_PUBLIC_HOST ?? 'localhost',
      internalToken,
      apiInternalBaseUrl: (env.API_INTERNAL_URL ?? `http://127.0.0.1:${port}`).replace(/\/$/, ''),
      pollIntervalMs: Number(env.ICECAST_POLL_INTERVAL_MS ?? 15000),
      restartBaseDelayMs: Number(env.STREAM_RESTART_BASE_MS ?? 2000),
      restartMaxDelayMs: Number(env.STREAM_RESTART_MAX_MS ?? 60000),
    },
  };
}
