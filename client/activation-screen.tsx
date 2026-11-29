import { useCallback, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { useRpc, useWorkspace, type PluginScreenProps } from "@getpaseo/plugin/client";
import {
  describeRpcError,
  slpActivationApplyRpc,
  slpActivationPlanRpc,
  slpWorkspaceEnableRpc,
} from "./rpc.ts";
import { useResource } from "./use-resource.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { SLP_PROVIDER_IDS } from "../shared/roles.ts";
import {
  formatDateTime,
  normalizeActivationPlan,
  normalizeActivationResult,
  type ActivationPlanStepView,
  type ActivationResultView,
} from "./view-model.ts";
import {
  ActionButton,
  CollapsibleRawData,
  DataQualityNotes,
  EmptyState,
  ErrorBox,
  Hero,
  KeyValue,
  LoadingState,
  ScreenScroll,
  Section,
  StatusPill,
  useUiStyles,
  WarningBox,
  type Theme,
  type UiStyles,
} from "./ui-primitives.tsx";
import { ProviderMatrix } from "./provider-matrix.tsx";
import { CapabilityGapsSection } from "./room-sections.tsx";

type MutationState =
  | { status: "idle" }
  | { status: "pending" }
  | { status: "success"; result: ActivationResultView; raw: unknown }
  | { status: "error"; error: unknown };

function idleMutation(): MutationState {
  return { status: "idle" };
}

function ConsentToggle({
  label,
  detail,
  value,
  onChange,
  disabled = false,
  styles,
  theme,
}: {
  label: string;
  detail: string;
  value: boolean;
  onChange(value: boolean): void;
  disabled?: boolean;
  styles: UiStyles;
  theme: Theme;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled, selected: value }}
      disabled={disabled}
      onPress={() => onChange(!value)}
      style={[styles.rawBox, { opacity: disabled ? 0.58 : 1 }]}
    >
      <View style={styles.rowBetween}>
        <Text style={styles.bodyText}>{label}</Text>
        <StatusPill label={value ? "Đã chọn" : "Chưa chọn"} tone={value ? "success" : "muted"} styles={styles} theme={theme} />
      </View>
      <Text style={styles.mutedText}>{detail}</Text>
    </Pressable>
  );
}

function PlanStep({ step, styles, theme }: { step: ActivationPlanStepView; styles: UiStyles; theme: Theme }) {
  const risky = step.risk !== null;
  return (
    <View style={styles.rawBox}>
      <View style={styles.rowBetween}>
        <Text style={[styles.bodyText, { flex: 1 }]}>{step.title}</Text>
        <StatusPill label={step.status} tone={step.status === "blocked" ? "danger" : risky ? "warning" : "info"} styles={styles} theme={theme} />
      </View>
      <Text style={styles.mutedText}>{step.detail}</Text>
      {step.requiresConsent ? <Text style={styles.smallText}>Yêu cầu consent explicit.</Text> : null}
      {step.risk ? <WarningBox title="Risk" message={step.risk} styles={styles} theme={theme} /> : null}
      {step.commandPreview ? (
        <View style={{ gap: 3 }}>
          <Text style={styles.smallText}>Command sẽ chạy (đã che secret):</Text>
          <Text style={styles.quote}>{step.commandPreview}</Text>
        </View>
      ) : null}
    </View>
  );
}

function MutationFeedback({
  state,
  method,
  styles,
}: {
  state: MutationState;
  method: string;
  styles: UiStyles;
}) {
  if (state.status === "idle") return null;
  if (state.status === "pending") return <LoadingState label={`Đang gọi ${method}…`} styles={styles} />;
  if (state.status === "error") {
    const description = describeRpcError(state.error, method);
    return <ErrorBox title={`${method} thất bại`} message={description.message} hint={description.hint} styles={styles} />;
  }
  return (
    <View style={state.result.state === "failed" ? styles.errorBox : styles.warningBox}>
      <Text style={styles.errorTitle}>Kết quả {method}: {state.result.state}</Text>
      <Text style={styles.errorText}>{state.result.summary}</Text>
      {state.result.messages.map((message) => (
        <Text key={message} style={styles.errorText}>
          • {message}
        </Text>
      ))}
      <CollapsibleRawData value={state.raw} styles={styles} />
    </View>
  );
}

