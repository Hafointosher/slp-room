// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
export {
  slpActivationApplyRpc,
  slpActivationPlanRpc,
  slpAttentionListRpc,
  slpMergeQueueStatusRpc,
  slpRoomStartRpc,
  slpRoomStatusRpc,
  slpSeatReplaceRpc,
  slpStatusRpc,
  slpWorkspaceEnableRpc,
} from "../shared/rpc.ts";

import { redactText } from "./view-model.ts";

export interface RpcErrorDescription {
  message: string;
  missing: boolean;
  hint: string | null;
}

export function isLikelyMissingRpc(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /unknown method|method not found|no handler|not implemented|unimplemented|missing rpc|rpc .*not found|does not exist/i.test(
    message,
  );
}

export function describeRpcError(error: unknown, methodName: string): RpcErrorDescription {
  const raw = error instanceof Error ? error.message : String(error);
  const message = redactText(raw.trim() || "Lỗi không có message.");
  const missing = isLikelyMissingRpc(error);
  return {
    message,
    missing,
    hint: missing
      ? `RPC ${methodName} chưa được server plugin đăng ký. Đây là capability gap của bản server hiện tại, không phải dữ liệu trống.`
      : null,
  };
}
