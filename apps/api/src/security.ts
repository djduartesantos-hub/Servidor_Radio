/**
 * Endurecimento da API (Fase 5): headers de segurança, rate limiting por
 * janela fixa e bloqueio progressivo de login. Implementado à mão, sem
 * dependências novas: o desenho é simples, auditável e testável. Numa
 * instalação com várias instâncias da API, estes contadores em memória
 * devem passar para Redis (documentado no README).
 */

export interface RateLimitResult {
  allowed: boolean;
  /** Pedidos restantes na janela atual. */
  remaining: number;
  /** Segundos até a janela reabrir (para Retry-After). */
  retryAfterSeconds: number;
}

/** Rate limiter de janela fixa por chave (IP, utilizador, email…). */
export class RateLimiter {
  private buckets = new Map<string, { count: number; windowStart: number }>();

  constructor(private readonly now: () => number = Date.now) {}

  /**
   * Regista um pedido. limit <= 0 desliga o limite.
   * A janela é fixa a partir do primeiro pedido da chave.
   */
  hit(key: string, limit: number, windowMs: number): RateLimitResult {
    if (limit <= 0) return { allowed: true, remaining: Number.POSITIVE_INFINITY, retryAfterSeconds: 0 };
    const now = this.now();
    let bucket = this.buckets.get(key);
    if (!bucket || now - bucket.windowStart >= windowMs) {
      bucket = { count: 0, windowStart: now };
      this.buckets.set(key, bucket);
      this.prune(now, windowMs);
    }
    bucket.count += 1;
    const retryAfterSeconds = Math.max(1, Math.ceil((bucket.windowStart + windowMs - now) / 1000));
    return {
      allowed: bucket.count <= limit,
      remaining: Math.max(0, limit - bucket.count),
      retryAfterSeconds,
    };
  }

  /** Evita crescimento sem limite do mapa de chaves. */
  private prune(now: number, windowMs: number): void {
    if (this.buckets.size < 10000) return;
    for (const [key, bucket] of this.buckets) {
      if (now - bucket.windowStart >= windowMs) this.buckets.delete(key);
    }
  }
}

/**
 * Headers de segurança para respostas da API (equivalente ao essencial do
 * helmet). A API devolve JSON e capas; não serve HTML, por isso a CSP é
 * fechada. HSTS só faz sentido atrás de HTTPS (reverse proxy).
 */
export function securityHeaders(production: boolean): Record<string, string> {
  const headers: Record<string, string> = {
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'referrer-policy': 'no-referrer',
    'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
    'cross-origin-resource-policy': 'same-site',
    'permissions-policy': 'camera=(), microphone=(), geolocation=()',
  };
  if (production) {
    headers['strict-transport-security'] = 'max-age=31536000; includeSubDomains';
  }
  return headers;
}

/**
 * Bloqueio progressivo de login: após `maxFailures` falhas dentro da
 * janela, a conta/IP fica bloqueada por lockoutMinutes × 2^(excesso),
 * com teto de 24h. Devolve os minutos de bloqueio restantes (0 = livre).
 */
export function loginLockoutMinutesLeft(
  failures: { createdAt: string }[],
  maxFailures: number,
  lockoutMinutes: number,
  now: Date = new Date(),
): number {
  if (maxFailures <= 0 || failures.length < maxFailures) return 0;
  const sorted = [...failures].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const last = sorted[sorted.length - 1];
  const excess = failures.length - maxFailures;
  const lockMinutes = Math.min(24 * 60, lockoutMinutes * 2 ** excess);
  const unlockAt = Date.parse(last.createdAt) + lockMinutes * 60_000;
  const leftMs = unlockAt - now.getTime();
  return leftMs > 0 ? Math.ceil(leftMs / 60_000) : 0;
}
