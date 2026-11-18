import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { getBcContext } from '@/lib/bcClient';
import { processPdf, splitMultiDocumentPdf } from '@/lib/ocr';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function POST(req: Request) {
  try {
    const form = await req.formData();
    const { searchParams } = new URL(req.url);
    const cookieStore = await cookies();
    const company =
      String(form.get('company') || '') ||
      searchParams.get('company') ||
      req.headers.get('x-bc-company') ||
      cookieStore.get('empresa_activa')?.value ||
      cookieStore.get('craze_selected_company')?.value ||
      '';
    const file = form.get('file');
    if (!(file instanceof File)) {
      return NextResponse.json({ error: 'Debes subir un archivo PDF válido.' }, { status: 400 });
    }
    
    const ctx = await getBcContext(company);
    const data = new Uint8Array(await file.arrayBuffer());
    const explicitVendor = String(form.get('vendor') || '') || undefined;
    const explicitGeminiKey = String(form.get('geminiApiKey') || req.headers.get('x-gemini-key') || '').trim() || undefined;

    // 1. Detectar si es un PDF unificado que contiene más de una factura o abono
    if (!explicitVendor) {
      try {
        const splitDocs = await splitMultiDocumentPdf(file.name, data.slice(), explicitGeminiKey);
        if (splitDocs.length > 1) {
          const documents = (
            await Promise.all(
              splitDocs.map(async (doc) => {
                try {
                  const ocrRes = await processPdf(
                    ctx,
                    doc.fileName,
                    doc.pdfBytes.slice(),
                    undefined,
                    explicitGeminiKey,
                    doc.extractedText
                  );
                  return {
                    ...ocrRes,
                    file: doc.fileName,
                    originalFile: file.name,
                    pages: doc.pageNumbers,
                    pdfBase64: doc.pdfBase64,
                    isSplitDoc: true,
                  };
                } catch (docErr: any) {
                  console.warn(`Aviso procesando subdocumento ${doc.fileName}:`, docErr?.message);
                  return null;
                }
              })
            )
          ).filter(Boolean);

          if (documents.length > 0) {
            return NextResponse.json({
              company: ctx.companyName,
              multiDoc: true,
              totalDocuments: documents.length,
              originalFile: file.name,
              documents,
            });
          }
        }
      } catch (splitErr: any) {
        console.warn('Aviso en división de PDF multi-documento:', splitErr?.message);
      }
    }

    // 2. Documento único estándar
    const result = await processPdf(ctx, file.name, data.slice(), explicitVendor, explicitGeminiKey);
    return NextResponse.json({
      company: ctx.companyName,
      companyId: ctx.companyId,
      tenantId: ctx.tenantId,
      environment: ctx.environment,
      multiDoc: false,
      ...result,
    });
  } catch (error: any) {
    console.error('OCR parse error:', error);
    return NextResponse.json({ error: error?.message || 'Error al procesar el archivo PDF' }, { status: 500 });
  }
}