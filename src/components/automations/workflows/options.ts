import type { workflowOptions } from "@/server/workflow-actions";

export type Options = Extract<Awaited<ReturnType<typeof workflowOptions>>, { ok: true }>["data"];
export type TableOption = Options["tables"][number];
