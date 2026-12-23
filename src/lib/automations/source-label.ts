/** How a change made by something other than a person is named: "Created by" and the row's history. The names are the organisation's own. */
export function sourceLabel(kind: "connector" | "webhook" | "workflow", label: string) {
  return kind === "workflow" ? `Workflow: ${label}` : kind === "webhook" ? `Webhook: ${label}` : label;
}
