export type SlpSlashAction = { kind: "panel" } | { kind: "activate" };

export function parseSlpSlashArgs(args: string): SlpSlashAction {
  const first = args.trim().split(/\s+/)[0] ?? "";
  if (/^(activate|kich|kick|setup|cai)/i.test(first)) return { kind: "activate" };
  return { kind: "panel" };
}
