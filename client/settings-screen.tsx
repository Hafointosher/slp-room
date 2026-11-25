import { Text, View } from "react-native";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { ExternalLink } from "@getpaseo/plugin/client/ui";
import { Hero, ScreenScroll, Section, useUiStyles } from "./ui-primitives.tsx";

export function SlpSettingsScreen({ theme, layout }: PluginSurfaceProps) {
  const styles = useUiStyles(theme, layout.compact);
  return (
    <ScreenScroll styles={styles}>
      <Hero title="SLP Room" styles={styles}>
        Thiết lập vận hành và nguyên tắc evidence cho plugin Supervisor–Lead–Peer.
      </Hero>
      <Section
        title="Trạng thái preferences"
        description="Bản client này cố tình chưa có persistent preferences vì settings schema/server registration thuộc contract server chung."
        styles={styles}
      >
        <Text style={styles.bodyText}>Không có toggle local nào được giả lập.</Text>
        <Text style={styles.mutedText}>
          Khi shared/server contract hoàn tất, preferences thật cần được đăng ký server-side và migrate versioned thay vì
          lưu ngầm trong client.
        </Text>
      </Section>
      <Section title="Nguyên tắc operator" styles={styles}>
        <View style={{ gap: 8 }}>
          <Text style={styles.bodyText}>• Gate xanh là evidence, không phải acceptance.</Text>
          <Text style={styles.bodyText}>• Capability chưa probe là unknown; thiếu primitive là CAPABILITY_GAP typed.</Text>
          <Text style={styles.bodyText}>• copy-auth không phải mặc định và credential không được hiển thị/log.</Text>
          <Text style={styles.bodyText}>• Push/deploy/publish và external effects khác thuộc quyền Human.</Text>
          <Text style={styles.bodyText}>• Runtime contract/tool names giữ English; labels và hướng dẫn operator là tiếng Việt.</Text>
        </View>
      </Section>
      <Section
        title="RPC contract hiện tại"
        description="Client import trực tiếp shared/rpc.ts để input/output theo đúng contract server đăng ký."
        styles={styles}
      >
        <View style={{ gap: 6 }}>
          <Text style={styles.mutedText}>slp_status — trạng thái workspace/desk/provider matrix</Text>
          <Text style={styles.mutedText}>slp_workspace_enable — bật SLP cho workspace</Text>
          <Text style={styles.mutedText}>slp_activation_plan — đọc plan và capability trước khi apply</Text>
          <Text style={styles.mutedText}>slp_activation_apply — áp dụng plan sau consent explicit</Text>
          <Text style={styles.mutedText}>slp_attention_list — attention/incident inbox</Text>
          <Text style={styles.mutedText}>slp_merge_queue_status — merge queue/gate evidence</Text>
        </View>
      </Section>
      <Section title="Tài liệu" styles={styles}>
        <ExternalLink href="https://paseo.sh/docs/plugins">Tài liệu plugin Paseo</ExternalLink>
        <Text style={styles.mutedText}>
          Nếu một RPC chưa tồn tại, UI sẽ hiển thị lỗi/capability gap tương ứng thay vì coi dữ liệu là trống.
        </Text>
      </Section>
    </ScreenScroll>
  );
}
