export interface Config {
  port: number;
  databaseUrl: string | null;
  jwtSecret: string;
  jwtExpiresInSeconds: number;
  seedDemo: boolean;
  adminEmail: string;
  adminPassword: string;
  streamPublicBaseUrl: string;
  icecast: { host: string; port: number; sourcePassword: string };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const jwtSecret = env.JWT_SECRET ?? 'dev-only-secret-change-me';
  if (env.NODE_ENV === 'production' && jwtSecret === 'dev-only-secret-change-me') {
    throw new Error('JWT_SECRET tem de ser definido em produção');
  }
  return {
    port: Number(env.API_PORT ?? 3333),
    databaseUrl: env.DATABASE_URL || null,
    jwtSecret,
    jwtExpiresInSeconds: Number(env.JWT_EXPIRES_IN_SECONDS ?? 604800),
    seedDemo: env.SEED_DEMO === 'true',
    adminEmail: env.ADMIN_EMAIL ?? 'admin@exemplo.pt',
    adminPassword: env.ADMIN_PASSWORD ?? 'admin12345',
    streamPublicBaseUrl: (env.STREAM_PUBLIC_BASE_URL ?? 'http://localhost:8000').replace(/\/$/, ''),
    icecast: {
      host: env.ICECAST_HOST ?? 'localhost',
      port: Number(env.ICECAST_PORT ?? 8000),
      sourcePassword: env.ICECAST_SOURCE_PASSWORD ?? 'source-password-dev',
    },
  };
}
