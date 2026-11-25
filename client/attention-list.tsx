import { Text, View } from "react-native";
import {
  attentionSeverityLabel,
  attentionValidationLabel,
  formatDateTime,
  truncateLines,
  type AttentionItemView,
} from "./view-model.ts";
import { EmptyState, EvidenceList, Section, StatusPill, type Theme, type Tone, type UiStyles } from "./ui-primitives.tsx";

function severityTone(severity: AttentionItemView["severity"]): Tone {
  if (severity === "urgent") return "danger";
  if (severity === "warning") return "warning";
  if (severity === "info") return "info";
  return "muted";
}

function validationTone(validation: AttentionItemView["validation"]): Tone {
  if (validation === "validated") return "success";
  if (validation === "unverified") return "warning";
  return "muted";
}

export function AttentionList({
  items,
  styles,
  theme,
  title = "Attention inbox",
  description = "Attention là tín hiệu để điều tra, không phải verdict. Quote/source refs là evidence tối thiểu.",
}: {
  items: readonly AttentionItemView[];
  styles: UiStyles;
  theme: Theme;
  title?: string;
  description?: string;
}) {
  const urgentCount = items.filter((item) => item.severity === "urgent").length;
  return (
    <Section
      title={title}
      description={description}
      styles={styles}
      trailing={
        urgentCount > 0 ? <StatusPill label={`${urgentCount} khẩn`} tone="danger" styles={styles} theme={theme} /> : null
      }
    >
      {items.length === 0 ? (
        <EmptyState
          title="Không có attention item nào trong dữ liệu hiện tại."
          detail="Nếu RPC attention chưa tồn tại hoặc lỗi, lỗi đó được hiển thị riêng và không bị trạng thái trống này che đi."
          styles={styles}
        />
      ) : (
        items.map((item, index) => (
          <View key={item.id} style={index === 0 ? { gap: 7 } : styles.stackItem}>
            <View style={styles.rowBetween}>
              <Text style={[styles.bodyText, { flex: 1 }]} numberOfLines={2}>
                {item.title}
              </Text>
              <StatusPill label={attentionSeverityLabel(item.severity)} tone={severityTone(item.severity)} styles={styles} theme={theme} />
            </View>
            <View style={styles.row}>
              <StatusPill
                label={attentionValidationLabel(item.validation)}
                tone={validationTone(item.validation)}
                styles={styles}
                theme={theme}
              />
              <Text style={styles.smallText}>state: {item.state}</Text>
              {item.trigger ? <Text style={styles.smallText}>trigger: {item.trigger}</Text> : null}
              {item.actor ? <Text style={styles.smallText}>actor: {item.actor}</Text> : null}
            </View>
            <Text style={styles.mutedText}>{item.summary}</Text>
            {item.quote ? <Text style={styles.quote}>{truncateLines(item.quote, 10)}</Text> : null}
            <View style={{ gap: 4 }}>
              <Text style={styles.smallText}>Source refs</Text>
              <EvidenceList refs={item.sourceRefs} styles={styles} emptyLabel="Không có source ref; coverage chưa đầy đủ." />
            </View>
            <Text style={styles.smallText}>
              Tạo: {formatDateTime(item.createdAt)}
              {item.updatedAt ? ` · cập nhật: ${formatDateTime(item.updatedAt)}` : ""}
            </Text>
          </View>
        ))
      )}
    </Section>
  );
}
