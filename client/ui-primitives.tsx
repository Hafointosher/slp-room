import { useMemo, useState, type ReactNode } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import type { PluginHostProps } from "@getpaseo/plugin/client";
import { redactedJson, shortHash, type EvidenceRefView } from "./view-model.ts";

export type Theme = PluginHostProps["theme"];
export type Tone = "muted" | "info" | "success" | "warning" | "danger";

export function toneColor(theme: Theme, tone: Tone): string {
  if (tone === "success") return theme.colors.statusSuccess;
  if (tone === "warning") return theme.colors.statusWarning;
  if (tone === "danger") return theme.colors.statusDanger;
  if (tone === "info") return theme.colors.accent;
  return theme.colors.foregroundMuted;
}

export function useUiStyles(theme: Theme, compact: boolean) {
  return useMemo(
    () =>
      StyleSheet.create({
        screen: { flex: 1, backgroundColor: theme.colors.surface0 },
        content: { padding: compact ? 14 : 22, gap: 14, paddingBottom: compact ? 28 : 40 },
        hero: { gap: 6 },
        heroTitle: { color: theme.colors.foreground, fontSize: compact ? 20 : 24, fontWeight: "700" },
        heroText: { color: theme.colors.foregroundMuted, fontSize: 13, lineHeight: 19 },
        section: {
          backgroundColor: theme.colors.surface1,
          borderColor: theme.colors.border,
          borderWidth: 1,
          borderRadius: 12,
          padding: compact ? 12 : 16,
          gap: 10,
        },
        sectionHeader: { flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: 10 },
        sectionTitle: { color: theme.colors.foreground, fontSize: 16, fontWeight: "700", flex: 1 },
        sectionDescription: { color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 18 },
        bodyText: { color: theme.colors.foreground, fontSize: 13, lineHeight: 19 },
        mutedText: { color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 18 },
        smallText: { color: theme.colors.foregroundMuted, fontSize: 11, lineHeight: 16 },
        row: { flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" },
        rowBetween: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
        stackItem: {
          borderTopWidth: 1,
          borderTopColor: theme.colors.border,
          paddingTop: 10,
          gap: 6,
        },
        pill: {
          borderWidth: 1,
          borderRadius: 999,
          paddingHorizontal: 8,
          paddingVertical: 3,
          alignSelf: "flex-start",
        },
        pillText: { fontSize: 11, fontWeight: "700" },
        button: {
          borderRadius: 9,
          paddingHorizontal: 12,
          paddingVertical: 9,
          borderWidth: 1,
          alignItems: "center",
          justifyContent: "center",
        },
        buttonText: { fontSize: 13, fontWeight: "700" },
        keyValue: { flexDirection: "row", gap: 10, alignItems: "flex-start" },
        key: { color: theme.colors.foregroundMuted, fontSize: 12, width: compact ? 104 : 132 },
        value: { color: theme.colors.foreground, fontSize: 12, flex: 1, lineHeight: 18 },
        errorBox: {
          borderColor: theme.colors.statusDanger,
          borderWidth: 1,
          borderRadius: 10,
          padding: 10,
          gap: 5,
          backgroundColor: theme.colors.surface2,
        },
        errorTitle: { color: theme.colors.statusDanger, fontWeight: "700", fontSize: 12 },
        errorText: { color: theme.colors.foreground, fontSize: 12, lineHeight: 18 },
        warningBox: {
          borderColor: theme.colors.statusWarning,
          borderWidth: 1,
          borderRadius: 10,
          padding: 10,
          gap: 5,
          backgroundColor: theme.colors.surface2,
        },
        quote: {
          color: theme.colors.foreground,
          backgroundColor: theme.colors.surface2,
          borderRadius: 8,
          padding: 9,
          fontSize: 11,
          lineHeight: 16,
        },
        rawBox: {
          borderColor: theme.colors.border,
          borderWidth: 1,
          borderRadius: 8,
          padding: 8,
          backgroundColor: theme.colors.surface2,
        },
        rawText: { color: theme.colors.foregroundMuted, fontSize: 10, lineHeight: 14 },
      }),
    [theme, compact],
  );
}

export type UiStyles = ReturnType<typeof useUiStyles>;

export function ScreenScroll({ children, styles }: { children: ReactNode; styles: UiStyles }) {
  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      {children}
    </ScrollView>
  );
}

export function Hero({ title, children, styles }: { title: string; children?: ReactNode; styles: UiStyles }) {
  return (
    <View style={styles.hero}>
      <Text style={styles.heroTitle}>{title}</Text>
      {children ? <Text style={styles.heroText}>{children}</Text> : null}
    </View>
  );
}

export function Section({
  title,
  description,
  trailing,
  children,
  styles,
}: {
  title: string;
  description?: string;
  trailing?: ReactNode;
  children: ReactNode;
  styles: UiStyles;
}) {
  return (
    <View style={styles.section}>
      <View style={styles.sectionHeader}>
        <Text style={styles.sectionTitle}>{title}</Text>
        {trailing}
      </View>
      {description ? <Text style={styles.sectionDescription}>{description}</Text> : null}
      {children}
    </View>
  );
}

