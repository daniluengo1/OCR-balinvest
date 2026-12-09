import { NextRequest, NextResponse } from 'next/server';
import { readSetting, writeSetting } from '@/lib/cache';
import { getEffectiveBcConfig, getPortalScopeId, resolveActiveScope } from '@/lib/bcClient';

export const dynamic = 'force-dynamic';

interface OutlookMailStoredConfig {
  defaultMailbox: string;
  mailboxes: string[];
  customTenantId?: string;
  customClientId?: string;
  customClientSecret?: string;
  updatedAt?: string;
}

const graphTokenCache = new Map<string, { token: string; expiresAt: number }>();

async function getGraphToken(tenantId: string, clientId: string, clientSecret: string): Promise<string> {
  const key = `${tenantId.trim()}|${clientId.trim()}|${clientSecret.trim().slice(0, 8)}`;
  const hit = graphTokenCache.get(key);
  if (hit && Date.now() < hit.expiresAt) return hit.token;

  const params = new URLSearchParams();
  params.append('client_id', clientId.trim());
  params.append('client_secret', clientSecret.trim());
  params.append('grant_type', 'client_credentials');
  params.append('scope', 'https://graph.microsoft.com/.default');

  const res = await fetch(`https://login.microsoftonline.com/${tenantId.trim()}/oauth2/v2.0/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params,
    cache: 'no-store',
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    throw new Error(data.error_description || data.error || `Error obteniendo token de Microsoft Graph (${res.status})`);
  }

  const expiresIn = typeof data.expires_in === 'number' ? data.expires_in : 3600;
  graphTokenCache.set(key, {
    token: data.access_token,
    expiresAt: Date.now() + Math.max(60, expiresIn - 300) * 1000,
  });
  return data.access_token;
}

async function getOutlookConfigKey(): Promise<{ primaryKey: string; tenantKey?: string }> {
  const scope = await resolveActiveScope();
  if (scope.activeClientId) {
    return {
      primaryKey: `outlook_mail:client:${scope.activeClientId}`,
      tenantKey: scope.tenantId ? `outlook_mail:tenant:${scope.tenantId}` : undefined,
    };
  }
  const portalId = await getPortalScopeId();
  return {
    primaryKey: `outlook_mail:portal:${portalId}`,
    tenantKey: scope.tenantId ? `outlook_mail:tenant:${scope.tenantId}` : undefined,
  };
}

async function loadOutlookConfig(): Promise<OutlookMailStoredConfig> {
  const { primaryKey, tenantKey } = await getOutlookConfigKey();
  const stored =
    (await readSetting<OutlookMailStoredConfig | null>(primaryKey, null)) ||
    (tenantKey ? await readSetting<OutlookMailStoredConfig | null>(tenantKey, null) : null);

  return {
    defaultMailbox: stored?.defaultMailbox?.trim() || '',
    mailboxes: Array.isArray(stored?.mailboxes) ? stored!.mailboxes.filter((m) => typeof m === 'string' && m.includes('@')) : [],
    customTenantId: stored?.customTenantId?.trim() || undefined,
    customClientId: stored?.customClientId?.trim() || undefined,
    customClientSecret: stored?.customClientSecret?.trim() || undefined,
    updatedAt: stored?.updatedAt,
  };
}

async function saveOutlookConfig(cfg: OutlookMailStoredConfig): Promise<void> {
  const { primaryKey, tenantKey } = await getOutlookConfigKey();
  await writeSetting(primaryKey, cfg);
  if (tenantKey) {
    await writeSetting(tenantKey, cfg);
  }
}

async function resolveGraphCreds(stored: OutlookMailStoredConfig) {
  if (stored.customTenantId && stored.customClientId && stored.customClientSecret) {
    return {
      tenantId: stored.customTenantId,
      clientId: stored.customClientId,
      clientSecret: stored.customClientSecret,
      source: 'custom' as const,
    };
  }
  const bc = await getEffectiveBcConfig();
  return {
    tenantId: (stored.customTenantId || bc.tenantId || '').trim(),
    clientId: (stored.customClientId || bc.clientId || '').trim(),
    clientSecret: (stored.customClientSecret || bc.clientSecret || '').trim(),
    source: 'bc' as const,
  };
}

function isPdfAttachment(att: any): boolean {
  if (!att || att.isInline) return false;
  const name = String(att.name || '');
  const ct = String(att.contentType || '').toLowerCase();
  return /\.pdf$/i.test(name) || ct === 'application/pdf';
}

export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const action = searchParams.get('action') || 'list';
    const stored = await loadOutlookConfig();
    const creds = await resolveGraphCreds(stored);

    if (action === 'config') {
      return NextResponse.json(
        {
          ok: true,
          defaultMailbox: stored.defaultMailbox,
          mailboxes: stored.mailboxes,
          hasCustomGraphCreds: Boolean(stored.customTenantId && stored.customClientId && stored.customClientSecret),
          customTenantId: stored.customTenantId || '',
          customClientId: stored.customClientId || '',
          effectiveTenantId: creds.tenantId,
          effectiveClientId: creds.clientId,
          hasCredentials: Boolean(creds.tenantId && creds.clientId && creds.clientSecret),
        },
        { headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const mailbox = (searchParams.get('mailbox') || stored.defaultMailbox || '').trim();
    if (!mailbox || !mailbox.includes('@')) {
      return NextResponse.json({
        ok: false,
        needsMailbox: true,
        error: 'Indica el correo del buzón de Outlook que quieres leer (ej. facturas@tuempresa.com).',
        defaultMailbox: stored.defaultMailbox,
        mailboxes: stored.mailboxes,
        effectiveClientId: creds.clientId,
        effectiveTenantId: creds.tenantId,
      });
    }

    if (!creds.tenantId || !creds.clientId || !creds.clientSecret) {
      return NextResponse.json(
        {
          ok: false,
          error: 'No hay credenciales de Microsoft Entra configuradas. Configura primero Business Central en Setup o indica unas credenciales de Microsoft Graph.',
        },
        { status: 400 }
      );
    }

    const folder = searchParams.get('folder') === 'all' ? 'all' : 'inbox';
    const q = (searchParams.get('q') || '').trim();
    const top = Math.min(40, Math.max(5, Number(searchParams.get('top')) || 25));

    const token = await getGraphToken(creds.tenantId, creds.clientId, creds.clientSecret);
    const encodedMailbox = encodeURIComponent(mailbox);
    const basePath =
      folder === 'inbox'
        ? `https://graph.microsoft.com/v1.0/users/${encodedMailbox}/mailFolders/Inbox/messages`
        : `https://graph.microsoft.com/v1.0/users/${encodedMailbox}/messages`;

    const params = new URLSearchParams();
    params.set('$top', String(top));
    params.set('$select', 'id,subject,from,receivedDateTime,hasAttachments,isRead,bodyPreview');
    params.set('$expand', 'attachments($select=id,name,contentType,size,isInline)');

    if (q) {
      // Con $search en Graph no se puede combinar $orderby ni $filter complejos
      const safeQ = q.replace(/"/g, '');
      params.set('$search', `"${safeQ} hasAttachments:true"`);
    } else {
      params.set('$filter', 'hasAttachments eq true');
      params.set('$orderby', 'receivedDateTime desc');
    }

    const graphRes = await fetch(`${basePath}?${params.toString()}`, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        ...(q ? { ConsistencyLevel: 'eventual' } : {}),
      },
      cache: 'no-store',
    });

    const graphJson = await graphRes.json().catch(() => ({}));
    if (!graphRes.ok) {
      const code = String(graphJson?.error?.code || '');
      const msg = String(graphJson?.error?.message || `Error Microsoft Graph (${graphRes.status})`);
      const isPermError =
        graphRes.status === 401 ||
        graphRes.status === 403 ||
        /AccessDenied|Authorization_RequestDenied|Insufficient|Forbidden/i.test(code + ' ' + msg);
      const isNotFound = graphRes.status === 404 || /ResourceNotFound|ErrorItemNotFound|MailboxNotEnabled/i.test(code + ' ' + msg);

      return NextResponse.json(
        {
          ok: false,
          needsPermission: isPermError,
          effectiveClientId: creds.clientId,
          effectiveTenantId: creds.tenantId,
          error: isPermError
            ? `Falta el permiso de aplicación Mail.Read en Microsoft Graph para esta app (${creds.clientId}).`
            : isNotFound
              ? `No se encontró el buzón "${mailbox}" en Microsoft 365. Revisa que el correo exista y tenga buzón de Exchange Online.`
              : `Error leyendo Microsoft Graph (${graphRes.status}): ${msg}`,
          rawError: msg,
        },
        { status: graphRes.status === 404 ? 404 : 400 }
      );
    }

    const rawMessages: any[] = Array.isArray(graphJson.value) ? graphJson.value : [];
    const messages = rawMessages
      .map((m) => {
        const pdfs = (Array.isArray(m.attachments) ? m.attachments : [])
          .filter(isPdfAttachment)
          .map((a: any) => ({
            id: String(a.id),
            name: String(a.name || 'documento.pdf'),
            size: typeof a.size === 'number' ? a.size : 0,
            contentType: String(a.contentType || 'application/pdf'),
          }));
        return {
          id: String(m.id),
          subject: String(m.subject || '(Sin asunto)'),
          fromName: String(m.from?.emailAddress?.name || ''),
          fromEmail: String(m.from?.emailAddress?.address || ''),
          receivedDateTime: String(m.receivedDateTime || ''),
          isRead: Boolean(m.isRead),
          preview: String(m.bodyPreview || '').slice(0, 140),
          attachments: pdfs,
        };
      })
      .filter((m) => m.attachments.length > 0);

    // Recordar automáticamente el buzón si funcionó bien
    if (mailbox && (!stored.defaultMailbox || !stored.mailboxes.includes(mailbox))) {
      const nextList = Array.from(new Set([mailbox, ...stored.mailboxes])).slice(0, 10);
      void saveOutlookConfig({
        ...stored,
        defaultMailbox: stored.defaultMailbox || mailbox,
        mailboxes: nextList,
        updatedAt: new Date().toISOString(),
      }).catch(() => {});
    }

    return NextResponse.json(
      {
        ok: true,
        mailbox,
        totalChecked: rawMessages.length,
        messages,
        mailboxes: Array.from(new Set([mailbox, ...stored.mailboxes])).slice(0, 10),
        defaultMailbox: stored.defaultMailbox || mailbox,
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err: any) {
    return NextResponse.json({ ok: false, error: err?.message || 'Error leyendo correos de Outlook' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const action = String(body?.action || 'download');
    const stored = await loadOutlookConfig();

    if (action === 'saveConfig') {
      const defaultMailbox = String(body.defaultMailbox || '').trim();
      const extraList = Array.isArray(body.mailboxes) ? body.mailboxes.map((x: unknown) => String(x || '').trim()).filter((x: string) => x.includes('@')) : [];
      const mergedMailboxes = Array.from(
        new Set([
          ...(defaultMailbox && defaultMailbox.includes('@') ? [defaultMailbox] : []),
          ...extraList,
          ...stored.mailboxes,
        ])
      ).slice(0, 10);

      const next: OutlookMailStoredConfig = {
        defaultMailbox: defaultMailbox || stored.defaultMailbox,
        mailboxes: mergedMailboxes,
        customTenantId: typeof body.customTenantId === 'string' ? body.customTenantId.trim() || undefined : stored.customTenantId,
        customClientId: typeof body.customClientId === 'string' ? body.customClientId.trim() || undefined : stored.customClientId,
        customClientSecret:
          typeof body.customClientSecret === 'string'
            ? body.customClientSecret.trim() || stored.customClientSecret
            : stored.customClientSecret,
        updatedAt: new Date().toISOString(),
      };
      if (body.clearCustomGraphCreds) {
        next.customTenantId = undefined;
        next.customClientId = undefined;
        next.customClientSecret = undefined;
      }

      await saveOutlookConfig(next);
      return NextResponse.json({
        ok: true,
        defaultMailbox: next.defaultMailbox,
        mailboxes: next.mailboxes,
        hasCustomGraphCreds: Boolean(next.customTenantId && next.customClientId && next.customClientSecret),
      });
    }

    if (action === 'download') {
      const mailbox = String(body.mailbox || stored.defaultMailbox || '').trim();
      const items: Array<{ messageId: string; attachmentId: string; name?: string; subject?: string }> = Array.isArray(body.items) ? body.items : [];
      if (!mailbox || !mailbox.includes('@')) {
        return NextResponse.json({ ok: false, error: 'Falta el buzón de Outlook.' }, { status: 400 });
      }
      if (!items.length) {
        return NextResponse.json({ ok: false, error: 'No has seleccionado ningún adjunto PDF.' }, { status: 400 });
      }
      if (items.length > 25) {
        return NextResponse.json({ ok: false, error: 'Máximo 25 PDFs por descarga.' }, { status: 400 });
      }

      const creds = await resolveGraphCreds(stored);
      if (!creds.tenantId || !creds.clientId || !creds.clientSecret) {
        return NextResponse.json({ ok: false, error: 'Faltan credenciales de Microsoft Entra.' }, { status: 400 });
      }

      const token = await getGraphToken(creds.tenantId, creds.clientId, creds.clientSecret);
      const encodedMailbox = encodeURIComponent(mailbox);

      const files: Array<{ name: string; contentType: string; base64: string; messageId: string; subject: string }> = [];
      const errors: string[] = [];

      for (const item of items) {
        try {
          const url = `https://graph.microsoft.com/v1.0/users/${encodedMailbox}/messages/${encodeURIComponent(item.messageId)}/attachments/${encodeURIComponent(item.attachmentId)}`;
          const res = await fetch(url, {
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            cache: 'no-store',
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok || !data.contentBytes) {
            errors.push(`${item.name || item.attachmentId}: ${data?.error?.message || `HTTP ${res.status}`}`);
            continue;
          }
          const rawName = String(data.name || item.name || 'factura.pdf');
          const safeName = /\.pdf$/i.test(rawName) ? rawName : `${rawName}.pdf`;
          files.push({
            name: safeName,
            contentType: String(data.contentType || 'application/pdf'),
            base64: String(data.contentBytes),
            messageId: item.messageId,
            subject: String(item.subject || ''),
          });
        } catch (e: any) {
          errors.push(`${item.name || item.attachmentId}: ${e?.message || 'Error descargando'}`);
        }
      }

      if (!files.length) {
        return NextResponse.json(
          { ok: false, error: errors.join(' · ') || 'No se pudo descargar ningún adjunto PDF.' },
          { status: 400 }
        );
      }

      return NextResponse.json({ ok: true, files, errors });
    }

    return NextResponse.json({ ok: false, error: 'Acción no reconocida.' }, { status: 400 });
  } catch (err: any) {
    return NextResponse.json({ ok: false, error: err?.message || 'Error procesando solicitud de Outlook' }, { status: 500 });
  }
}
