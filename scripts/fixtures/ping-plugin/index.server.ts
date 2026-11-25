import { defineRpc } from "@getpaseo/plugin";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { z } from "zod";

const pingRpc = defineRpc({
  name: "slp_ping",
  input: z.object({
    nonce: z.string().optional(),
  }),
  output: z.object({
    ok: z.literal(true),
    fixture: z.literal("slp-room-harness-fixture"),
    nonce: z.string().optional(),
  }),
});

export default function contribute(server: PluginServerContext) {
  server.handle(pingRpc, (input) => ({
    ok: true as const,
    fixture: "slp-room-harness-fixture" as const,
    ...(input.nonce === undefined ? {} : { nonce: input.nonce }),
  }));
  return () => undefined;
}
