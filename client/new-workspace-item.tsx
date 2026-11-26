import { useNewWorkspace, type PluginNewWorkspaceItemProps } from "@getpaseo/plugin/client";
import { Select } from "@getpaseo/plugin/client/ui";

export type SlpSetupChoice = "off" | "desk" | "room";

export function SlpNewWorkspaceItem(_props: PluginNewWorkspaceItemProps) {
  const newWorkspace = useNewWorkspace();
  const enabled = newWorkspace.metadata["slp/enabled"] === true;
  const room = newWorkspace.metadata["slp/room"] === true;
  const value: SlpSetupChoice = room ? "room" : enabled ? "desk" : "off";

  return (
    <Select<SlpSetupChoice>
      title="Phòng SLP"
      icon="Network"
      value={value}
      options={[
        { value: "off", label: "Không" },
        { value: "desk", label: "Bật SLP (desk)" },
        { value: "room", label: "Bật SLP + phòng (3 agents)", description: "Desk + Supervisor, Lead và Watcher" },
      ]}
      onValueChange={async ({ value: mode }) => {
        await newWorkspace.setMetadata({
          "slp/enabled": mode === "off" ? null : true,
          "slp/room": mode === "room" ? true : null,
        });
      }}
    />
  );
}
