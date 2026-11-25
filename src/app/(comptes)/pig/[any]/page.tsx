import { ReportPage } from "@/app/_informe/report-page";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export default function Page({
  params,
}: {
  params: Promise<{ any: string }>;
}) {
  return <ReportPage params={params} view="b1" />;
}
