import type { PluginWorkspaceRowBadgeItemProps } from "@getpaseo/plugin/client";
import { WorkspaceRowBadge } from "@getpaseo/plugin/client/ui";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { useWorkspaceSlpSummary } from "./status-store.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { workspaceRoomTruth } from "./view-model.ts";

export function SlpWorkspaceBadge({ workspaceId }: PluginWorkspaceRowBadgeItemProps) {
  const { summary } = useWorkspaceSlpSummary(workspaceId);
  if (!summary?.enabled) return null;
  if (summary.desk.error) {
    return <WorkspaceRowBadge icon="CircleAlert" label="SLP lỗi" tone="danger" />;
  }
  // UX-10 badge truth: a desk-only workspace is never presented as a room, and
  // unknown room state falls back to the desk truth we do know — never a false
  // room claim. Room tone carries health: degraded phases are visible.
  const truth = workspaceRoomTruth(summary);
  if (truth.roomExists === true) {
    // UX-17 A2: running is last-known-write, never validated — confident
    // green was the lie. Only failure evidence earns a non-muted tone.
    const tone =
      truth.phase === "partial-failed" || truth.phase === "failed" ? "warning" : "muted";
    return <WorkspaceRowBadge icon="Network" label="Phòng SLP" tone={tone} />;
  }
  return <WorkspaceRowBadge icon="Network" label="Bàn SLP" tone="muted" />;
}
