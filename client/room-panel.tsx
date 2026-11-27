import { useCallback, useEffect, useMemo, type ComponentType } from "react";
import { Text, View } from "react-native";
import { useRpc, useWorkspace, type PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { describeRpcError, slpAttentionListRpc, slpMergeQueueStatusRpc, slpRoomStatusRpc, slpStatusRpc } from "./rpc.ts";
import { requestSlpRefresh, subscribeSlpRefresh } from "./refresh-bus.ts";
import { useResource, type Resource } from "./use-resource.ts";
import {
  createEmptySlpStatus,
  formatDateTime,
  mergeRoomData,
  normalizeAttentionList,
  normalizeMergeQueueStatus,
  normalizeRoomStatusSeats,
  normalizeSlpStatus,
  type AttentionItemView,
  type MergeQueueItemView,
  type Normalized,
  type RoomStatusSeats,
  type SlpStatusView,
} from "./view-model.ts";
import {
  ActionButton,
  CollapsibleRawData,
  DataQualityNotes,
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
import { ProviderMatrix } from "./provider-matrix.tsx";
import { AttentionList } from "./attention-list.tsx";
import { MergeQueueView } from "./merge-queue-view.tsx";
import { AcceptanceSection, ActivationSummary, CapabilityGapsSection, DeskHealthSection, EvidenceSection } from "./room-sections.tsx";

interface Loaded<T> {
  raw: unknown;
  normalized: Normalized<T>;
}

const EMPTY_STATUS: Normalized<SlpStatusView> = {
  value: createEmptySlpStatus(),
  issues: [],
  recognized: false,
};

const EMPTY_ATTENTION: Normalized<AttentionItemView[]> = {
  value: [],
  issues: [],
  recognized: false,
};

const EMPTY_MERGE_QUEUE: Normalized<MergeQueueItemView[]> = {
  value: [],
  issues: [],
  recognized: false,
};

function RpcFailure<T>({
  resource,
  method,
  styles,
}: {
  resource: Resource<Loaded<T>>;
  method: string;
  styles: UiStyles;
}) {
  if (!resource.error) return null;
  const description = describeRpcError(resource.error, method);
  return (
    <ErrorBox
      title={resource.data ? `${method} refresh thất bại; đang hiển thị dữ liệu tải trước` : `${method} thất bại`}
      message={description.message}
      hint={description.hint}
      styles={styles}
    />
  );
}

function latestLoadedAt(resources: readonly { lastLoadedAt: number | null }[]): string | null {
  const values = resources.map((resource) => resource.lastLoadedAt).filter((value): value is number => value !== null);
  if (values.length === 0) return null;
  return new Date(Math.max(...values)).toISOString();
}

export function RoomPanel({
  workspaceId,
  theme,
  layout,
  openActivation,
}: PluginWorkspacePanelProps & { openActivation(): void }) {
  const styles = useUiStyles(theme, layout.compact);
  const workspace = useWorkspace(workspaceId, (current) => ({ name: current.name, directory: current.directory }));
  const callStatus = useRpc(slpStatusRpc);
  const callAttention = useRpc(slpAttentionListRpc);
  const callMergeQueue = useRpc(slpMergeQueueStatusRpc);

  const loadStatus = useCallback(async (): Promise<Loaded<SlpStatusView>> => {
    const raw = await callStatus({ workspaceId });
    return { raw, normalized: normalizeSlpStatus(raw) };
  }, [callStatus, workspaceId]);
  const loadAttention = useCallback(async (): Promise<Loaded<AttentionItemView[]>> => {
    const raw = await callAttention({ workspaceId, limit: 100 });
    return { raw, normalized: normalizeAttentionList(raw) };
  }, [callAttention, workspaceId]);
  const loadMergeQueue = useCallback(async (): Promise<Loaded<MergeQueueItemView[]>> => {
    const raw = await callMergeQueue({ workspaceId });
    return { raw, normalized: normalizeMergeQueueStatus(raw) };
  }, [callMergeQueue, workspaceId]);
  const callRoomStatus = useRpc(slpRoomStatusRpc);
  const loadRoomStatus = useCallback(async (): Promise<Loaded<RoomStatusSeats>> => {
    const raw = await callRoomStatus({ workspaceId });
    return { raw, normalized: normalizeRoomStatusSeats(raw) };
  }, [callRoomStatus, workspaceId]);

  // KI-04 freshness: panel resources self-revalidate on an interval while
  // mounted; manual refresh-bus invalidation stays intact alongside.
  const [status, reloadStatus] = useResource(loadStatus, { refreshIntervalMs: 15_000 });
  const [attention, reloadAttention] = useResource(loadAttention, { refreshIntervalMs: 15_000 });
  const [mergeQueue, reloadMergeQueue] = useResource(loadMergeQueue, { refreshIntervalMs: 15_000 });
  const [roomStatus, reloadRoomStatus] = useResource(loadRoomStatus, { refreshIntervalMs: 15_000 });

  const refreshAll = useCallback(() => {
    reloadStatus();
    reloadAttention();
    reloadMergeQueue();
    reloadRoomStatus();
  }, [reloadStatus, reloadAttention, reloadMergeQueue, reloadRoomStatus]);

  useEffect(
    () =>
      subscribeSlpRefresh((targetWorkspaceId) => {
        if (targetWorkspaceId === workspaceId) refreshAll();
      }),
    [workspaceId, refreshAll],
  );

  const roomResult = useMemo(
    () =>
      mergeRoomData(
        status.data?.normalized ?? EMPTY_STATUS,
        attention.data?.normalized ?? EMPTY_ATTENTION,
        mergeQueue.data?.normalized ?? EMPTY_MERGE_QUEUE,
      ),
    [status.data, attention.data, mergeQueue.data],
  );
  const room = roomResult.value;
  const loading =
    (status.status === "loading" && status.data === null) ||
    (attention.status === "loading" && attention.data === null) ||
    (mergeQueue.status === "loading" && mergeQueue.data === null);
  const lastLoaded = latestLoadedAt([status, attention, mergeQueue]);
  const rawDiagnostics = useMemo(
    () => ({
      slp_status: status.data?.raw ?? null,
      slp_attention_list: attention.data?.raw ?? null,
      slp_merge_queue_status: mergeQueue.data?.raw ?? null,
    }),
    [status.data, attention.data, mergeQueue.data],
  );

  return (
    <ScreenScroll styles={styles}>
      <Hero title="Phòng SLP" styles={styles}>
        Workspace: {workspace?.name ?? room.workspaceId ?? workspaceId}
        {workspace?.directory || room.workspacePath ? `\n${workspace?.directory ?? room.workspacePath}` : ""}
      </Hero>
      <View style={styles.row}>
        <ActionButton
          label="Làm mới trạng thái"
          onPress={() => requestSlpRefresh(workspaceId)}
          pending={status.reloading || attention.reloading || mergeQueue.reloading}
          styles={styles}
          theme={theme}
        />
        <ActionButton label="Kích hoạt SLP" kind="secondary" onPress={openActivation} styles={styles} theme={theme} />
      </View>
      <Text style={styles.smallText}>Lần tải gần nhất: {formatDateTime(lastLoaded)}</Text>
      {loading ? <LoadingState label="Đang tải trạng thái SLP từ plugin server…" styles={styles} /> : null}
      <RpcFailure resource={status} method="slp_status" styles={styles} />
      <RpcFailure resource={attention} method="slp_attention_list" styles={styles} />
      <RpcFailure resource={mergeQueue} method="slp_merge_queue_status" styles={styles} />
      <DataQualityNotes issues={roomResult.issues} styles={styles} theme={theme} />
      <ActivationSummary activation={room.activation} onOpenActivation={openActivation} styles={styles} theme={theme} />
      <ProviderMatrix rows={room.providers} styles={styles} theme={theme} />
      <DeskHealthSection desk={room.desk} styles={styles} theme={theme} />
      <AttentionList items={room.attention} styles={styles} theme={theme} />
      <Section
        title="Permissions đang chờ"
        description="Trạng thái permission từng seat qua host agent path; lỗi đọc hiển thị riêng, không bao giờ giả làm trống."
        styles={styles}
      >
        {(roomStatus.data?.normalized.value ?? []).length === 0 ? (
          <EmptyState title="Không có seat nào hoặc chưa có room cho workspace này." styles={styles} />
        ) : (
          (roomStatus.data?.normalized.value ?? []).map((seat) => (
            <View key={seat.role} style={styles.stackItem}>
              <View style={styles.rowBetween}>
                <Text style={styles.bodyText}>{seat.role}</Text>
                <StatusPill
                  label={seat.state === "ok" ? `${seat.pending.length} chờ` : "không đọc được"}
                  tone={seat.state === "ok" ? (seat.pending.length > 0 ? "warning" : "success") : "danger"}
                  styles={styles}
                  theme={theme}
                />
              </View>
              {seat.state === "unavailable" && seat.error !== null ? (
                <Text style={styles.smallText}>{seat.error}</Text>
              ) : null}
              {seat.pending.map((permission) => (
                <Text key={permission.id} style={styles.smallText}>
                  {`· ${permission.name} (${permission.kind})${permission.title !== null ? ` — ${permission.title}` : ""}`}
                </Text>
              ))}
            </View>
          ))
        )}
      </Section>
      <MergeQueueView items={room.mergeQueue} styles={styles} theme={theme} />
      <AcceptanceSection items={room.acceptance} styles={styles} theme={theme} />
      <CapabilityGapsSection gaps={room.capabilityGaps} styles={styles} theme={theme} />
      <EvidenceSection refs={room.evidenceRefs} styles={styles} />
      <Section
        title="Diagnostics contract"
        description="Client dùng shared RPC contracts của plugin. Payload thô chỉ mở khi cần và đã che secret."
        styles={styles}
      >
        <Text style={styles.mutedText}>
          RPC kỳ vọng: slp_status, slp_workspace_enable, slp_activation_plan, slp_activation_apply, slp_attention_list,
          slp_merge_queue_status.
        </Text>
        <CollapsibleRawData value={rawDiagnostics} styles={styles} />
      </Section>
    </ScreenScroll>
  );
}

export function createRoomPanel(openActivation: (workspaceId: string) => void): ComponentType<PluginWorkspacePanelProps> {
  return function SlpRoomPanel(props: PluginWorkspacePanelProps) {
    return <RoomPanel {...props} openActivation={() => openActivation(props.workspaceId)} />;
  };
}
