import type { PluginWorkspaceRowBadgeItemProps } from "@getpaseo/plugin/client";
import { WorkspaceRowBadge } from "@getpaseo/plugin/client/ui";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { useWorkspaceSlpSummary } from "./status-store.ts";

export function SlpWorkspaceBadge({ workspaceId }: PluginWorkspaceRowBadgeItemProps) {
  const { summary } = useWorkspaceSlpSummary(workspaceId);
  if (!summary?.enabled) return null;
  if (summary.desk.error) {
    return <WorkspaceRowBadge icon="CircleAlert" label="SLP lỗi" tone="danger" />;
  }
  return <WorkspaceRowBadge icon="Network" label="Phòng SLP" tone={summary.desk.open ? "success" : "muted"} />;
}
