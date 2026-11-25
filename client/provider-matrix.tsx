import { Text, View } from "react-native";
import {
  PROVIDER_CAPABILITY_KEYS,
  formatDateTime,
  providerCapabilityLabel,
  supportStatusLabel,
  type ProviderCapabilityRow,
  type SupportStatus,
} from "./view-model.ts";
import { EmptyState, EvidenceList, Section, StatusPill, type Theme, type Tone, type UiStyles } from "./ui-primitives.tsx";

function supportTone(status: SupportStatus): Tone {
  if (status === "supported") return "success";
  if (status === "unsupported" || status === "capability_gap") return "danger";
  return "muted";
}

export function ProviderMatrix({
  rows,
  styles,
  theme,
  title = "Provider matrix",
  description = "Codex/Claude/Devin/Grok chỉ được coi là hỗ trợ khi có probe evidence. Không suy diễn capability từ tài liệu.",
}: {
  rows: readonly ProviderCapabilityRow[];
  styles: UiStyles;
  theme: Theme;
  title?: string;
  description?: string;
}) {
  return (
    <Section title={title} description={description} styles={styles}>
      {rows.length === 0 ? (
        <EmptyState
          title="Chưa có provider matrix."
          detail="RPC chưa trả dữ liệu capability; trạng thái này phải được xem là chưa probe."
          styles={styles}
        />
      ) : (
        rows.map((row, index) => (
          <View key={row.family} style={index === 0 ? { gap: 8 } : styles.stackItem}>
            <View style={styles.rowBetween}>
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={styles.bodyText}>{row.displayName}</Text>
                <Text style={styles.smallText} numberOfLines={2}>
                  {[
                    row.binaryVersion ? `CLI ${row.binaryVersion}` : null,
                    row.providerType ? `type ${row.providerType}` : null,
                    row.providerId ? `provider ${row.providerId}` : null,
                  ]
                    .filter(Boolean)
                    .join(" · ") || "Chưa có version/provider id"}
                </Text>
              </View>
              {row.missingProbe ? <StatusPill label="Chưa probe" tone="muted" styles={styles} theme={theme} /> : null}
            </View>
            <View style={{ gap: 6 }}>
              {PROVIDER_CAPABILITY_KEYS.map((key) => (
                <View key={key} style={styles.rowBetween}>
                  <Text style={styles.mutedText}>{providerCapabilityLabel(key)}</Text>
                  <StatusPill
                    label={supportStatusLabel(row.capabilities[key])}
                    tone={supportTone(row.capabilities[key])}
                    styles={styles}
                    theme={theme}
                  />
                </View>
              ))}
            </View>
            {row.notes.length > 0 ? (
              <View style={{ gap: 3 }}>
                {row.notes.map((note) => (
                  <Text key={note} style={styles.mutedText}>
                    • {note}
                  </Text>
                ))}
              </View>
            ) : null}
            {row.gaps.length > 0 ? (
              <View style={{ gap: 5 }}>
                <Text style={styles.bodyText}>Capability gaps</Text>
                {row.gaps.map((gap) => (
                  <View key={gap.id} style={styles.rawBox}>
                    <Text style={styles.bodyText}>{gap.capability}</Text>
                    <Text style={styles.mutedText}>Thiếu primitive: {gap.missingPrimitive}</Text>
                    <Text style={styles.mutedText}>Cần cho: {gap.neededBy}</Text>
                    <Text style={styles.mutedText}>Hành động: {gap.ownerAction}</Text>
                    <Text style={styles.smallText}>Cập nhật: {formatDateTime(gap.lastSeenAt)}</Text>
                  </View>
                ))}
              </View>
            ) : null}
            <View style={{ gap: 4 }}>
              <Text style={styles.smallText}>Probe evidence</Text>
              <EvidenceList refs={row.evidenceRefs} styles={styles} emptyLabel="Chưa có probe evidence cho provider này." />
            </View>
          </View>
        ))
      )}
    </Section>
  );
}
