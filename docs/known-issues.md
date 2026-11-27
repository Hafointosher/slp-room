# Known issues — slp-room

Cập nhật: 2026-11-27, sau khi SLP-ATT-01 integrated (commit `53faa3b8`).
Mục đích: một nơi duy nhất, durable, liệt kê các vấn đề đã biết để team không mất context qua compaction/handoff. Mỗi issue có trạng thái và remediation định hướng. Khi một issue đóng, chuyển xuống mục Closed với evidence thay vì xoá.

Trạng thái: `open` | `in-progress` | `blocked-external` | `closed`

## Open

### KI-01 — Stale merge-queue item của SLP-01 (blocked-external)

- `merge-queue-item-072f044f-6425-48cd-b253-a6c187697d9d` vẫn durable `queued`, lane `main`, position 1, `attemptIds: []`, dù integration SLP-01 đã hoàn tất ở commit `328a720da5e00c37a4e5f60df1e03548794902f5`.
- Root cause: thiếu agent-facing tool `slp_integration_attempt_record` (incident `incident-4adba686-cd86-4a0c-b7d9-b88f197ff183`).
- Trạng thái repair: tool đã implement trong SLP-FIX-01 và được Human accept. Nhưng production plugin chưa reload nên tool chưa tồn tại trong live room.
- Remediation: một operational step riêng, cần Human approval riêng: production plugin reload → dùng `slp_integration_attempt_record` qua controlled path để reconcile queue item. Không bao giờ reconcile bằng cách sửa tay ledger.

### KI-04 — Dashboard không tự cập nhật (open)

- `client/status-store.ts` TTL 15s chỉ được kiểm tra khi subscribe/invalidate; không có timer hay event-driven invalidation. Refresh phần lớn là manual. Timestamp "tải lúc …" tạo cảm giác dữ liệu current trong khi là snapshot cũ.
- `useWorkspaces()` là host session snapshot, không phải authoritative SLP room registry — phần tách 3 concepts host/registry/selection đã làm trong SLP-UI-01, nhưng freshness machinery (timer/event-driven invalidation) cố tình nằm ngoài scope.
- Remediation: `SLP-UX-02` hoặc assignment freshness riêng.

### KI-06 — CRLF/core.autocrlf digest portability (open, accepted v1 limitation)

- Working tree Windows là pure CRLF, git `core.autocrlf=true` normalize committed blobs sang LF. Snapshot digest theo working-tree bytes có nghĩa local trên máy này nhưng không portable qua line-ending conventions.
- Đã accept như Windows-first v1 limitation (incident `incident-81899833-3394-4420-9933-f07ff614f717`).
- Remediation (chưa schedule): quyết định canonical form cho digest (ví dụ normalize line endings trước khi hash, hoặc pin digest theo committed blob bytes) khi cần cross-machine evidence.

### KI-07 — Permission lease/provenance design chưa làm (open)

- Human đã xác nhận một bypass override trong session trước; thiết kế permission-mode lease + audit provenance đã được propose nhưng chưa implement. Capability gap `capability-gap-639de460…` (xem ledger cho full id).
- **Evidence mạnh 2026-11-27 (Human quan sát trực tiếp):** trong SLP-UI-01 inventory phase, mỗi read-only shell command của Peer (`cat`/`sed`/`rg`/`ls`) trigger một permission → một Lead micro-turn "Approved — supervision continues" 6–16s. Noise cao, Human theo dõi trực tiếp xác nhận. Đây là cost của `allow_once` granularity — discipline đúng nhưng granularity sai cho read-only phases.
- Direction cho lease design: scoped lease có audit provenance (ví dụ "read-only shell trong repo scope cho inventory phase") thay vì per-permission allow_once; kèm peer discipline — prefer non-shell read tools, shell chỉ khi thật sự cần.
- Remediation: chưa schedule; là một bounded assignment tương lai.

### KI-08 — Attention reliability: host-lane transient error (open, evidence accumulating)

