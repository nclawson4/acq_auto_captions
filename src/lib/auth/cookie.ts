import { createHmac, timingSafeEqual } from 'node:crypto';

export const COOKIE_NAME = 'cap_session';
const SECRET = () => process.env.APP_PASSWORD ?? '';

export function signSession(): string {
  const payload = `v1:${Date.now()}`;
  const sig = createHmac('sha256', SECRET()).update(payload).digest('hex');
  return `${payload}:${sig}`;
}

export function verifySession(value: string | undefined): boolean {
  if (!value) return false;
  const parts = value.split(':');
  if (parts.length !== 3) return false;
  const [v, ts, sig] = parts;
  if (v !== 'v1') return false;
  const expected = createHmac('sha256', SECRET()).update(`${v}:${ts}`).digest('hex');
  const a = Buffer.from(sig, 'hex');
  const b = Buffer.from(expected, 'hex');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}
