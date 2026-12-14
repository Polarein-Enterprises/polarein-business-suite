import { TemplatesView } from "@/components/templates/TemplatesView";
import { listAllTemplates } from "@/server/templates";

export const metadata = { title: "Templates" };

export default async function TemplatesPage() {
  const rows = await listAllTemplates();
  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <div className="flex items-baseline gap-3">
        <h1 className="text-title font-semibold">Templates</h1>
        <span className="num text-sm text-ink-3">{rows.filter((r) => !r.builtin).length} saved</span>
      </div>
      <TemplatesView rows={rows} />
    </div>
  );
}
