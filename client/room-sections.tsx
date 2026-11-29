import { Text, View } from "react-native";
import {
  activationStateLabel,
  assignmentStatusLabel,
  capabilityGapStatusLabel,
  deskHealthLabel,
  formatDateTime,
  shortHash,
  verdictLabel,
  type AcceptanceItemView,
  type ActivationView,
  type CapabilityGapView,
  type DeskHealthView,
  type EvidenceRefView,
} from "./view-model.ts";
import {
  ActionButton,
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

function activationTone(state: ActivationView["state"]): Tone {
  if (state === "enabled") return "success";
  if (state === "partial") return "warning";
  if (state === "disabled") return "muted";
  return "muted";
}

export function ActivationSummary({
  activation,
  onOpenActivation,
  styles,
  theme,
}: {
  activation: ActivationView;
  onOpenActivation(): void;
  styles: UiStyles;
  theme: Theme;
}) {
  return (
    <Section
      title="Trạng thái kích hoạt"
      description="Activation ghi cấu hình/home chỉ sau consent explicit; copy-auth không được bật mặc định."
      styles={styles}
      trailing={<StatusPill label={activationStateLabel(activation.state)} tone={activationTone(activation.state)} styles={styles} theme={theme} />}
    >
      {activation.summary ? <Text style={styles.bodyText}>{activation.summary}</Text> : null}
      {activation.detail ? <Text style={styles.mutedText}>{activation.detail}</Text> : null}
      <KeyValue label="Cập nhật" value={formatDateTime(activation.updatedAt)} styles={styles} />
      <View style={styles.row}>
        <ActionButton label="Mở màn kích hoạt" kind="secondary" onPress={onOpenActivation} styles={styles} theme={theme} />
      </View>
    </Section>
  );
}

function deskTone(state: DeskHealthView["state"]): Tone {
  if (state === "healthy") return "success";
  if (state === "degraded") return "warning";
  if (state === "corrupt" || state === "unavailable") return "danger";
  return "muted";
}

function countLabel(key: string): string {
  if (key === "assignments") return "Assignments";
  if (key === "candidates") return "Candidates";
  if (key === "reviews") return "Reviews";
  if (key === "verdicts") return "Verdicts";
  if (key === "handoffs") return "Handoffs";
  if (key === "incidents") return "Incidents";
  if (key === "integrationAttempts") return "Integration attempts";
  if (key === "mergeQueue") return "Merge queue";
  if (key === "capabilityGaps") return "Capability gaps";
  return key;
}

export function DeskHealthSection({
  desk,
  styles,
  theme,
}: {
  desk: DeskHealthView;
  styles: UiStyles;
  theme: Theme;
}) {
  return (
    <Section
      title="Sức khỏe desk"
      description=".paseo-slp/desk/events.jsonl là source of truth; corrupt state phải fail closed, không silently reset."
      styles={styles}
      trailing={<StatusPill label={deskHealthLabel(desk.state)} tone={deskTone(desk.state)} styles={styles} theme={theme} />}
    >
      {desk.message ? <Text style={styles.bodyText}>{desk.message}</Text> : null}
      <KeyValue label="Schema" value={desk.schemaVersion === null ? "Chưa rõ" : String(desk.schemaVersion)} styles={styles} />
      <KeyValue label="Sequence" value={desk.lastSequence === null ? "Chưa rõ" : String(desk.lastSequence)} styles={styles} />
      <KeyValue label="Log head" value={shortHash(desk.eventLogHeadHash)} styles={styles} />
      {desk.counts.length > 0 ? (
        <View style={styles.row}>
          {desk.counts.map((count) => (
            <View key={count.key} style={styles.pill}>
              <Text style={styles.smallText}>
                {countLabel(count.key)}: {count.count}
              </Text>
            </View>
          ))}
        </View>
      ) : (
        <EmptyState title="Chưa có count nào từ desk snapshot." styles={styles} />
      )}
      {desk.issues.length > 0 ? (
        <WarningBox title="Desk issues" message={desk.issues.join("\n")} styles={styles} theme={theme} />
      ) : null}
    </Section>
  );
}

function verdictTone(decision: AcceptanceItemView["verdictDecision"]): Tone {
  if (decision === "accept") return "success";
  if (decision === "reject") return "danger";
  return "warning";
}

function assignmentTone(status: string): Tone {
  const normalized = status.toLowerCase();
  if (normalized === "accepted" || normalized === "integrated") return "success";
  if (normalized === "blocked" || normalized === "cancelled") return "danger";
  if (normalized === "in_review" || normalized === "handoff_ready") return "warning";
  return "info";
}

export function AcceptanceSection({
  items,
  styles,
  theme,
}: {
  items: readonly AcceptanceItemView[];
  styles: UiStyles;
  theme: Theme;
}) {
  return (
    <Section
      title="Acceptance và candidate"
      description="Acceptance được tách khỏi gate/test status. Chỉ Lead verdict trên stable candidate với evidence inspect được mới là acceptance."
      styles={styles}
    >
      {items.length === 0 ? (
        <EmptyState
          title="Chưa có assignment/acceptance data."
          detail="RPC status chưa trả assignments hoặc desk hiện chưa có assignment nào."
          styles={styles}
        />
      ) : (
        items.map((item, index) => (
          <View key={item.id} style={index === 0 ? { gap: 7 } : styles.stackItem}>
            <View style={styles.rowBetween}>
              <Text style={[styles.bodyText, { flex: 1 }]} numberOfLines={2}>
                {item.title}
              </Text>
              <StatusPill
                label={assignmentStatusLabel(item.assignmentStatus)}
                tone={assignmentTone(item.assignmentStatus)}
                styles={styles}
                theme={theme}
              />
            </View>
            <View style={styles.row}>
              <StatusPill label={verdictLabel(item.verdictDecision)} tone={verdictTone(item.verdictDecision)} styles={styles} theme={theme} />
              {item.reviewVerdict ? <Text style={styles.smallText}>review: {item.reviewVerdict}</Text> : null}
              {item.candidateStatus ? <Text style={styles.smallText}>candidate: {item.candidateStatus}</Text> : null}
            </View>
            {item.verdictDecision === null ? (
              <WarningBox
                title="Chưa có acceptance"
                message="Chưa có Lead verdict. Không được suy ra acceptance từ gate xanh, test pass, idle state hoặc claim của Peer."
                styles={styles}
                theme={theme}
              />
            ) : null}
            <KeyValue label="Owner" value={item.owner ?? "Chưa rõ"} styles={styles} />
            <KeyValue label="Scope" value={item.scopeSummary ?? "Chưa rõ"} styles={styles} />
            <KeyValue
              label="Candidate"
              value={`rev ${item.candidateRevision ?? "chưa có"} · ref ${shortHash(item.candidateRef)}`}
              styles={styles}
            />
            {item.blockers.length > 0 ? (
              <View style={{ gap: 4 }}>
                <Text style={styles.bodyText}>Blockers/reopen/dependency</Text>
                {item.blockers.map((blocker) => (
                  <Text key={blocker} style={styles.mutedText}>
                    • {blocker}
                  </Text>
                ))}
              </View>
            ) : null}
            <View style={{ gap: 4 }}>
              <Text style={styles.smallText}>Evidence acceptance</Text>
              <EvidenceList refs={item.evidenceRefs} styles={styles} emptyLabel="Chưa có candidate/review/verdict evidence refs." />
            </View>
            <Text style={styles.smallText}>Cập nhật: {formatDateTime(item.updatedAt)}</Text>
          </View>
        ))
      )}
    </Section>
  );
}

export function CapabilityGapsSection({
  gaps,
  unavailable = false,
  styles,
  theme,
}: {
  gaps: readonly CapabilityGapView[];
  /** UX-17 A4: true when the gap transport is unavailable — the empty state is then unknowable, never a genuine zero-recorded, and the copy must say so. */
  unavailable?: boolean;
  styles: UiStyles;
  theme: Theme;
}) {
  return (
    <Section
      title="Capability gaps"
      description="Gap là typed contract: thiếu primitive/provider feature thì hiển thị rõ, không fallback mờ và không fake support."
      styles={styles}
    >
      {gaps.length === 0 ? (
        unavailable ? (
          <EmptyState
            title="Không đọc được capability gaps."
            detail="Desk operations unavailable — trạng thái trống không phải bằng chứng zero-recorded; desk có thể đang ghi nhận gaps mà client không đọc được."
            styles={styles}
          />
        ) : (
          <EmptyState
            title="Chưa có capability gap nào được ghi nhận."
            detail="Điều này chỉ đúng trong phạm vi probe hiện tại; capability chưa probe vẫn là unknown."
            styles={styles}
          />
        )
      ) : (
        gaps.map((gap, index) => (
          <View key={gap.id} style={index === 0 ? { gap: 6 } : styles.stackItem}>
            <View style={styles.rowBetween}>
              <Text style={[styles.bodyText, { flex: 1 }]}>{gap.capability}</Text>
              <StatusPill
                label={capabilityGapStatusLabel(gap.status)}
                tone={gap.status === "resolved" ? "success" : gap.status === "acknowledged" ? "warning" : "danger"}
                styles={styles}
                theme={theme}
              />
            </View>
            <KeyValue label="Family" value={gap.family} styles={styles} />
            <KeyValue label="Thiếu primitive" value={gap.missingPrimitive} styles={styles} />
            <KeyValue label="Cần cho" value={gap.neededBy} styles={styles} />
            <KeyValue label="Hành động" value={gap.ownerAction} styles={styles} />
            <EvidenceList refs={gap.evidenceRefs} styles={styles} emptyLabel="Gap chưa có evidence ref." />
            <Text style={styles.smallText}>
              First seen: {formatDateTime(gap.firstSeenAt)} · last seen: {formatDateTime(gap.lastSeenAt)}
            </Text>
          </View>
        ))
      )}
    </Section>
  );
}

export function EvidenceSection({
  refs,
  styles,
}: {
  refs: readonly EvidenceRefView[];
  styles: UiStyles;
}) {
  return (
    <Section
      title="Evidence tổng hợp"
      description="Evidence là artifact/ref kiểm tra được. UI không hiển thị secret; raw payload chỉ mở sau khi người điều hành chủ động chọn."
      styles={styles}
    >
      <EvidenceList refs={refs} styles={styles} emptyLabel="Chưa có evidence nào được RPC cung cấp." />
    </Section>
  );
}
