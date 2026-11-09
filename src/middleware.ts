import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';

export function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // 1. Permitir archivos estáticos, recursos de Next.js, logo e imágenes públicas
  if (
    pathname.startsWith('/_next') ||
    pathname.startsWith('/api/auth') ||
    pathname === '/favicon.ico' ||
    pathname === '/becentis-logo.png' ||
    pathname.match(/\.(png|jpg|jpeg|svg|webp|ico|css|js)$/)
  ) {
    return NextResponse.next();
  }

  const sessionCookie = request.cookies.get('becentis_session')?.value;

  // 2. Si visita la página de login
  if (pathname === '/login') {
    // Si ya está autenticado, redirigir al panel OCR
    if (sessionCookie) {
      return NextResponse.redirect(new URL('/ocr', request.url));
    }
    return NextResponse.next();
  }

  // 3. Si no tiene sesión activa
  if (!sessionCookie) {
    // Si es una llamada a API interna (no auth), devolver 401 Unauthorized
    if (pathname.startsWith('/api/')) {
      return NextResponse.json({ ok: false, error: 'No autenticado. Inicie sesión.' }, { status: 401 });
    }
    // Si es una página web, redirigir al login
    const loginUrl = new URL('/login', request.url);
    loginUrl.searchParams.set('from', pathname);
    return NextResponse.redirect(loginUrl);
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    /*
     * Aplica a todas las rutas excepto:
     * - _next/static (archivos estáticos)
     * - _next/image (optimización de imágenes)
     * - favicon.ico (icono)
     */
    '/((?!_next/static|_next/image|favicon.ico).*)',
  ],
};
