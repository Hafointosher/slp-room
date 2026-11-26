import { createRoot } from "react-dom/client";
import { createElement } from "react";
import { ActivationScreen } from "../../client/activation-screen.tsx";

const theme = {
  colors: {
    accent: "#4f8cff",
    accentForeground: "#ffffff",
    border: "#333333",
    foreground: "#e6e6e6",
    foregroundMuted: "#9a9a9a",
    statusDanger: "#e5534b",
    statusSuccess: "#57ab5a",
    statusWarning: "#c69026",
    surface: "#1c1c1e",
  },
};

const props = {
  theme,
  layout: { compact: false },
  params: { workspaceId: "harness-workspace-1" },
};

(window as unknown as { __rpcLog: unknown[] }).__rpcLog = [];

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(createElement(ActivationScreen, props as never));
}
