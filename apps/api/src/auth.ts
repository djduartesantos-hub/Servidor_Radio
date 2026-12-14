import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { UserRole } from '@servidor-radio/shared';

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('hex');
  const hash = scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${hash}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [scheme, salt, expected] = stored.split('$');
  if (scheme !== 'scrypt' || !salt || !expected) return false;
  const actual = scryptSync(password, salt, 64);
  const expectedBuf = Buffer.from(expected, 'hex');
  return actual.length === expectedBuf.length && timingSafeEqual(actual, expectedBuf);
}

export interface TokenPayload {
  sub: string;
  email: string;
  role: UserRole;
  iat: number;
  exp: number;
  /** ID da sessão, para revogação no logout/rotação. */
  jti: string;
}

/**
 * Política mínima de passwords (contas e locutores): 8+ caracteres com
 * letras e números. Devolve a mensagem de erro ou null se estiver ok.
 */
export function passwordPolicyError(password: string): string | null {
  if (password.length < 8) return 'a palavra-passe tem de ter pelo menos 8 caracteres';
  if (password.length > 200) return 'a palavra-passe é demasiado longa';
  if (!/[a-zA-Z]/.test(password) || !/[0-9]/.test(password)) {
    return 'a palavra-passe tem de misturar letras e números';
  }
  return null;
}

const b64url = (input: Buffer | string) => Buffer.from(input).toString('base64url');

export function signToken(
  payload: Omit<TokenPayload, 'exp' | 'iat' | 'jti'>,
  secret: string,
  expiresInSeconds: number,
): string {
  const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const iat = Math.floor(Date.now() / 1000);
  const body = b64url(
    JSON.stringify({
      ...payload,
      iat,
      jti: randomBytes(12).toString('hex'),
      exp: iat + expiresInSeconds,
    }),
  );
  const signature = createHmac('sha256', secret).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${signature}`;
}

export function verifyToken(token: string, secret: string): TokenPayload | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [header, body, signature] = parts;
  const expected = createHmac('sha256', secret).update(`${header}.${body}`).digest();
  const actual = Buffer.from(signature, 'base64url');
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
  try {
    const parsedHeader = JSON.parse(Buffer.from(header, 'base64url').toString('utf8')) as {
      alg?: string;
    };
    if (parsedHeader.alg !== 'HS256') return null;
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as TokenPayload;
    if (!payload.sub || payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}
