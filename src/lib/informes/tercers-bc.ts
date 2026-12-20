import { bcFetchAll, odataUrl, type BcContext } from "@/lib/bcClient";
import { agrupa, type Costat, type Tercers } from "./tercers";

type Mov = { Customer_No?: string; Customer_Name?: string; Vendor_No?: string; Vendor_Name?: string; Posting_Date: string; Due_Date: string; Remaining_Amt_LCY: number };

/**
 * Pendiente de clientes y proveedores en una fecha (AAAA-MM-DD). Con `Date_Filter`, BC calcula el pendiente que había
 * ese día, aunque la factura se haya cobrado después. (agedAccountsReceivables no sirve: siempre da el saldo de hoy.)
 */
export async function tercersBc(ctx: BcContext, data: string): Promise<Tercers> {
  const costat = async (servei: string, qui: "Customer" | "Vendor", signe: 1 | -1): Promise<Costat | null> => {
    try {
      const movs = (await bcFetchAll(
        odataUrl(`${ctx.odataCompanyBase}/${servei}`, {
          $select: `${qui}_No,${qui}_Name,Posting_Date,Due_Date,Remaining_Amt_LCY`,
          $filter: `Posting_Date le ${data} and Date_Filter eq '..${data}' and Remaining_Amt_LCY ne 0`,
        }),
        ctx.token,
        25000,
      )) as Mov[];
      // Hay empresas que no guardan el nombre en los movimientos: se lee de las fichas
      const codi = (m: Mov) => (qui === "Customer" ? m.Customer_No : m.Vendor_No) ?? "";
      const nom = (m: Mov) => (qui === "Customer" ? m.Customer_Name : m.Vendor_Name) ?? "";
      const fitxes = new Map<string, string>();
      if (movs.some((m) => !nom(m))) {
        const recurs = qui === "Customer" ? "customers" : "vendors";
        const xs = (await bcFetchAll(odataUrl(`${ctx.apiBase}/${recurs}`, { $select: "number,displayName" }), ctx.token, 25000).catch(() => [])) as { number: string; displayName: string }[];
        for (const x of xs) fitxes.set(x.number, x.displayName);
      }
      return agrupa(
        movs.map((m) => ({
          nom: nom(m) || fitxes.get(codi(m)) || codi(m) || "—",
          // Sin vencimiento (0001-01-01), la fecha de registro
          venc: m.Due_Date > "1900" ? m.Due_Date : m.Posting_Date,
          imp: signe * m.Remaining_Amt_LCY,
        })),
        data,
      );
    } catch (e) {
      console.warn(`[informes-mensuales] ${servei}:`, e instanceof Error ? e.message.slice(0, 200) : e);
      return null;
    }
  };
  const [clients, proveidors] = await Promise.all([costat("Movs_clientes_Excel", "Customer", 1), costat("Movs_proveedores_Excel", "Vendor", -1)]);
  return { clients, proveidors };
}