export function StatusPill({
  label,
  tone,
  styles,
  theme,
}: {
  label: string;
  tone: Tone;
  styles: UiStyles;
  theme: Theme;
}) {
  const color = toneColor(theme, tone);
  return (
    <View style={[styles.pill, { borderColor: color }]}>
      <Text style={[styles.pillText, { color }]}>{label}</Text>
    </View>
  );
}

export function ActionButton({
  label,
  onPress,
  disabled = false,
  pending = false,
  kind = "primary",
  styles,
  theme,
}: {
  label: string;
  onPress(): void;
  disabled?: boolean;
  pending?: boolean;
  kind?: "primary" | "secondary" | "danger";
  styles: UiStyles;
  theme: Theme;
}) {
  const inactive = disabled || pending;
  const backgroundColor = kind === "primary" && !inactive ? theme.colors.accent : theme.colors.surface2;
  const borderColor = kind === "danger" ? theme.colors.statusDanger : inactive ? theme.colors.border : theme.colors.accent;
  const color = kind === "primary" && !inactive ? theme.colors.accentForeground : kind === "danger" ? theme.colors.statusDanger : theme.colors.foreground;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: inactive }}
      disabled={inactive}
      onPress={onPress}
      style={[styles.button, { backgroundColor, borderColor, opacity: inactive ? 0.55 : 1 }]}
    >
      <Text style={[styles.buttonText, { color }]}>{pending ? "Đang xử lý…" : label}</Text>
    </Pressable>
  );
}

export function KeyValue({ label, value, styles }: { label: string; value: ReactNode; styles: UiStyles }) {
  return (
    <View style={styles.keyValue}>
      <Text style={styles.key}>{label}</Text>
      {typeof value === "string" || typeof value === "number" ? (
        <Text style={styles.value}>{value}</Text>
      ) : (
        <View style={{ flex: 1 }}>{value}</View>
      )}
    </View>
  );
}

export function ErrorBox({
  title = "Lỗi",
  message,
  hint,
  styles,
}: {
  title?: string;
  message: string;
  hint?: string | null;
  styles: UiStyles;
}) {
  return (
    <View style={styles.errorBox}>
      <Text accessibilityRole="alert" style={styles.errorTitle}>
        {title}
      </Text>
      <Text style={styles.errorText}>{message}</Text>
      {hint ? <Text style={styles.mutedText}>{hint}</Text> : null}
    </View>
  );
}

export function WarningBox({
  title,
  message,
  styles,
  theme,
}: {
  title: string;
  message: string;
  styles: UiStyles;
  theme: Theme;
}) {
  return (
    <View style={styles.warningBox}>
      <Text style={[styles.errorTitle, { color: toneColor(theme, "warning") }]}>{title}</Text>
      <Text style={styles.errorText}>{message}</Text>
    </View>
  );
}

export function EmptyState({ title, detail, styles }: { title: string; detail?: string; styles: UiStyles }) {
  return (
    <View>
      <Text style={styles.bodyText}>{title}</Text>
      {detail ? <Text style={styles.mutedText}>{detail}</Text> : null}
    </View>
  );
}

export function LoadingState({ label, styles }: { label: string; styles: UiStyles }) {
  return <Text style={styles.mutedText}>{label}</Text>;
}

export function DataQualityNotes({
  issues,
  styles,
  theme,
}: {
  issues: readonly string[];
  styles: UiStyles;
  theme: Theme;
}) {
  if (issues.length === 0) return null;
  return (
    <View style={styles.warningBox}>
      <Text style={[styles.errorTitle, { color: toneColor(theme, "warning") }]}>Dữ liệu chưa đúng contract đầy đủ</Text>
      {issues.map((issue) => (
        <Text key={issue} style={styles.errorText}>
          • {issue}
        </Text>
      ))}
    </View>
  );
}

export function EvidenceList({
  refs,
  styles,
  emptyLabel = "Chưa có evidence ref.",
}: {
  refs: readonly EvidenceRefView[];
  styles: UiStyles;
  emptyLabel?: string;
}) {
  if (refs.length === 0) return <Text style={styles.mutedText}>{emptyLabel}</Text>;
  return (
    <View style={{ gap: 5 }}>
      {refs.slice(0, 12).map((ref) => (
        <View key={`${ref.kind}:${ref.ref}:${ref.sha256 ?? ""}`} style={styles.row}>
          <Text style={styles.smallText}>{ref.kind}</Text>
          <Text style={styles.value} numberOfLines={2}>
            {ref.label ? `${ref.label}: ` : ""}
            {ref.ref}
            {ref.sha256 ? ` · sha ${shortHash(ref.sha256)}` : ""}
          </Text>
        </View>
      ))}
      {refs.length > 12 ? <Text style={styles.smallText}>+{refs.length - 12} evidence refs khác</Text> : null}
    </View>
  );
}

export function CollapsibleRawData({ value, styles }: { value: unknown; styles: UiStyles }) {
  const [open, setOpen] = useState(false);
  return (
    <View style={{ gap: 6 }}>
      <Pressable accessibilityRole="button" onPress={() => setOpen((current) => !current)}>
        <Text style={styles.mutedText}>{open ? "Ẩn dữ liệu thô đã che secret" : "Xem dữ liệu thô đã che secret"}</Text>
      </Pressable>
      {open ? (
        <View style={styles.rawBox}>
          <Text selectable style={styles.rawText}>
            {redactedJson(value)}
          </Text>
        </View>
      ) : null}
    </View>
  );
}
