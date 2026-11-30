// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
export { assertCanDeclare, assertCanEnqueueIntegration, assertCanMutateAssignment, assertCanRecordVerdict, assertCanRegisterCandidate, assertCanSubmitHandoff, assertCanSubmitReview } from "./authority.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
export { canonicalSha256, stableStringify } from "./canonical.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
export { DeskError, DeskErrorCodes, isDeskError, type DeskErrorCode } from "./errors.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
export { applyDeskEvent, createEmptySnapshot } from "./reducer.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
export { DeskStore, type DeskRecoveryAction, type DeskStoreOptions, type DeskStorePaths } from "./store.ts";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
export { analyzeDesk, repairDesk, type DeskAnalysis, type DeskRepairClass, type DeskRepairReport } from "./repair.ts";