function ActivationWorkspaceScreen({
  workspaceId,
  theme,
  layout,
}: PluginScreenProps & { workspaceId: string }) {
  const styles = useUiStyles(theme, layout.compact);
  const workspace = useWorkspace(workspaceId, (current) => ({ name: current.name, directory: current.directory }));
  const callPlan = useRpc(slpActivationPlanRpc);
  const callApply = useRpc(slpActivationApplyRpc);
  const callEnable = useRpc(slpWorkspaceEnableRpc);
  const [consentToggles, setConsentToggles] = useState({ writeRoutingConfig: true, createHomes: true, enableProviders: true });
  const [reviewConsentGiven, setReviewConsentGiven] = useState(false);
  const [applyState, setApplyState] = useState<MutationState>(idleMutation);
  const [enableState, setEnableState] = useState<MutationState>(idleMutation);

  const loadPlan = useCallback(async () => {
    const raw = await callPlan({ workspaceId, consent: consentToggles });
    return { raw, normalized: normalizeActivationPlan(raw) };
  }, [callPlan, workspaceId, consentToggles]);
  const [plan, reloadPlan] = useResource(loadPlan);
  const planValue = plan.data?.normalized.value ?? null;

  const applyActivation = useCallback(async () => {
    setApplyState({ status: "pending" });
    try {
      const planHash = planValue?.planHash;
      if (!planHash) {
        throw new Error("Chưa có plan hash; tải lại plan trước khi apply.");
      }
      const raw = await callApply({ workspaceId, consent: { ...consentToggles, reviewedPlanHash: planHash } });
      setApplyState({ status: "success", result: normalizeActivationResult(raw), raw });
      reloadPlan();
    } catch (error) {
      setApplyState({ status: "error", error });
    }
  }, [callApply, workspaceId, reloadPlan, consentToggles, planValue?.planHash]);

  const enableWorkspace = useCallback(async () => {
    setEnableState({ status: "pending" });
    try {
      const raw = await callEnable({ workspaceId });
      setEnableState({ status: "success", result: normalizeActivationResult(raw), raw });
      reloadPlan();
    } catch (error) {
      setEnableState({ status: "error", error });
    }
  }, [callEnable, workspaceId, reloadPlan]);

  return (
    <ScreenScroll styles={styles}>
      <Hero title="Kích hoạt SLP" styles={styles}>
        Workspace: {workspace?.name ?? planValue?.workspaceId ?? workspaceId}
        {workspace?.directory ? `\n${workspace.directory}` : ""}
      </Hero>
      <Text style={styles.heroText}>
        Review plan trước, xác nhận explicit, rồi mới áp dụng. RPC apply hiện tại là one-shot theo plan server trả về;
        nếu plan có mutation không chấp nhận được thì không apply. Plugin không copy credential mặc định và không hiển thị secret.
      </Text>
      <WarningBox
        title="Phạm vi daemon-wide"
        message="Activation patch provider config của cả Paseo daemon qua daemon config API — hiệu lực áp dụng cho mọi workspace trên daemon này, không riêng workspace đang mở. Provider homes cũng được tạo dưới user profile, dùng chung cho mọi workspace. Workspace hiện tại chỉ là ngữ cảnh mở màn hình này; không có mutation nào của activation là workspace-local."
        styles={styles}
        theme={theme}
      />
      {plan.status === "loading" && plan.data === null ? <LoadingState label="Đang probe activation plan…" styles={styles} /> : null}
      {plan.error ? (
        (() => {
          const description = describeRpcError(plan.error, "slp_activation_plan");
          return <ErrorBox title="slp_activation_plan thất bại" message={description.message} hint={description.hint} styles={styles} />;
        })()
      ) : null}
      {plan.data ? <DataQualityNotes issues={plan.data.normalized.issues} styles={styles} theme={theme} /> : null}
      {planValue ? (
        <Section
          title="Activation plan"
          description="Plan là dữ liệu để operator quyết định; nó không phải evidence rằng activation đã thành công."
          styles={styles}
          trailing={<StatusPill label={planValue.state} tone={planValue.canApply === false ? "danger" : "info"} styles={styles} theme={theme} />}
        >
          {planValue.summary ? <Text style={styles.bodyText}>{planValue.summary}</Text> : null}
          <KeyValue label="Có thể apply" value={planValue.canApply === null ? "Chưa rõ" : planValue.canApply ? "Có" : "Không"} styles={styles} />
          {planValue.warnings.map((warning) => (
            <WarningBox key={warning} title="Cảnh báo plan" message={warning} styles={styles} theme={theme} />
          ))}
          {planValue.steps.length === 0 ? (
            <EmptyState title="Plan chưa có mutation step nào được server cung cấp." styles={styles} />
          ) : (
            planValue.steps.map((step) => <PlanStep key={step.id} step={step} styles={styles} theme={theme} />)
          )}
        </Section>
      ) : null}

      <Section
        title="Consent explicit"
        description="Chọn từng mutation được phép. Server enforce từng toggle và yêu cầu hash của đúng plan đã review; copy-auth không tồn tại trong contract."
        styles={styles}
      >
        <ConsentToggle
          label="Ghi routing config vào Paseo"
          detail={`Patch ${SLP_PROVIDER_IDS.length} provider slp-* vào Paseo config qua daemon config API. Không ghi file nào ngoài config qua API.`}
          value={consentToggles.writeRoutingConfig}
          onChange={(value) => setConsentToggles((current) => ({ ...current, writeRoutingConfig: value }))}
          styles={styles}
          theme={theme}
        />
        <ConsentToggle
          label="Tạo provider home cô lập"
          detail={`Tạo ${SLP_PROVIDER_IDS.length} thư mục home rỗng dưới .paseo-slp/provider-homes. Credential không bao giờ được copy; mỗi role đăng nhập riêng.`}
          value={consentToggles.createHomes}
          onChange={(value) => setConsentToggles((current) => ({ ...current, createHomes: value }))}
          styles={styles}
          theme={theme}
        />
        <ConsentToggle
          label="Bật base provider codex/claude"
          detail="Bật provider codex và claude gốc trong Paseo config vì các slp-codex/slp-claude provider extend từ chúng."
          value={consentToggles.enableProviders}
          onChange={(value) => setConsentToggles((current) => ({ ...current, enableProviders: value }))}
          styles={styles}
          theme={theme}
        />
        {planValue?.planHash ? (
          <KeyValue label="Plan hash" value={planValue.planHash.slice(0, 16) + "…"} styles={styles} />
        ) : null}
        <ConsentToggle
          label="Tôi đã review activation plan và chấp nhận mutation được chọn"
          detail="Apply gửi kèm hash của plan hiện tại. Nếu config thay đổi sau khi review, server từ chối và bạn cần tải lại plan."
          value={reviewConsentGiven}
          onChange={setReviewConsentGiven}
          styles={styles}
          theme={theme}
        />
        {!reviewConsentGiven ? (
          <WarningBox
            title="Chưa có xác nhận explicit"
            message="Xác nhận rằng bạn đã review plan trước khi áp dụng activation plan."
            styles={styles}
            theme={theme}
          />
        ) : null}
        <View style={styles.row}>
          <ActionButton
            label="Áp dụng activation plan"
            onPress={applyActivation}
            disabled={!reviewConsentGiven || planValue?.canApply === false || !planValue?.planHash}
            pending={applyState.status === "pending"}
            styles={styles}
            theme={theme}
          />
          <ActionButton
            label="Bật SLP cho workspace này"
            kind="secondary"
            onPress={enableWorkspace}
            pending={enableState.status === "pending"}
            styles={styles}
            theme={theme}
          />
          <ActionButton label="Tải lại plan" kind="secondary" onPress={reloadPlan} pending={plan.reloading} styles={styles} theme={theme} />
        </View>
        <MutationFeedback state={applyState} method="slp_activation_apply" styles={styles} />
        <MutationFeedback state={enableState} method="slp_workspace_enable" styles={styles} />
      </Section>

      {planValue ? <ProviderMatrix rows={planValue.providers} styles={styles} theme={theme} /> : null}
      {planValue ? <CapabilityGapsSection gaps={planValue.capabilityGaps} styles={styles} theme={theme} /> : null}
      {plan.data ? (
        <Section title="Diagnostics plan" description="Payload thô chỉ là secondary diagnostic và đã che secret." styles={styles}>
          <CollapsibleRawData value={plan.data.raw} styles={styles} />
          <Text style={styles.smallText}>Tải gần nhất: {formatDateTime(plan.lastLoadedAt ? new Date(plan.lastLoadedAt).toISOString() : null)}</Text>
        </Section>
      ) : null}
    </ScreenScroll>
  );
}

export function ActivationScreen(props: PluginScreenProps) {
  const styles = useUiStyles(props.theme, props.layout.compact);
  const workspaceId = props.params.workspaceId;
  if (!workspaceId) {
    return (
      <ScreenScroll styles={styles}>
        <Hero title="Kích hoạt SLP" styles={styles} />
        <ErrorBox
          title="Thiếu workspace"
          message="Màn kích hoạt cần được mở từ một workspace để biết repo/desk nào sẽ bật SLP."
          hint="Dùng Command Center trong workspace và chọn “Kích hoạt SLP cho workspace”."
          styles={styles}
        />
      </ScreenScroll>
    );
  }
  return <ActivationWorkspaceScreen {...props} workspaceId={workspaceId} />;
}
