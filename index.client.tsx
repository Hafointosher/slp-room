import type { PluginClientContext } from "@getpaseo/plugin/client";
import { ActivationScreen } from "./client/activation-screen.tsx";
import { OverviewScreen } from "./client/overview-screen.tsx";
import { createRoomPanel } from "./client/room-panel.tsx";
import { requestSlpRefresh } from "./client/refresh-bus.ts";
import { slpRoomStartRpc } from "./client/rpc.ts";
import { SlpSettingsScreen } from "./client/settings-screen.tsx";
import { SlpSidebarItem, SLP_OVERVIEW_SCREEN_ID } from "./client/slp-sidebar.tsx";
import { SlpWorkspaceBadge } from "./client/workspace-badge.tsx";
import { SlpNewWorkspaceItem } from "./client/new-workspace-item.tsx";
import { parseSlpSlashArgs } from "./client/slash.ts";

export default function contribute(client: PluginClientContext) {
  const openActivation = (workspaceId: string) => {
    client.openScreen({ screenId: "slp-activation", params: { workspaceId } });
  };

  const cleanups = [
    client.addSidebarHeaderItem({
      id: "slp",
      title: "SLP",
      Component: SlpSidebarItem,
    }),
    client.addWorkspaceRowBadgeItem({
      id: "slp-room",
      title: "Phòng SLP",
      icon: "Network",
      Component: SlpWorkspaceBadge,
    }),
    client.addScreen({
      id: SLP_OVERVIEW_SCREEN_ID,
      title: "SLP",
      Component: OverviewScreen,
    }),
    client.addNewWorkspaceItem({
      id: "slp-room",
      Component: SlpNewWorkspaceItem,
    }),
    client.addSlashCommand({
      name: "slp",
      description: "Mở phòng SLP cho workspace",
      argumentHint: "[activate]",
      context: "workspace",
      onSubmit({ args, openPanel, openScreen, workspace }) {
        if (parseSlpSlashArgs(args).kind === "activate") {
          openScreen({ screenId: "slp-activation", params: { workspaceId: workspace.id } });
          return;
        }
        openPanel("slp-room");
      },
    }),
    client.addWorkspacePanel({
      id: "slp-room",
      // WS6-04: the room mode is marked experimental where it is human-visible.
      // This panel title is the surface the operator opens to run the room — the
      // marking belongs here, not buried in settings. Vietnamese consistent with
      // the surrounding UI: "thử nghiệm" = experimental.
      title: "Phòng SLP (thử nghiệm)",
      icon: "Network",
      locations: ["workspace", "explorer"],
      Component: createRoomPanel(openActivation),
    }),
    client.addScreen({
      id: "slp-activation",
      title: "Kích hoạt SLP",
      Component: ActivationScreen,
    }),
    client.addSettingsScreen({
      id: "slp-room",
      title: "SLP Room",
      icon: "Settings",
      Component: SlpSettingsScreen,
    }),
    client.addCommandCenterItem({
      id: "slp-overview-open",
      title: "Mở tổng quan SLP",
      icon: "Network",
      keywords: ["slp", "overview", "tổng quan", "supervisor", "lead", "peer"],
      context: "global",
      onSelect({ openScreen }) {
        openScreen({ screenId: SLP_OVERVIEW_SCREEN_ID });
      },
    }),
    client.addCommandCenterItem({
      id: "slp-room-open",
      title: "Mở phòng SLP",
      icon: "Network",
      keywords: ["slp", "supervisor", "lead", "peer", "phòng"],
      context: "workspace",
      onSelect({ openPanel }) {
        openPanel("slp-room");
      },
    }),
    client.addCommandCenterItem({
      id: "slp-room-activate",
      title: "Kích hoạt SLP cho workspace",
      icon: "Rocket",
      keywords: ["slp", "activation", "kích hoạt", "provider"],
      context: "workspace",
      onSelect(context) {
        context.openScreen({ screenId: "slp-activation", params: { workspaceId: context.workspace.id } });
      },
    }),
    client.addCommandCenterItem({
      id: "slp-room-refresh",
      title: "Làm mới trạng thái SLP",
      icon: "RefreshCw",
      keywords: ["slp", "refresh", "làm mới", "trạng thái"],
      context: "workspace",
      onSelect(context) {
        requestSlpRefresh(context.workspace.id);
        context.openPanel("slp-room");
      },
    }),
    // UX-11: genuine room-start invocation — covers the desk-to-room upgrade
    // and retry-after-failure. Not decorative: the real mutation is invoked
    // here, and its outcome surfaces through the UX-10 projection substrate
    // in the panel (phase transitions, launch-failure incidents). RPC-level
    // errors never white-swallow — console.error is the floor, and the panel
    // opens regardless so the operator sees the true resulting state.
    client.addCommandCenterItem({
      id: "slp-room-start",
      title: "Khởi động phòng SLP",
      icon: "Play",
      keywords: ["slp", "start", "khởi động", "phòng", "room"],
      context: "workspace",
      async onSelect(context) {
        try {
          const result = (await context.rpc(slpRoomStartRpc, { workspaceId: context.workspace.id })) as {
            status?: string;
            error?: { code?: string; message?: string };
          };
          if (result !== null && typeof result === "object" && result.status === "error") {
            console.error(
              `[slp-room] khởi động phòng thất bại cho workspace ${context.workspace.id}: ${result.error?.code ?? "UNKNOWN"} — ${result.error?.message ?? "không rõ"}`,
            );
          }
        } catch (error) {
          console.error(
            `[slp-room] slp_room_start invocation failed for workspace ${context.workspace.id}: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
        requestSlpRefresh(context.workspace.id);
        context.openPanel("slp-room");
      },
    }),
    client.addCommandCenterItem({
      id: "slp-room-settings",
      title: "Mở thiết lập SLP Room",
      icon: "Settings",
      keywords: ["slp", "settings", "thiết lập"],
      context: "global",
      onSelect({ openSettings }) {
        openSettings("slp-room");
      },
    }),
  ];

  return () => {
    for (const cleanup of [...cleanups].reverse()) void cleanup();
  };
}
