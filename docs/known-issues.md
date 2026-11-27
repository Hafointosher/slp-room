# Known issues — slp-room

Cập nhật: 2026-11-27, sau khi SLP-FIX-01 được Human accept.
Mục đích: một nơi duy nhất, durable, liệt kê các vấn đề đã biết để team không mất context qua compaction/handoff. Mỗi issue có trạng thái và remediation định hướng. Khi một issue đóng, chuyển xuống mục Closed với evidence thay vì xoá.

Trạng thái: `open` | `in-progress` | `blocked-external` | `closed`

## Open

### KI-01 — Stale merge-queue item của SLP-01 (blocked-external)

- `merge-queue-item-072f044f-6425-48cd-b253-a6c187697d9d` vẫn durable `queued`, lane `main`, position 1, `attemptIds: []`, dù integration SLP-01 đã hoàn tất ở commit `328a720da5e00c37a4e5f60df1e03548794902f5`.
- Root cause: thiếu agent-facing tool `slp_integration_attempt_record` (incident `incident-4adba686-cd86-4a0c-b7d9-b88f197ff183`).
- Trạng thái repair: tool đã implement trong SLP-FIX-01 và được Human accept. Nhưng production plugin chưa reload nên tool chưa tồn tại trong live room.
- Remediation: một operational step riêng, cần Human approval riêng: production plugin reload → dùng `slp_integration_attempt_record` qua controlled path để reconcile queue item. Không bao giờ reconcile bằng cách sửa tay ledger.

### KI-02 — Production plugin chưa reload (open)

- Live room đang chạy plugin code cũ. Mọi tool/fix đã integrate local (WIN-01, FIX-01) chưa có effect trong production.
- Hệ quả: live verification, dashboard behavior và live reconciliation đều phản ánh code cũ.
- Remediation: reload là operational step có Human approval riêng (`paseo plugin reload slp-room`, không reinstall). Có known hazard: reload có thể làm app webview đen — recovery đã ghi trong AGENTS.md.

### KI-03 — Dashboard truth bug: overview luôn có thể hiển thị sai (open)

- `server/plugin/rpc-handlers.ts` `status()` chỉ trả `workspaces` khi input có `workspaceId`/`workspaceCwd`; `client/overview-screen.tsx` gọi `call({})` nên `enabledCount` luôn 0 và mọi row fallback "Chưa bật".
- Kèm theo: label "Đang bật" map từ `activation.available` (chỉ nghĩa là module được register) — sai ngữ nghĩa.
- Remediation: assignment `SLP-UI-01` (dashboard truth repair) — đã được Human duyệt trong plan sequence sau FIX-01.

### KI-04 — Dashboard không tự cập nhật (open)

- `client/status-store.ts` TTL 15s chỉ được kiểm tra khi subscribe/invalidate; không có timer hay event-driven invalidation. Refresh phần lớn là manual. Timestamp "tải lúc …" tạo cảm giác dữ liệu current trong khi là snapshot cũ.
- `useWorkspaces()` là host session snapshot, không phải authoritative SLP room registry — cần tách host workspaces / known rooms / selected workspace.
- Remediation: trong `SLP-UI-01` hoặc `SLP-UX-02` tiếp theo.

### KI-05 — Watcher chưa là semantic attention classifier (open)

- `server/room/attention-service.ts` `formatSweepRequest` bảo "classify only the configured attention triggers" nhưng payload không inject trigger catalog (catalog thiết kế ở `slp-research/design/04-rules-and-protocol-templates.md` mục 3).
- Hệ quả quan sát được: output trigger là raw lifecycle event (`agent.turn.completed`) thay vì semantic trigger (`acceptance-gap`, `scope-drift`, `over-coordination`…); noise cao (routine permission mediation thành report); batch trộn stale/current state không có `asOf`/`supersededBy`; coverage/confidence/unknowns không tới được supervisor-facing batch; quote hay dựa vào agent self-report (`latest-compact`) thay vì primary evidence.
- Human direction 2026-11-27: Watcher phải theo dõi các vấn đề được đề cập trong cuộc trò truyện, take note, nhắc nhở team, không làm mất context. Đây là requirement chính thức cho watcher redesign — xem thêm mục "Watcher continuity requirement" bên dưới.
- Remediation: assignment `SLP-ATT-01` (watcher semantic classification repair) — trong plan sequence sau `SLP-UI-01`.

### KI-06 — CRLF/core.autocrlf digest portability (open, accepted v1 limitation)

