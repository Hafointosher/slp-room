import type { PluginClientContext } from "@getpaseo/plugin/client";
import { ActivationScreen } from "./client/activation-screen.tsx";
import { createRoomPanel } from "./client/room-panel.tsx";
import { requestSlpRefresh } from "./client/refresh-bus.ts";
import { SlpSettingsScreen } from "./client/settings-screen.tsx";

export default function contribute(client: PluginClientContext) {
  const openActivation = (workspaceId: string) => {
    client.openScreen({ screenId: "slp-activation", params: { workspaceId } });
  };

  const cleanups = [
    client.addWorkspacePanel({
      id: "slp-room",
      title: "Phòng SLP",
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
