import { NextRequest, NextResponse } from 'next/server';
import { getBcContext } from '@/lib/bcClient';
import { parseConfirmingPdf, matchWithBcCustomerLedgerEntries } from '@/lib/confirmingOrders';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  try {
    const formData = await req.formData();
    const file = formData.get('file') as File | null;
    const company = (formData.get('company') as string) || undefined;

    if (!file) {
      return NextResponse.json({ error: 'No se ha subido ningún archivo PDF' }, { status: 400 });
    }

    const arrayBuffer = await file.arrayBuffer();
    const data = new Uint8Array(arrayBuffer);

    // 1. Extraer datos y líneas del PDF de confirming
    const parsed = await parseConfirmingPdf(data);

    // 2. Conectar con Business Central para validar los movimientos
    let result;
    try {
      const ctx = await getBcContext(company);
      result = await matchWithBcCustomerLedgerEntries(ctx, parsed);
    } catch (bcErr: any) {
      // Si la conexión con BC falla (por ejemplo si aún no está configurado),
      // devolvemos las líneas parseadas para permitir previsualizar
      result = {
        customerCode: parsed.customerCode,
        customerName: parsed.customerName,
        customerVat: parsed.customerVat,
        bankAccount: parsed.bankAccount,
        reference: parsed.reference,
        lines: parsed.lines.map(l => ({
          ...l,
          found: false,
          amountMatches: false,
          amountDiff: l.amount,
        })),
        documentTotal: parsed.documentTotal,
        linesTotal: parsed.linesTotal,
        matchedTotal: 0,
        allFound: false,
        allAmountsMatch: false,
        totalsMatch: false,
        canApply: false,
        warnings: [`Aviso conectando con Business Central: ${bcErr.message}`],
      };
    }

    return NextResponse.json(result);
  } catch (err: any) {
    console.error('Error parseando orden de pago:', err);
    return NextResponse.json({ error: err.message || 'Error procesando el PDF' }, { status: 500 });
  }
}