- Working tree Windows là pure CRLF, git `core.autocrlf=true` normalize committed blobs sang LF. Snapshot digest theo working-tree bytes có nghĩa local trên máy này nhưng không portable qua line-ending conventions.
- Đã accept như Windows-first v1 limitation (incident `incident-81899833-3394-4420-9933-f07ff614f717`).
- Remediation (chưa schedule): quyết định canonical form cho digest (ví dụ normalize line endings trước khi hash, hoặc pin digest theo committed blob bytes) khi cần cross-machine evidence.

### KI-07 — Permission lease/provenance design chưa làm (open)

- Human đã xác nhận một bypass override trong session trước; thiết kế permission-mode lease + audit provenance đã được propose nhưng chưa implement. Capability gap `capability-gap-639de460…` (xem ledger cho full id).
- Remediation: chưa schedule; là một bounded assignment tương lai.

### KI-08 — Attention reliability: host-lane transient error (open, evidence accumulating)

- Đã quan sát một lần `[System Error] A foreground turn is already active` ở host lane của Supervisor. Được xử lý là transient host concurrency noise, không phải room-contract failure.
- Nếu tái diễn: promote thành attention-reliability workstream.

### KI-09 — Untracked operator artifacts trong working tree (open, standing caution)

- Pre-existing untracked: `.devin/skills/`, `.paseo-slp/`, `.playwright-mcp/`, `docs/superpowers/`, `{x` (zero-byte shell-redirection artifact).
- 2026-11-27: hai zero-byte artifacts mới `({id` và `Object.values(o` xuất hiện trong integration freeze-check của FIX-01 — cùng class shell-mangled inline `node -e` redirection; created trong window Supervisor verification. Đã approve xoá (zero-byte, không content loss).
- **Discipline mới, binding cho mọi room agent kể cả Supervisor: KHÔNG inline `node -e` trên host này — written script files only.** Inline node bị cmd quoting mangle, tạo redirection artifacts và có thể làm hỏng cả verification logic.
- Instrumentation lesson kèm theo: parse `git status --porcelain` KHÔNG `.trim()` output — trim làm mất leading status space của dòng đầu, tạo false-positive "staged" cho file worktree-modified.
- Rule cũ vẫn binding: không bao giờ stage/commit các artifacts này trong integration commits; mọi integration commit phải freeze-check staged set đúng scoped files.

### KI-10 — Desk hygiene nhỏ trong FIX-01 flow (open, minor)

- Handoff record `handoff-eadffddf-bc93-4c0c-8e02-81e931f3ef7a` không có `outcome` populated.
- Lead dùng wording `handoff_ready` trong report trong khi durable reducer transition là `accepted` (đã tự correct).
- Không blocking; ghi nhận để kiểm tra handoff schema/semantics khi đụng vào desk tiếp theo.

### KI-11 — Câu hỏi mở: Researcher/continuity role (open, design question)

- Human đang cân nhắc một role theo dõi vấn đề, nhắc nhở team, giữ context. Research các repo: chưa thấy repo nào có `Researcher` là first-class SLP seat; gần nhất là research skill (paseo-factory), Peer disposition Scout, và supervision capture.
- Hướng hiện tại: không thêm core role vội. Durable tracking thuộc về desk/docs (file này); phần "nhắc nhở team" thuộc watcher redesign (KI-05); nếu volume research lớn, thí điểm Peer disposition `Scout` trước khi quyết định role mới.

## Watcher continuity requirement (design note, input cho SLP-ATT-01)

Từ Human direction 2026-11-27. Watcher đúng thiết kế SLP phải:

1. **Không phải là issue database.** Durable tracking thuộc desk/docs (file này, incidents, capability gaps). Watcher là read-only, perishable, có thể bị compaction — nó không thể là system of record.
2. **Phải reconcile open issues.** Mỗi sweep đọc durable open incidents/capability gaps/known issues và đối chiếu với evidence hiện tại: issue nào còn open mà không có tiến triển là attention item (`stall` hoặc trigger riêng); issue nào đã resolve mà chưa đóng là hygiene signal.
3. **Classify semantic triggers**, không forward raw lifecycle events. Lifecycle chỉ là doorbell.
4. **Giữ context qua compaction bằng durable refs**, không bằng memory của chính nó. Cursor không được advance qua unread/failed evidence (đã có trong contract).
5. **Nhắc nhở team qua attention routing**: report/urgent đúng class, đúng recipient, với evidence quotes — không direct agents, không implement, không accept.

## Closed

_(Chưa có — các issue đóng sẽ được chuyển xuống đây kèm evidence thay vì xoá.)_
