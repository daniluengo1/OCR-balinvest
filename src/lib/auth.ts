import crypto from 'crypto';
import prisma from '@/lib/prisma';

export type UserSession = {
  id: string;
  email: string;
  name: string;
  role: string;
};

// 1. Funciones de Hashing seguro con PBKDF2 (sin dependencias externas)
export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.pbkdf2Sync(password, salt, 1000, 64, 'sha512').toString('hex');
  return `${salt}:${hash}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  if (!storedHash || !storedHash.includes(':')) return false;
  const [salt, key] = storedHash.split(':');
  const hash = crypto.pbkdf2Sync(password, salt, 1000, 64, 'sha512').toString('hex');
  return key === hash;
}

// 2. Tokens de sesión firmados (HMAC-SHA256)
const SESSION_SECRET = process.env.SESSION_SECRET || 'becentis-ocr-session-secret-key-2026';

export function createSessionToken(user: { id: string; email: string; name: string; role: string }): string {
  const payload = {
    sub: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    exp: Date.now() + 30 * 24 * 60 * 60 * 1000, // 30 días de validez
  };
  const str = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(str).digest('base64url');
  return `${str}.${sig}`;
}

export function verifySessionToken(token: string): UserSession | null {
  if (!token || !token.includes('.')) return null;
  const [str, sig] = token.split('.');
  const expectedSig = crypto.createHmac('sha256', SESSION_SECRET).update(str).digest('base64url');
  if (sig !== expectedSig) return null;
  try {
    const payload = JSON.parse(Buffer.from(str, 'base64url').toString('utf-8'));
    if (payload.exp && Date.now() > payload.exp) return null;
    return { id: payload.sub, email: payload.email, name: payload.name, role: payload.role };
  } catch {
    return null;
  }
}

// 3. Obtener el usuario autenticado de la petición actual
export async function getCurrentUser() {
  try {
    const { cookies } = await import('next/headers');
    const cookieStore = await cookies();
    const token = cookieStore.get('becentis_session')?.value;
    if (!token) return null;

    const session = verifySessionToken(token);
    if (!session?.id) return null;

    const user = await prisma.user.findUnique({
      where: { id: session.id },
    });

    if (!user || !user.isActive) return null;
    return user;
  } catch {
    return null;
  }
}

// 4. Semilla de administrador inicial automático
export async function ensureInitialAdmin() {
  try {
    const count = await prisma.user.count();
    if (count === 0) {
      console.log('Inicializando usuario administrador por defecto: admin@becentis.com');
      await prisma.user.create({
        data: {
          email: 'admin@becentis.com',
          name: 'Administrador BeCentis',
          passwordHash: hashPassword('BeCentis2026!'),
          role: 'ADMIN',
          isActive: true,
        },
      });
    }
  } catch (err: any) {
    console.warn('Aviso comprobando administrador inicial:', err.message);
  }
}
