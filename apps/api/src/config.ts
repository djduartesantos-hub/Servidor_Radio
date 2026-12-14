export interface Config {
  nodeEnv: string;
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
  security: {
    /** Origens CORS permitidas (lista); vazio = qualquer origem (só dev). */
    corsOrigins: string[];
    /** Confiar em X-Forwarded-For (atrás de reverse proxy). */
    trustProxy: boolean;
    /** Pedidos/minuto por IP (global). 0 = sem limite. */
    rateLimitPerMinute: number;
    /** Tentativas de login/minuto por IP. */
    loginRateLimitPerMinute: number;
    /** Registos/hora por IP. */
    registerRateLimitPerHour: number;
    /** Uploads/hora por utilizador. */
    uploadRateLimitPerHour: number;
    /** Pedidos musicais/minuto por IP (além das regras por rádio). */
    requestRateLimitPerMinute: number;
    /** Mensagens de chat HTTP/minuto por IP. */
    chatRateLimitPerMinute: number;
    /** Falhas de login seguidas até bloquear a conta/IP. */
    loginMaxFailures: number;
    /** Janela (minutos) para contar falhas e duração base do bloqueio. */
    loginLockoutMinutes: number;
  };
  stats: {
    /** Intervalo de amostragem de ouvintes (segundos); 0 desliga. */
    sampleIntervalSeconds: number;
    /** Dias de retenção das amostras de ouvintes. */
    sampleRetentionDays: number;
    /** Alerta de disco acima desta percentagem (0-100). */
    diskAlertPercent: number;
  };
  backup: {
    /** Pasta de destino dos backups. */
    dir: string;
    /** Quantos backups manter (rotação). */
    keep: number;
    /** Intervalo de backup automático (horas); 0 = só manual. */
    intervalHours: number;
  };
  commercial: {
    /** Dias de graça após o vencimento antes de suspender. */
    graceDays: number;
    /** Dias antes do vencimento para gerar fatura/lembrete. */
    invoiceLeadDays: number;
    /** Intervalo do ciclo de faturação (minutos; 0 desliga o timer). */
    billingTickMinutes: number;
    /** Segredo do webhook Stripe (vazio = webhook desativado). */
    stripeWebhookSecret: string;
    /** Segredo do webhook MB WAY/Ifthenpay (vazio = desativado). */
    mbwayWebhookSecret: string;
    /** SMTP opcional para lembretes por email (sem host, só painel). */
    smtp: { host: string; port: number; user: string; password: string; from: string; secure: boolean };
    /** Domínio base da plataforma, para instruções DNS dos domínios próprios. */
    platformDomain: string;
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

const WEAK_SECRETS: Record<string, string[]> = {
  JWT_SECRET: ['dev-only-secret-change-me', 'troca-este-segredo', 'test-secret'],
  INTERNAL_TOKEN: ['dev-only-internal-token', 'troca-este-token-interno'],
  ADMIN_PASSWORD: ['admin12345'],
  ICECAST_SOURCE_PASSWORD: ['source-password-dev'],
  ICECAST_ADMIN_PASSWORD: ['admin-password-dev'],
  ICECAST_RELAY_PASSWORD: ['relay-password-dev'],
};

/**
 * Em produção a API recusa arrancar com segredos por omissão/fracos:
 * qualquer valor conhecido do repositório ou demasiado curto é rejeitado.
 * Devolve a lista de problemas (vazia = ok) para ser testável.
 */
export function productionSecretProblems(env: NodeJS.ProcessEnv): string[] {
  if (env.NODE_ENV !== 'production') return [];
  const problems: string[] = [];
  for (const [name, weak] of Object.entries(WEAK_SECRETS)) {
    const value = env[name];
    if (!value) problems.push(`${name} não está definido`);
    else if (weak.includes(value)) problems.push(`${name} está com o valor por omissão`);
    else if (value.length < 12) problems.push(`${name} é demasiado curto (mínimo 12 caracteres)`);
  }
  if (!env.DATABASE_URL) problems.push('DATABASE_URL não está definido (memória não serve em produção)');
  else if (env.DATABASE_URL.includes('radio-dev-password')) {
    problems.push('DATABASE_URL usa a password por omissão do Postgres');
  }
  return problems;
}

/**
 * URL pública do stream. Atrás de proxy (Coolify), a variável gerada
 * inclui a porta interna do contentor (ex.: http://api-...sslip.io:8000/),
 * mas publicamente o stream entra pela porta normal do proxy — a porta
 * interna tem de sair, senão o player liga à porta errada do host.
 */
function normalizeStreamPublicBaseUrl(env: NodeJS.ProcessEnv): string {
  const raw = (env.STREAM_PUBLIC_BASE_URL ?? 'http://localhost:8000').replace(/\/$/, '');
  if (env.STREAM_PUBLIC_VIA_PROXY !== 'true') return raw;
  try {
    const url = new URL(raw);
    url.port = '';
    return url.toString().replace(/\/$/, '');
  } catch {
    return raw;
  }
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const problems = productionSecretProblems(env);
  if (problems.length > 0) {
    throw new Error(
      `Configuração insegura para produção:\n- ${problems.join('\n- ')}\n` +
        'Define segredos fortes no .env (ver README > Checklist de produção).',
    );
  }
  const port = Number(env.API_PORT ?? 3333);
  const jwtSecret = env.JWT_SECRET ?? 'dev-only-secret-change-me';
  const internalToken = env.INTERNAL_TOKEN ?? 'dev-only-internal-token';
  return {
    nodeEnv: env.NODE_ENV ?? 'development',
    port,
    databaseUrl: env.DATABASE_URL || null,
    jwtSecret,
    // Sessões curtas com rotação via POST /auth/refresh.
    jwtExpiresInSeconds: Number(env.JWT_EXPIRES_IN_SECONDS ?? 86400),
    seedDemo: env.SEED_DEMO === 'true',
    adminEmail: env.ADMIN_EMAIL ?? 'admin@exemplo.pt',
    adminPassword: env.ADMIN_PASSWORD ?? 'admin12345',
    streamPublicBaseUrl: normalizeStreamPublicBaseUrl(env),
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
    security: {
      corsOrigins: (env.CORS_ORIGINS ?? '')
        .split(',')
        .map((o) => o.trim())
        .filter(Boolean),
      trustProxy: bool(env.TRUST_PROXY, false),
      rateLimitPerMinute: Number(env.RATE_LIMIT_PER_MINUTE ?? 600),
      loginRateLimitPerMinute: Number(env.LOGIN_RATE_LIMIT_PER_MINUTE ?? 20),
      registerRateLimitPerHour: Number(env.REGISTER_RATE_LIMIT_PER_HOUR ?? 10),
      uploadRateLimitPerHour: Number(env.UPLOAD_RATE_LIMIT_PER_HOUR ?? 60),
      requestRateLimitPerMinute: Number(env.REQUEST_RATE_LIMIT_PER_MINUTE ?? 30),
      chatRateLimitPerMinute: Number(env.CHAT_RATE_LIMIT_PER_MINUTE ?? 60),
      loginMaxFailures: Number(env.LOGIN_MAX_FAILURES ?? 5),
      loginLockoutMinutes: Number(env.LOGIN_LOCKOUT_MINUTES ?? 15),
    },
    stats: {
      sampleIntervalSeconds: Number(env.STATS_SAMPLE_INTERVAL_SECONDS ?? 60),
      sampleRetentionDays: Number(env.STATS_SAMPLE_RETENTION_DAYS ?? 90),
      diskAlertPercent: Number(env.DISK_ALERT_PERCENT ?? 85),
    },
    backup: {
      dir: env.BACKUP_DIR ?? './backups',
      keep: Number(env.BACKUP_KEEP ?? 7),
      intervalHours: Number(env.BACKUP_INTERVAL_HOURS ?? 0),
    },
    commercial: {
      graceDays: Number(env.BILLING_GRACE_DAYS ?? 7),
      invoiceLeadDays: Number(env.BILLING_INVOICE_LEAD_DAYS ?? 3),
      billingTickMinutes: Number(env.BILLING_TICK_MINUTES ?? 60),
      stripeWebhookSecret: env.STRIPE_WEBHOOK_SECRET ?? '',
      mbwayWebhookSecret: env.MBWAY_WEBHOOK_SECRET ?? '',
      smtp: {
        host: env.SMTP_HOST ?? '',
        port: Number(env.SMTP_PORT ?? 587),
        user: env.SMTP_USER ?? '',
        password: env.SMTP_PASSWORD ?? '',
        from: env.SMTP_FROM ?? '',
        secure: bool(env.SMTP_SECURE, false),
      },
      platformDomain: (env.PLATFORM_DOMAIN ?? 'localhost').toLowerCase(),
    },
    icecast: {
      host: env.ICECAST_HOST ?? '127.0.0.1',
      port: Number(env.ICECAST_PORT ?? 8000),
      sourcePassword: env.ICECAST_SOURCE_PASSWORD ?? 'source-password-dev',
      adminPassword: env.ICECAST_ADMIN_PASSWORD ?? 'admin-password-dev',
      relayPassword: env.ICECAST_RELAY_PASSWORD ?? 'relay-password-dev',
      hostname: (env.ICECAST_HOSTNAME ?? 'localhost').replace(/:\d+$/, ''),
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