- Đã quan sát một lần `[System Error] A foreground turn is already active` ở host lane của Supervisor. Được xử lý là transient host concurrency noise, không phải room-contract failure.
- Nếu tái diễn: promote thành attention-reliability workstream.

### KI-09 — Untracked operator artifacts trong working tree (open, standing caution)

- 2026-11-27 cleanup (Human-approved): `{x` (zero-byte) và `.playwright-mcp/` (cache) đã xoá; `.paseo-slp/`, `.playwright-mcp/`, `.devin/skills/` đã thêm vào `.gitignore`; `docs/superpowers/plans/2026-11-26-slp-orchestration-hardening.md` đã commit (là binding design source của ATT-01). Còn lại untracked-by-design: `.paseo-slp/` (desk runtime state — tuyệt đối không commit), `.devin/skills/` (local operator tooling).
- 2026-11-27: hai zero-byte artifacts mới `({id` và `Object.values(o` xuất hiện trong integration freeze-check của FIX-01 — cùng class shell-mangled inline `node -e` redirection; created trong window Supervisor verification. Đã xoá (zero-byte, không content loss).
- **Discipline mới, binding cho mọi room agent kể cả Supervisor: KHÔNG inline `node -e` trên host này — written script files only.** Inline node bị cmd quoting mangle, tạo redirection artifacts và có thể làm hỏng cả verification logic.
- Instrumentation lesson kèm theo: parse `git status --porcelain` KHÔNG `.trim()` output — trim làm mất leading status space của dòng đầu, tạo false-positive "staged" cho file worktree-modified. Tương tự: `HEAD^` bị cmd.exe nuốt caret — dùng `HEAD~1`.
- Rule cũ vẫn binding: không bao giờ stage/commit các artifacts này trong integration commits; mọi integration commit phải freeze-check staged set đúng scoped files.

### KI-10 — Desk hygiene nhỏ trong FIX-01 flow (open, minor)

- Handoff record `handoff-eadffddf-bc93-4c0c-8e02-81e931f3ef7a` không có `outcome` populated.
- Lead dùng wording `handoff_ready` trong report trong khi durable reducer transition là `accepted` (đã tự correct).
- Không blocking; ghi nhận để kiểm tra handoff schema/semantics khi đụng vào desk tiếp theo.

### KI-11 — Câu hỏi mở: Researcher/continuity role (open, design question)

- Human đang cân nhắc một role theo dõi vấn đề, nhắc nhở team, giữ context. Research các repo: chưa thấy repo nào có `Researcher` là first-class SLP seat; gần nhất là research skill (paseo-factory), Peer disposition Scout, và supervision capture.
- Hướng hiện tại: không thêm core role vội. Durable tracking thuộc về desk/docs (file này); phần "nhắc nhở team" thuộc watcher redesign (KI-05); nếu volume research lớn, thí điểm Peer disposition `Scout` trước khi quyết định role mới.

## Watcher continuity requirement (design note — đã implement trong SLP-ATT-01, commit `53faa3b8`; inert trong production tới khi reload, xem KI-02)

Từ Human direction 2026-11-27. Watcher đúng thiết kế SLP phải:

1. **Không phải là issue database.** Durable tracking thuộc desk/docs (file này, incidents, capability gaps). Watcher là read-only, perishable, có thể bị compaction — nó không thể là system of record.
2. **Phải reconcile open issues.** Mỗi sweep đọc durable open incidents/capability gaps/known issues và đối chiếu với evidence hiện tại: issue nào còn open mà không có tiến triển là attention item (`stall` hoặc trigger riêng); issue nào đã resolve mà chưa đóng là hygiene signal.
3. **Classify semantic triggers**, không forward raw lifecycle events. Lifecycle chỉ là doorbell.
4. **Giữ context qua compaction bằng durable refs**, không bằng memory của chính nó. Cursor không được advance qua unread/failed evidence (đã có trong contract).
5. **Nhắc nhở team qua attention routing**: report/urgent đúng class, đúng recipient, với evidence quotes — không direct agents, không implement, không accept.

