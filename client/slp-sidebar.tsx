import { Pressable, Text, View } from "react-native";
import type { PluginPopoverProps, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { Icon, SidebarRow } from "@getpaseo/plugin/client/ui";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { useSlpGlobalStatus } from "./status-store.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { countExistingRooms, workspaceRoomTruth } from "./view-model.ts";
// @ts-ignore
import { useUiStyles } from "./ui-primitives.tsx";

export const SLP_OVERVIEW_SCREEN_ID = "slp-overview";

export function SlpStatusPopover({ theme, layout, openScreen, close }: PluginPopoverProps) {
  const styles = useUiStyles(theme, layout.compact);
  const { state } = useSlpGlobalStatus();
  const workspaces = state.data?.workspaces ?? [];
  const enabled = workspaces.filter((entry) => entry.enabled);
  const broken = enabled.filter((entry) => entry.desk.error !== null);
  // UX-10 count truth: rooms are counted by evidenced existence, never by raw
  // enablement — a desk-only workspace is not a room. Unknown room state is
  // surfaced honestly rather than silently miscounted either way.
  const roomCount = countExistingRooms(enabled);
  const deskOnlyCount = enabled.filter((entry) => workspaceRoomTruth(entry).roomExists === false).length;
  const unknownCount = enabled.length - roomCount - deskOnlyCount;
  const countsText = `${roomCount} phòng · ${deskOnlyCount} bàn${unknownCount > 0 ? ` · ${unknownCount} chưa rõ` : ""}${broken.length > 0 ? ` · ${broken.length} lỗi desk` : ""}`;
  return (
    <View style={[styles.section, { margin: 12, gap: 8 }]}>
      <Text style={styles.sectionTitle}>SLP</Text>
      <Text style={styles.mutedText}>
        {state.status === "error"
          ? "Không tải được trạng thái"
          : countsText}
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Mở tổng quan SLP"
        onPress={() => {
          close();
          openScreen({ screenId: SLP_OVERVIEW_SCREEN_ID });
        }}
        style={[styles.button, { borderColor: theme.colors.accent }]}
      >
        <Text style={[styles.buttonText, { color: theme.colors.foreground }]}>Mở tổng quan</Text>
      </Pressable>
    </View>
  );
}

export function SlpSidebarItem({ currentScreen, openScreen, openPopover, theme }: PluginSidebarItemProps) {
  return (
    <SidebarRow
      icon="Network"
      label="SLP"
      active={currentScreen?.screenId === SLP_OVERVIEW_SCREEN_ID}
      onPress={() => openScreen({ screenId: SLP_OVERVIEW_SCREEN_ID })}
      trailing={
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Trạng thái SLP"
          onPress={() => openPopover(SlpStatusPopover)}
          hitSlop={8}
          style={{ padding: 4 }}
        >
          <Icon name="Info" size={14} color={theme.colors.foregroundMuted} />
        </Pressable>
      }
    />
  );
}
