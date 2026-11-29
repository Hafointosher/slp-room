import { useState } from "react";
import { Text, View } from "react-native";
import {
  useRpc,
  useWorkspace,
  useWorkspaces,
  type PluginScreenProps,
  type WorkspaceRef,
} from "@getpaseo/plugin/client";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { describeRpcError, slpWorkspaceEnableRpc } from "./rpc.ts";
// @ts-ignore
import { useSlpGlobalStatus } from "./status-store.ts";
// @ts-ignore
import { buildLifecycleTruth, buildOverviewModel, countExistingRooms, roomPhaseTone, workspaceRoomTruth, type OverviewRowView } from "./view-model.ts";
// @ts-ignore
import {
  ActionButton,
  EmptyState,
  ErrorBox,
  Hero,
  LoadingState,
  ScreenScroll,
  Section,
  StatusPill,
  useUiStyles,
  type Theme,
  type UiStyles,
} from "./ui-primitives.tsx";

function formatLoadedAt(fetchedAt: number | null): string | null {
  if (fetchedAt === null) return null;
  const date = new Date(fetchedAt);
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

function OperationsTruthLine({
  operations,
  styles,
}: {
  operations: import("./view-model.js").OperationsTruth;
  styles: UiStyles;
}) {
  // SLP-UX-02: lifecycle truth as four separate concepts, never conflated.
  // Absent/unavailable desks surface their state honestly instead of pills.
  if (operations.status !== "ok") {
    return <Text style={styles.smallText}>{operations.status === "absent" ? "Desk chưa tồn tại" : "Desk không đọc được"}</Text>;
  }
  const truth = buildLifecycleTruth(operations);
  const parts = [
    truth.claimed === null ? "chưa claim" : `claim r${truth.claimed.revision}`,
    truth.verified === null ? "chưa verify" : "đã verify",
    truth.accepted ? "đã accept" : "chưa accept",
    truth.integrated ? "đã integrate" : "chưa integrate",
  ];
  const queue = operations.mergeQueue.depth > 0 ? ` · queue ${operations.mergeQueue.depth}` : "";
  return <Text style={styles.smallText}>{`${parts.join(" · ")}${queue}`}</Text>;
}

function WorkspaceRow({
  workspaceRef,
  row,
  busy,
  onEnable,
  onOpen,
  styles,
  theme,
}: {
  workspaceRef: WorkspaceRef;
  row: OverviewRowView;
  busy: boolean;
  onEnable(): void;
  onOpen(): void;
  styles: UiStyles;
  theme: Theme;
}) {
  const workspace = useWorkspace(workspaceRef, (current) => ({
    name: current.name,
    title: current.title,
    directory: current.directory,
  }));
  const deskError = row.summary?.desk.error ?? null;
  const counts = row.summary?.desk.counts ?? null;
  // UX-17 A2: the room pill must never light confident green on unvalidated
  // liveness — and never claim a room the evidence does not carry. Enablement
  // plus desk health is not room truth; the UX-10 wire summary is.
  const truth = workspaceRoomTruth(row.summary);
  const roomTone = truth.phase !== null ? roomPhaseTone(truth.phase) : "muted";
  return (
    <View style={styles.stackItem}>
      <View style={styles.rowBetween}>
        <Text style={styles.bodyText}>{workspace?.title ?? workspace?.name ?? "(workspace)"}</Text>
        {row.enabled ? (
          truth.roomExists === true ? (
            <StatusPill label="Phòng SLP" tone={deskError ? "danger" : roomTone} styles={styles} theme={theme} />
          ) : (
            <StatusPill label="Bàn SLP" tone={deskError ? "danger" : "muted"} styles={styles} theme={theme} />
          )
        ) : (
          <StatusPill label="Chưa bật" tone="muted" styles={styles} theme={theme} />
        )}
      </View>
      {row.enabled && counts ? (
        <Text style={styles.smallText}>
          {`Bàn: ${counts.assignments} assignment · ${counts.verdicts} verdict · seq ${row.summary?.desk.lastSequence ?? 0}`}
        </Text>
      ) : null}
      {row.enabled && row.summary?.operations ? <OperationsTruthLine operations={row.summary.operations} styles={styles} /> : null}
      {deskError ? <Text style={styles.smallText}>{deskError.message}</Text> : null}
      <View style={styles.row}>
        <ActionButton label="Mở workspace" kind="secondary" onPress={onOpen} styles={styles} theme={theme} />
        {!row.enabled ? (
          <ActionButton label="Bật SLP" onPress={onEnable} pending={busy} styles={styles} theme={theme} />
        ) : null}
      </View>
    </View>
  );
}

export function OverviewScreen({ theme, layout, navigation }: PluginScreenProps) {
  const styles = useUiStyles(theme, layout.compact);
  const { state, invalidate } = useSlpGlobalStatus();
  const workspaceRefs = useWorkspaces();
  const callEnable = useRpc(slpWorkspaceEnableRpc);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const activation = state.data?.activation ?? null;
  const overview = buildOverviewModel(workspaceRefs.map((ref) => ref.id), state.data);
  const rowsById = new Map(overview.rows.map((row) => [row.workspaceId, row]));
  const loadedAt = formatLoadedAt(state.fetchedAt);

  const enableWorkspace = async (workspaceId: string) => {
    setPendingId(workspaceId);
    setActionError(null);
    try {
      const result = await callEnable({ workspaceId });
      if (result.status === "error") {
        setActionError(result.warnings[0] ?? "Bật SLP thất bại");
      }
      invalidate();
    } catch (error) {
      setActionError(describeRpcError(error, "slp_workspace_enable").message);
    } finally {
      setPendingId(null);
    }
  };

  return (
    <ScreenScroll styles={styles}>
      <Hero title="SLP" styles={styles}>
        Giám sát và điều phối các phòng SLP trên host này.
      </Hero>

      {state.status === "error" ? (
        <ErrorBox
          title="Không tải được trạng thái SLP"
          message={describeRpcError(state.error, "slp_status").message}
          styles={styles}
        />
      ) : null}
      {actionError ? <ErrorBox title="Thao tác thất bại" message={actionError} styles={styles} /> : null}

      <Section
        title="Kích hoạt"
        description="Thiết lập provider một lần cho plugin (homes, quyền, môi trường vai trò)."
        styles={styles}
      >
        <View style={styles.row}>
          <StatusPill
            label={overview.activationEnabled ? "Đang bật" : "Chưa kích hoạt"}
            tone={overview.activationEnabled ? "success" : "warning"}
            styles={styles}
            theme={theme}
          />
          <Text style={styles.smallText}>
            {`${countExistingRooms((state.data?.workspaces ?? []).filter((entry) => entry.enabled))} workspace có phòng · ${overview.enabledCount} có bàn`}
            {loadedAt ? ` · tải lúc ${loadedAt}` : ""}
          </Text>
        </View>
        {activation?.reason ? <Text style={styles.mutedText}>{activation.reason}</Text> : null}
        <Text style={styles.mutedText}>
          Chưa kích hoạt? Chạy “Kích hoạt SLP cho workspace” trong Command Center (Ctrl+K).
        </Text>
      </Section>

      <Section
        title="Workspaces"
        description="Bật SLP để tạo bàn làm việc (desk) cho một workspace."
        trailing={
          <ActionButton
            label="Làm mới"
            kind="secondary"
            onPress={invalidate}
            styles={styles}
            theme={theme}
          />
        }
        styles={styles}
      >
        {state.status === "loading" && workspaceRefs.length === 0 ? (
          <LoadingState label="Đang tải trạng thái…" styles={styles} />
        ) : workspaceRefs.length === 0 ? (
          <EmptyState
            title="Chưa có workspace nào"
            detail="Tạo workspace trong Paseo rồi quay lại đây để bật SLP."
            styles={styles}
          />
        ) : (
          workspaceRefs.map((ref) => (
            <WorkspaceRow
              key={ref.id}
              workspaceRef={ref}
              row={rowsById.get(ref.id) ?? { workspaceId: ref.id, inRegistry: false, enabled: false, summary: null }}
              busy={pendingId === ref.id}
              onEnable={() => void enableWorkspace(ref.id)}
              onOpen={() => navigation?.openWorkspace({ workspaceId: ref.id })}
              styles={styles}
              theme={theme}
            />
          ))
        )}
      </Section>
    </ScreenScroll>
  );
}
