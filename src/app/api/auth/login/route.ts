import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { verifyPassword, createSessionToken, ensureInitialAdmin } from '@/lib/auth';

export async function POST(req: NextRequest) {
  try {
    await ensureInitialAdmin();

    const body = await req.json();
    const email = (body.email || '').trim().toLowerCase();
    const password = body.password || '';

    if (!email || !password) {
      return NextResponse.json({ ok: false, error: 'Introduce tu email y contraseña.' }, { status: 400 });
    }

    const user = await prisma.user.findFirst({
      where: { email: { equals: email } },
    });

    if (!user) {
      return NextResponse.json({ ok: false, error: 'Usuario o contraseña incorrectos.' }, { status: 401 });
    }

    if (!user.isActive) {
      return NextResponse.json({ ok: false, error: 'Esta cuenta de usuario está desactivada. Contacta con el administrador.' }, { status: 403 });
    }

    const isValid = verifyPassword(password, user.passwordHash);
    if (!isValid) {
      return NextResponse.json({ ok: false, error: 'Usuario o contraseña incorrectos.' }, { status: 401 });
    }

    // Crear token de sesión
    const token = createSessionToken({
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
    });

    const response = NextResponse.json({
      ok: true,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        hasCustomBC: !!(user.bcTenantId && user.bcClientId && user.bcClientSecret),
      },
    });

    // Guardar cookie de sesión HTTP-only
    response.cookies.set('becentis_session', token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/',
      maxAge: 30 * 24 * 60 * 60, // 30 días
    });

    return response;
  } catch (error: any) {
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }
}
