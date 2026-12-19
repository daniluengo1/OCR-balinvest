import { BarChart3 } from 'lucide-react';

export default function InformesMensualesPage() {
  return (
    <div className="p-8 max-w-5xl mx-auto space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-gray-900">Informes mensuales</h1>
        <p className="text-sm text-gray-500 mt-1">Informe financiero de cierre de mes a partir de los datos de Business Central</p>
      </div>

      <div className="bg-white border border-gray-200 rounded-xl p-12 text-center shadow-sm">
        <BarChart3 size={32} className="mx-auto text-gray-300 mb-2" />
        <p className="text-sm text-gray-500">Este módulo está en preparación.</p>
        <p className="text-xs text-gray-400 mt-1">Puedes ocultarlo del menú en Setup, en «Módulos y Funcionalidades Adicionales».</p>
      </div>
    </div>
  );
}
