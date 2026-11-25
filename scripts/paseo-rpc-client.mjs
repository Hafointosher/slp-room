import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";

function normalizeLoopbackTarget(target) {
  let value = String(target).trim();
  if (value.startsWith("tcp://")) {
    try {
      const url = new URL(value);
      const host = url.hostname.includes(":") ? `[${url.hostname}]` : url.hostname;
      value = `${host}:${url.port}`;
    } catch {
      return null;
    }
  }
  if (/^\d+$/u.test(value)) {
    return `localhost:${value}`;
  }
  const match = /^(?<host>\[[^\]]+\]|[^:]+):(?<port>\d+)$/u.exec(value);
  if (!match?.groups) {
    return value;
  }
  const host = match.groups.host;
  const port = match.groups.port;
  if (host === "127.0.0.1" || host === "0.0.0.0" || host === "[::1]" || host === "[::]") {
    return `localhost:${port}`;
  }
  return value;
}

export async function readLocalCredentialForTarget(home, target) {
  try {
    const lock = JSON.parse(await readFile(path.join(home, "paseo.pid"), "utf8"));
    if (typeof lock.listen !== "string") return null;
    const selected = normalizeLoopbackTarget(target);
    const listening = normalizeLoopbackTarget(lock.listen);
    if (!selected || !listening || selected !== listening) return null;
    const token = (await readFile(path.join(home, "local-credential"), "utf8")).trim();
    return /^[A-Za-z0-9_-]{43}$/u.test(token) ? token : null;
  } catch {
    return null;
  }
}

function silentLogger() {
  return {
    debug() {},
    info() {},
    warn() {},
    error() {},
  };
}

function errorMessage(error) {
  if (error instanceof Error) return error.message;
  return String(error);
}

async function withTimeout(promise, timeoutMs, label) {
  let timer;
  try {
    return await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} timed out after ${timeoutMs}ms`)), timeoutMs);
      timer.unref();
      promise.then(resolve, reject);
    });
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function tryInvokeSlpPing(options) {
  const timeoutMs = options.timeoutMs ?? 10_000;
  let nodeClient;
  try {
    nodeClient = await import("@getpaseo/client/node");
  } catch (error) {
    return {
      status: "HARNESS_LIMITATION",
      code: "PASEO_CLIENT_SDK_UNAVAILABLE",
      message: "The optional @getpaseo/client SDK could not be imported, so direct plugin RPC verification is unavailable",
      detail: errorMessage(error),
    };
  }

  let client;
  try {
    const createHostClient = nodeClient.createHostClient;
    if (typeof createHostClient !== "function") {
      return {
        status: "HARNESS_LIMITATION",
        code: "PASEO_CLIENT_SDK_INCOMPLETE",
        message: "The imported @getpaseo/client SDK does not expose createHostClient",
      };
    }
    client = createHostClient(options.host, {
      clientId: options.clientId ?? randomUUID(),
      clientType: "cli",
      appVersion: options.appVersion ?? "slp-room-test-harness",
      localCredential: async () => (await readLocalCredentialForTarget(options.home, options.host)) ?? undefined,
      connectTimeoutMs: timeoutMs,
      reconnect: { enabled: false },
      logger: silentLogger(),
    });
    await withTimeout(client.connect(), timeoutMs, "daemon connect");
  } catch (error) {
    if (client) {
      await client.close().catch(() => undefined);
    }
    return {
      status: "error",
      stage: "connect",
      message: errorMessage(error),
    };
  }

  try {
    const result = await withTimeout(
      client.invokePluginRpc(options.pluginId, "slp_ping", options.input ?? {}),
      timeoutMs,
      "slp_ping RPC",
    );
    return {
      status: "ok",
      method: "slp_ping",
      result,
    };
  } catch (error) {
    return {
      status: "error",
      stage: "slp_ping",
      message: errorMessage(error),
    };
  } finally {
    await client.close().catch(() => undefined);
  }
}
