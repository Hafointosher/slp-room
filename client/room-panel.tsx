import { useCallback, useEffect, useMemo, useState, type ComponentType } from "react";
import { Text, View } from "react-native";
import { useRpc, useWorkspace, type PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { describeRpcError, slpAttentionListRpc, slpMergeQueueStatusRpc, slpRoomStartRpc, slpRoomStatusRpc, slpSeatReplaceRpc, slpStatusRpc } from "./rpc.ts";
import { requestSlpRefresh, subscribeSlpRefresh } from "./refresh-bus.ts";
import { useResource, type Resource } from "./use-resource.ts";
import {
  createEmptySlpStatus,
  formatDateTime,
  mergeRoomData,
  normalizeAttentionList,
  normalizeMergeQueueStatus,
  normalizeRoomProjection,
  normalizeRoomStatusSeats,
  normalizeSlpStatus,
  roomLivenessTruthNote,
  roomPhaseLabel,
  roomPhaseTone,
  roomStartAffordanceUseful,
  seatReplaceUseful,
  type AttentionItemView,
  type MergeQueueItemView,
  type Normalized,
  type RoomProjectionView,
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
  const callRoomStart = useRpc(slpRoomStartRpc);
  const loadRoomStatus = useCallback(async (): Promise<Loaded<RoomStatusSeats> & { projection: Normalized<RoomProjectionView> }> => {
    const raw = await callRoomStatus({ workspaceId });
    // UX-10: projection normalization rides the same load — incidents and
    // lifecycle phase reach the view model in one pass, never reconstructed.
    return { raw, normalized: normalizeRoomStatusSeats(raw), projection: normalizeRoomProjection(raw) };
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

  // UX-10 retry: wired to the real slp_room_start mutation. Success and
  // failure both surface honestly — a failed retry is truth, not silence.
  const [retryState, setRetryState] = useState<{ pending: boolean; error: string | null; note: string | null }>({
    pending: false,
    error: null,
    note: null,
  });
  const onRetryRoomStart = useCallback(async () => {
    setRetryState({ pending: true, error: null, note: null });
    try {
      const result = await callRoomStart({ workspaceId });
      const outcome = result as { status?: string; error?: string } | null;
      if (outcome && typeof outcome === "object" && outcome.status === "error") {
        setRetryState({ pending: false, error: outcome.error ?? "slp_room_start trả về lỗi không rõ", note: null });
      } else {
        setRetryState({ pending: false, error: null, note: "Đã gửi lệnh khởi động phòng — trạng thái đang làm mới." });
      }
    } catch (error) {
      setRetryState({ pending: false, error: error instanceof Error ? error.message : String(error), note: null });
    }
    reloadRoomStatus();
  }, [callRoomStart, workspaceId, reloadRoomStatus]);

  // UX-11 seat replacement: wired to the real slp_seat_replace mutation.
  // One replacement at a time honestly; refusal codes (SEAT_STILL_LIVE and
  // kin) surface verbatim — a refused replacement is truth, never silence.
  const callSeatReplace = useRpc(slpSeatReplaceRpc);
  const [replaceState, setReplaceState] = useState<{ seatId: string | null; error: string | null; note: string | null }>({
    seatId: null,
    error: null,
    note: null,
  });
  const onReplaceSeat = useCallback(
    async (seatId: string) => {
      setReplaceState({ seatId, error: null, note: null });
      try {
        const result = await callSeatReplace({ workspaceId, seatId });
        const outcome = result as { status?: string; error?: { code?: string; message?: string } } | null;
        if (outcome && typeof outcome === "object" && outcome.status === "error") {
          const code = outcome.error?.code;
          const message = outcome.error?.message ?? "slp_seat_replace trả về lỗi không rõ";
          setReplaceState({ seatId: null, error: code !== undefined ? `[${code}] ${message}` : message, note: null });
        } else {
          setReplaceState({ seatId: null, error: null, note: `Seat ${seatId} đã được thay — trạng thái đang làm mới.` });
        }
      } catch (error) {
        setReplaceState({ seatId: null, error: error instanceof Error ? error.message : String(error), note: null });
      }
      reloadRoomStatus();
    },
    [callSeatReplace, workspaceId, reloadRoomStatus],
  );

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

  // UX-10 banner truth: render only a recognized projection — an
  // unrecognized wire shape degrades to data-quality notes, never to an
  // invented phase. Retry renders only where genuinely reachable.
  const projection =
    roomStatus.data !== null && roomStatus.data !== undefined && roomStatus.data.projection.recognized
      ? roomStatus.data.projection.value
      : null;
  // requested truth rides the slp_status wire (selectedWorkspace.room) —
  // the workspace snapshot carries no metadata, and inventing absence is forbidden.
  const roomRequested = status.data?.normalized.value.roomRequested === true;
  // UX-11: the start affordance renders only when restart genuinely recovers
  // something — dead-only degraded rooms are served by per-seat replacement.
  const retryVisible = projection !== null && roomStartAffordanceUseful(projection, roomRequested);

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
      <RpcFailure resource={roomStatus} method="slp_room_status" styles={styles} />
      {projection !== null ? (
        <Section
          title="Vòng đời phòng"
          description="Trạng thái suy ra từ room state thật — seat sống/chết và incident, không bao giờ từ metadata bật/tắt."
          styles={styles}
        >
          <View style={styles.row}>
            <StatusPill label={roomPhaseLabel(projection.phase)} tone={roomPhaseTone(projection.phase)} styles={styles} theme={theme} />
            <Text style={styles.smallText}>
              {`${projection.seats.filter((seat) => seat.status === "live").length}/${projection.seats.length} seat live`}
              {projection.incidents.length > 0 ? ` · ${projection.incidents.length} incident` : ""}
            </Text>
            {retryVisible ? (
              <ActionButton
                label="Khởi động lại phòng"
                kind="secondary"
                onPress={() => void onRetryRoomStart()}
                pending={retryState.pending}
                styles={styles}
                theme={theme}
              />
            ) : null}
          </View>
          {projection.lastError !== null ? (
            <Text style={styles.mutedText}>{`Lỗi gần nhất: ${projection.lastError}`}</Text>
          ) : null}
          {roomLivenessTruthNote(projection) !== null ? (
            <Text style={styles.mutedText}>{roomLivenessTruthNote(projection)}</Text>
          ) : null}
          {projection.seats.length > 0 ? (
            <View style={styles.stackItem}>
              {projection.seats.map((seat) => (
                <View key={seat.seatId} style={styles.rowBetween}>
                  <Text style={styles.smallText}>{`${seat.role} (${seat.seatId})`}</Text>
                  <View style={styles.row}>
                    <StatusPill
                      label={seat.status}
                      tone={seat.status === "live" ? "success" : seat.status === "dead" ? "danger" : "muted"}
                      styles={styles}
                      theme={theme}
                    />
                    {seatReplaceUseful(seat) ? (
                      <ActionButton
                        label="Thay seat"
                        kind="secondary"
                        onPress={() => void onReplaceSeat(seat.seatId)}
                        pending={replaceState.seatId === seat.seatId}
                        styles={styles}
                        theme={theme}
                      />
                    ) : null}
                  </View>
                </View>
              ))}
            </View>
          ) : null}
          {projection.incidents.slice(-3).reverse().map((incident, index) => (
            <Text key={`${incident.kind}-${index}`} style={styles.smallText}>
              {`· [${incident.kind}] ${incident.detail}`}
            </Text>
          ))}
          {retryState.error !== null ? (
            <ErrorBox title="Khởi động lại phòng thất bại" message={retryState.error} styles={styles} />
          ) : null}
          {retryState.note !== null ? <Text style={styles.smallText}>{retryState.note}</Text> : null}
          {replaceState.error !== null ? (
            <ErrorBox title="Thay seat thất bại" message={replaceState.error} styles={styles} />
          ) : null}
          {replaceState.note !== null ? <Text style={styles.smallText}>{replaceState.note}</Text> : null}
        </Section>
      ) : null}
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
            <View key={seat.seatId} style={styles.stackItem}>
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
      <CapabilityGapsSection gaps={room.capabilityGaps} unavailable={room.capabilityGapsUnavailable} styles={styles} theme={theme} />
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
