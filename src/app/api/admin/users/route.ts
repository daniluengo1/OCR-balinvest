import { NextRequest, NextResponse } from 'next/server';
import prisma from '@/lib/prisma';
import { getCurrentUser, hashPassword } from '@/lib/auth';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const current = await getCurrentUser();
    if (!current || current.role !== 'ADMIN') {
      return NextResponse.json({ ok: false, error: 'Acceso no autorizado. Se requieren permisos de administrador.' }, { status: 403 });
    }

    const users = await prisma.user.findMany({
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        isActive: true,
        bcTenantId: true,
        bcClientId: true,
        bcEnvironment: true,
        bcCompanyId: true,
        // No devolver clientSecret completo, solo si existe o los últimos 4 caracteres
        createdAt: true,
        updatedAt: true,
      },
    });

    return NextResponse.json({ ok: true, users });
  } catch (error: any) {
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const current = await getCurrentUser();
    if (!current || current.role !== 'ADMIN') {
      return NextResponse.json({ ok: false, error: 'Acceso no autorizado. Se requieren permisos de administrador.' }, { status: 403 });
    }

    const body = await req.json();
    const {
      id,
      name,
      email,
      password,
      role = 'USER',
      isActive = true,
      bcTenantId,
      bcClientId,
      bcClientSecret,
      bcEnvironment,
      bcCompanyId,
    } = body;

    if (!name?.trim() || !email?.trim()) {
      return NextResponse.json({ ok: false, error: 'El nombre y el email son obligatorios.' }, { status: 400 });
    }

    const cleanEmail = email.trim().toLowerCase();

    // Actualizar usuario existente
    if (id) {
      const existing = await prisma.user.findUnique({ where: { id } });
      if (!existing) {
        return NextResponse.json({ ok: false, error: 'Usuario no encontrado.' }, { status: 404 });
      }

      const updateData: any = {
        name: name.trim(),
        email: cleanEmail,
        role: role === 'ADMIN' ? 'ADMIN' : 'USER',
        isActive: Boolean(isActive),
        bcTenantId: bcTenantId?.trim() || null,
        bcClientId: bcClientId?.trim() || null,
        bcEnvironment: bcEnvironment?.trim() || null,
        bcCompanyId: bcCompanyId?.trim() || null,
      };

      if (password && password.trim().length >= 6) {
        updateData.passwordHash = hashPassword(password.trim());
      }

      if (bcClientSecret && bcClientSecret.trim().length > 0) {
        updateData.bcClientSecret = bcClientSecret.trim();
      }

      const updated = await prisma.user.update({
        where: { id },
        data: updateData,
        select: { id: true, email: true, name: true, role: true, isActive: true },
      });

      return NextResponse.json({ ok: true, user: updated, message: 'Usuario actualizado correctamente.' });
    }

    // Crear nuevo usuario
    if (!password || password.trim().length < 6) {
      return NextResponse.json({ ok: false, error: 'La contraseña debe tener al menos 6 caracteres.' }, { status: 400 });
    }

    const duplicate = await prisma.user.findFirst({ where: { email: { equals: cleanEmail } } });
    if (duplicate) {
      return NextResponse.json({ ok: false, error: 'Ya existe un usuario con este correo electrónico.' }, { status: 400 });
    }

    const created = await prisma.user.create({
      data: {
        name: name.trim(),
        email: cleanEmail,
        passwordHash: hashPassword(password.trim()),
        role: role === 'ADMIN' ? 'ADMIN' : 'USER',
        isActive: Boolean(isActive),
        bcTenantId: bcTenantId?.trim() || null,
        bcClientId: bcClientId?.trim() || null,
        bcClientSecret: bcClientSecret?.trim() || null,
        bcEnvironment: bcEnvironment?.trim() || null,
        bcCompanyId: bcCompanyId?.trim() || null,
      },
      select: { id: true, email: true, name: true, role: true, isActive: true },
    });

    return NextResponse.json({ ok: true, user: created, message: 'Usuario creado con éxito.' });
  } catch (error: any) {
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const current = await getCurrentUser();
    if (!current || current.role !== 'ADMIN') {
      return NextResponse.json({ ok: false, error: 'Acceso no autorizado.' }, { status: 403 });
    }

    const url = new URL(req.url);
    const id = url.searchParams.get('id');

    if (!id) {
      return NextResponse.json({ ok: false, error: 'ID de usuario no proporcionado.' }, { status: 400 });
    }

    if (id === current.id) {
      return NextResponse.json({ ok: false, error: 'No puedes eliminar tu propia cuenta de administrador en uso.' }, { status: 400 });
    }

    await prisma.user.delete({ where: { id } });
    return NextResponse.json({ ok: true, message: 'Usuario eliminado correctamente.' });
  } catch (error: any) {
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }
}
