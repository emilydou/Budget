import { randomBytes, scryptSync, timingSafeEqual, createHash } from 'node:crypto';

const PASSWORD_BYTES = 64;

export function hashPassword(password) {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, PASSWORD_BYTES);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

export function verifyPassword(password, encoded) {
  if (typeof encoded !== 'string') return false;
  const [algorithm, saltHex, hashHex] = encoded.split('$');
  if (algorithm !== 'scrypt' || !saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, 'hex');
  if (expected.length !== PASSWORD_BYTES) return false;
  const actual = scryptSync(password, Buffer.from(saltHex, 'hex'), PASSWORD_BYTES);
  return timingSafeEqual(actual, expected);
}

export function createSessionToken() {
  return randomBytes(32).toString('base64url');
}

export function hashSessionToken(token) {
  return createHash('sha256').update(token).digest('hex');
}

export function isValidPassword(password) {
  return typeof password === 'string' && password.length >= 12 && password.length <= 128;
}

export function getCookie(cookieHeader, name) {
  const entry = String(cookieHeader ?? '')
    .split(';')
    .map((item) => item.trim())
    .find((item) => item.startsWith(`${name}=`));
  return entry ? entry.slice(name.length + 1) : null;
}

export function sessionCookie(token, maxAge, secure = false) {
  return [
    `planner_session=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${maxAge}`,
    ...(secure ? ['Secure'] : []),
  ].join('; ');
}

export function clearedSessionCookie(secure = false) {
  return [
    'planner_session=',
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    'Max-Age=0',
    ...(secure ? ['Secure'] : []),
  ].join('; ');
}
