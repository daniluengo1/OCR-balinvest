import type { Metadata } from 'next';
import './globals.css';
import Sidebar from '@/components/Sidebar';
import { CompanyProvider } from '@/contexts/CompanyContext';

export const metadata: Metadata = {
  title: 'BeCentis OCR | Microsoft Business Central',
  description: 'Plataforma Inteligente de Reconocimiento y Registro de Facturas y Albaranes con Microsoft Dynamics 365 Business Central',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="es">
      <body className="flex h-screen bg-slate-50 text-slate-900 overflow-hidden font-sans antialiased">
        <CompanyProvider>
          <Sidebar />
          <main className="flex-1 overflow-auto bg-slate-50">
            {children}
          </main>
        </CompanyProvider>
      </body>
    </html>
  );
}