## Closed

### KI-03 — Dashboard truth bug (closed 2026-11-27)

- Defect gốc: `status()` chỉ trả `workspaces` khi có `workspaceId`/`workspaceCwd`; overview gọi `call({})` nên `enabledCount` luôn 0, mọi row fallback "Chưa bật"; label "Đang bật" map từ module registration thay vì enablement thật.
- Evidence đóng: SLP-UI-01 integrated commit `67ae5812f0e87ee35a1364be3220923a54afe33d` — `status()` enumerate real registry qua full cursor pagination của `workspaces.list`, honest failure thay false-empty, pill = `enabledCount > 0`, tách 3 concepts host/registry/selection. `verify:source` 483/483 tại thời điểm integrate.
- Caveat: live `workspaces.list()` runtime behavior mới được evidence qua types/SDK implementation; first production exercise của dashboard enumeration chưa verify qua UI thật (reload đã xong — xem KI-02 — nhưng chưa ai đối chiếu UI live).

### KI-02 — Production plugin chưa reload (closed 2026-11-27)

- Defect gốc: live room chạy plugin code cũ; mọi integration local (WIN-01/FIX-01/UI-01/ATT-01) inert trong production; digest phải tính tay.
- Evidence đóng: production reload đã execute 2026-11-27 (`paseo plugin reload slp-room`, Human-approved) — plugin `running` no error, 4/4 seats alive, desk ledger intact. Post-reload verification read-only qua Lead: **15 slp_* tools live** gồm `slp_snapshot_compute` + `slp_integration_attempt_record` (cả hai không tồn tại pre-reload); **live digest exercise PASS byte-exact** — tool reproduce `b951e8f8…`/1900 cho ATT-01 scope và tự sort code-unit bên trong bất kể input order (exact property đã cắn cả ba bên, exercised live và holding); zero errors trong mọi tool response post-reload.
- Caveat còn lại: sweep đầu tiên dưới contract mới chưa xảy ra (attention-sweep-state.json chưa tồn tại — expected); live sweep behavior được quan sát passive qua các batch tới. Desk read tools render terse qua client text-only ("Listed 5 assignments") — không phải defect mới, đúng gap đã biết trong hardening plan (SLP-06 desk-tool-model-visibility).
- Hand-rolled digest era kết thúc: candidate evidence từ nay phải đi qua `slp_snapshot_compute`.

### KI-05 — Watcher chưa là semantic attention classifier (closed 2026-11-27)

- Defect gốc: sweep payload không mang trigger catalog (binding text không có referent); không continuity machinery; không reconcile input; staleness không detectable.
- Evidence đóng: SLP-ATT-01 integrated commit `53faa3b8bc68355113b3b40139461424c55734d5` — `server/attention/triggers.ts` catalog 21 entries normalized từ design table inject vào mọi sweep payload; continuity echo durable per-workspace (`attention-sweep-state.json`) survive compaction, never advance qua malformed/failed/unread evidence; reconcile digest của durable open desk items inject vào sweep + watcher contract reconcile duty; noise semantics (fresh permission không bao giờ urgent nếu không có stall evidence); staleness contract `asOf` required key. `verify:source` 508/508 tại thời điểm integrate.
- Governance artifacts đi kèm: reopen protocol chạy end-to-end lần đầu (scope revision 10→13 paths, fixture-additive-only); digest-ordering interception — lesson: `stableStringify` sort object keys nhưng arrays giữ order, files array order là digest-binding.
- Honest boundary còn lại: watcher reconcile được **durable** open items; việc chuyển vấn đề nhắc-trong-conversation thành durable record vẫn là supervisor-lane practice (file này), không phải machinery.
- Caveat: sweep contract mới verified in-process; live sweep đầu tiên dưới contract mới chưa xảy ra tại thời điểm đóng — được quan sát passive, nếu live behavior lệch thiết kế sẽ mở KI mới.
