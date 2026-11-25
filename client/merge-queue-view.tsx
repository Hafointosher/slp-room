import { Text, View } from "react-native";
import {
  formatDateTime,
  groupMergeQueueByLane,
  mergeQueueStatusLabel,
  type MergeQueueItemView,
} from "./view-model.ts";
import {
  EmptyState,
  EvidenceList,
  KeyValue,
  Section,
  StatusPill,
  WarningBox,
  type Theme,
  type Tone,
  type UiStyles,
} from "./ui-primitives.tsx";

function queueTone(status: string): Tone {
  const normalized = status.toLowerCase();
  if (normalized === "completed" || normalized === "succeeded" || normalized === "merged") return "success";
  if (["failed", "interrupted", "gate_red", "gate_error", "gate_timeout", "merge_conflict", "merge_failed"].includes(normalized)) {
    return "danger";
  }
  if (normalized === "running" || normalized === "gate_running" || normalized === "merge_running") return "info";
  if (normalized === "cancelled") return "muted";
  return "warning";
}

function gateLabel(item: MergeQueueItemView): string {
  const value = item.gate.outcome ?? item.gate.status;
  if (!value) return "Chưa có gate evidence";
  return value;
}

function gateTone(item: MergeQueueItemView): Tone {
  const value = (item.gate.outcome ?? item.gate.status ?? "").toLowerCase();
  if (["passed", "success", "succeeded", "green", "ok"].includes(value)) return "success";
  if (["failed", "failure", "red", "error", "timeout"].includes(value)) return "danger";
  if (["running", "started"].includes(value)) return "info";
  return "muted";
}

export function MergeQueueView({
  items,
  styles,
  theme,
}: {
  items: readonly MergeQueueItemView[];
  styles: UiStyles;
  theme: Theme;
}) {
  const lanes = groupMergeQueueByLane(items);
  return (
    <Section
      title="Merge queue và gate"
      description="Gate result chỉ là evidence. Một gate xanh không thay thế inspect diff/evidence và Lead verdict."
      styles={styles}
    >
      {items.length === 0 ? (
        <EmptyState
          title="Merge queue đang trống hoặc RPC chưa trả item nào."
          detail="Nếu RPC merge queue lỗi/chưa tồn tại, lỗi đó được hiển thị riêng."
          styles={styles}
        />
      ) : (
        lanes.map((lane, laneIndex) => (
          <View key={lane.lane} style={laneIndex === 0 ? { gap: 8 } : styles.stackItem}>
            <View style={styles.rowBetween}>
              <Text style={styles.bodyText}>Lane {lane.lane}</Text>
              <Text style={styles.smallText}>{lane.items.length} item</Text>
            </View>
            {lane.items.map((item) => (
              <View key={item.id} style={styles.rawBox}>
                <View style={styles.rowBetween}>
                  <Text style={styles.bodyText} numberOfLines={1}>
                    {item.position ? `#${item.position}` : "Không rõ vị trí"} · {item.candidateId ?? item.id}
                  </Text>
                  <StatusPill label={mergeQueueStatusLabel(item.status)} tone={queueTone(item.status)} styles={styles} theme={theme} />
                </View>
                <KeyValue label="Candidate" value={item.candidateId ?? "Chưa có"} styles={styles} />
                <KeyValue
                  label="Revision"
                  value={item.candidateRevision === null ? "Chưa có" : String(item.candidateRevision)}
                  styles={styles}
                />
                <KeyValue label="Enqueued" value={`${item.enqueuedBy ?? "chưa rõ"} · ${formatDateTime(item.enqueuedAt)}`} styles={styles} />
                <View style={styles.rowBetween}>
                  <Text style={styles.mutedText}>Gate</Text>
                  <StatusPill label={gateLabel(item)} tone={gateTone(item)} styles={styles} theme={theme} />
                </View>
                {item.gate.exitCode !== null || item.gate.durationMs !== null ? (
                  <Text style={styles.smallText}>
                    {item.gate.exitCode !== null ? `exit ${item.gate.exitCode}` : ""}
                    {item.gate.exitCode !== null && item.gate.durationMs !== null ? " · " : ""}
                    {item.gate.durationMs !== null ? `${item.gate.durationMs}ms` : ""}
                  </Text>
                ) : null}
                {item.gate.error ? <WarningBox title="Gate error" message={item.gate.error} styles={styles} theme={theme} /> : null}
                {item.error ? <WarningBox title="Queue error" message={item.error} styles={styles} theme={theme} /> : null}
                <View style={{ gap: 4 }}>
                  <Text style={styles.smallText}>Gate evidence</Text>
                  <EvidenceList refs={item.gate.evidenceRefs} styles={styles} emptyLabel="Chưa có evidence ref cho gate." />
                </View>
                <Text style={styles.smallText}>Cập nhật: {formatDateTime(item.updatedAt)}</Text>
              </View>
            ))}
          </View>
        ))
      )}
      <Text style={styles.smallText}>
        Acceptance chỉ xuất hiện khi có stable candidate, evidence inspect được và verdict của Lead; queue/gate không tự quyết acceptance.
      </Text>
    </Section>
  );
}

