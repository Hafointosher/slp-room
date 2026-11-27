# Known issues — slp-room

Cập nhật: 2026-11-27, sau khi SLP-ATT-01 integrated (commit `53faa3b8`).
Mục đích: một nơi duy nhất, durable, liệt kê các vấn đề đã biết để team không mất context qua compaction/handoff. Mỗi issue có trạng thái và remediation định hướng. Khi một issue đóng, chuyển xuống mục Closed với evidence thay vì xoá.

Trạng thái: `open` | `in-progress` | `blocked-external` | `closed`

## Open

### KI-01 — Stale merge-queue item của SLP-01 (blocked-external — DEFERRED by Human decision 2026-11-27)

- `merge-queue-item-072f044f-6425-48cd-b253-a6c187697d9d` vẫn durable `queued`, lane `main`, position 1, `attemptIds: []`, dù integration SLP-01 đã hoàn tất ở commit `328a720da5e00c37a4e5f60df1e03548794902f5`.
- Root cause: thiếu agent-facing tool `slp_integration_attempt_record` (incident `incident-4adba686-cd86-4a0c-b7d9-b88f197ff183`).
- Tool đã implement (SLP-FIX-01) và live post-reload — nhưng **interrogate panel 2026-11-27 (3 adversaries + supervisor independent rerun) chứng minh tooling hiện tại không thể reconcile một cách truthful**: record chỉ có thể là synthetic zero-duration attempt không link tới commit thật, không idempotency, không terminal guard, incident gốc không bao giờ đóng được. Đồng thời reconcile-now có **zero operational benefit**: queue item không block admissions và watcher reconcile digest không bao gồm merge queue. Chi tiết đầy đủ ở KI-12.
- **Human decision 2026-11-27: DEFER.** Không reconcile bằng tooling hiện tại. Path: SLP-FIX-02 semantic hardening (sau UX-02) → integrate → production reload → reconcile truthful qua hardened tooling (backfill với commitSha/timestamps thật) + đóng incident-4adba686 qua incident lifecycle tooling mới.
- Trong thời gian chờ: stale item ngồi đó là *desired truth* — UX-02 surface sẽ hiển thị nó đúng như vậy, không special-casing.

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

### KI-12 — Integration-attempt + incident semantics không đủ cho truthful reconciliation (open — blocks KI-01)

Phát hiện bởi interrogate panel 2026-11-27 (3 adversaries probe trên temp copies + Supervisor independent rerun xác nhận từng decision-critical finding). Đây là defect cluster của tooling sinh ra từ SLP-FIX-01 — spec lúc đó chưa anticipate reconciliation semantics.

**Verified findings (supervisor rerun, temp copy của live desk):**

1. **Không terminal guard, không idempotency:** sau khi queue item `completed`, duplicate `succeeded` vẫn accepted (attemptNumber 2); một record `running` sau đó cũng accepted — queue status literally regress về `running`. Rerun evidence: finalQueueStatus `"running"` sau chuỗi succeeded→succeeded→running.
2. **Schema không biểu diễn được backfill truthfully:** input chỉ có `queueItemId/status/gateEvidenceRefs/error`; `commitSha/startedAt/finishedAt` bị reject (strict schema). Store stamp `startedAt == finishedAt` = thời điểm ghi — zero-duration synthetic attempt ~1090 phút sau integration commit thật. `assignment.updatedAt` bị overwrite, mất timestamp gốc của transition integrated (`2026-11-26T18:38:51.740Z`).
3. **Committed-but-error ambiguity:** event committed durable trước khi response; error return không có nghĩa là chưa commit. Blind retry sau error → đúng là duplicate của finding 1. Append-only ledger không có retraction event → false history là vĩnh viễn.
4. **Không tồn tại incident lifecycle:** `recordIncident` hard-code `state:"open"`; không có event type transition nào. Incident `incident-4adba686` (document đúng defect KI-01) không bao giờ đóng được và surface trong watcher reconcile digest mãi.
5. **`integrationAttempts` invisible trong production merge-queue RPC/UI** — strict adapter schema (`server/plugin/merge-adapter.ts`, `shared/rpc.ts`) không expose attempts/evidence.
6. **Watcher reconcile digest không bao gồm merge queue** — chỉ incidents + capabilityGaps. Hệ quả tích cực ngắn hạn: stale item không tạo noise. Design question cho FIX-02: digest *nên* bao gồm queue staleness không?

**Remediation: SLP-FIX-02** (shaping; sau UX-02). Binding truth requirements cho shaper — design space để mở:

- `completed` phải terminal: không attempt mới, không regression. Semantics của `failed` (retryable hay không) là design question phải quyết explicit và pin bằng tests.
- Phải biểu diễn được truthful backfill: schema extension (commitSha/startedAt/finishedAt optional) hoặc dedicated reconciliation/attestation event type — record phải structurally link integration commit thật, không overwrite original timestamps.
- Idempotency: duplicate submission phải reject được (client-supplied key hoặc content dedup — design space).
- Committed-or-error linearization: response phải phản ánh đúng commit state — loại bỏ ambiguity hoàn toàn.
- Incident lifecycle: transitions + tool; closure của incident-4adba686 trở nên khả thi.
- RPC/UI exposure của integrationAttempts (có thể descope trong shaping nếu blowout).
- Open design question: watcher reconcile digest có nên bao gồm merge-queue staleness.

**Endgame sau FIX-02 integrate + reload:** reconcile KI-01 truthful (backfill commitSha `328a720da5e00c37a4e5f60df1e03548794902f5` + timestamps thật) và đóng incident-4adba686 — ledger truth restored đúng nghĩa, không phải synthetic attestation.

### KI-13 — Devin CLI MCP client misreports tool-not-found là connection failure (open, external-runtime defect — không fix được từ room)

- **Evidence chain 2026-11-27 (Supervisor điều tra từ logs):** cả peer lẫn supervisor đều nhận `"Failed to connect to MCP server 'paseo'"` trong cùng window — peer report fallback sang direct ledger reads, watcher surface như `dependency-request` report. Ground truth từ `AppData/Roaming/devin/cli/logs/`: **zero transport-level failure cho paseo trong toàn bộ logs hôm nay**. Thực tế là `-32602: Tool not found` — peer gọi `slp_assignment_read` (không tồn tại; chỉ có `slp_assignment_list`), supervisor gọi `get_agent` (không tồn tại; đúng là `get_agent_status`).
- **Provenance correction (Lead tự nhận, ownership đúng):** first link của phantom cascade là *Lead* — dispatch instruction của Lead bảo peer "read it from the desk (slp_assignment_read)", confabulated tool name. Peer execute wrong instruction faithfully; fallback discipline của peer vẫn exemplary. Lesson mở rộng: cả ba seats đều đã từng assume tool names from memory thay vì live inventory — KI-13 là shared failure mode, không phải peer-specific.
- **Defect chain trong CLI runtime:** MCP client nhận application-level error (-32602, chứng minh connection khỏe vì server ĐÃ trả lời) → retry logic vẫn "retrying with fresh connection" → cùng error → surface cho agent là "Failed to connect to MCP server" — false diagnosis. Cả hai seats đều tin là connectivity issue và hành xử theo thông tin sai (peer fallback — discipline đúng dưới thông tin sai; supervisor retry với tool name đúng và "confirm" transient flake — confirmation bias hoàn chỉnh).
- **Không fix được từ room** — đây là defect của devin CLI runtime (closed-source). Có thể report upstream qua `/bug`.
- **Room-level mitigations (binding cho mọi seat kể cả Supervisor):** (1) "Failed to connect to MCP server" là *claim*, không phải fact — verify tool name against inventory trước khi tin connectivity diagnosis; (2) ground truth nằm ở `%USERPROFILE%\AppData\Roaming\devin\cli\logs\devin_*.log` — WARN lines có error thật; (3) watcher/mediation nên treat "MCP connection failing" reports là unverified cho tới khi có log evidence; (4) **truncation is not absence** — peer trong UX-02 misread truncated `mcp_list_tools` output là "tool không tồn tại trên paseo" trong khi `slp_assignment_list` vẫn live; inventory overflow truncation là normal, absence claim cần positive evidence (call thử hoặc full untruncated list), không phải silence trong truncated output.
- **Infra incident kèm (2026-11-27):** hermes MCP server outage — bilateral confirmed từ cả Lead lẫn peer seat. Không ảnh hưởng desk surface trên paseo. Nếu kéo dài: investigate như infra incident riêng.
- **Hygiene repair đã làm (2026-11-27, supervisor lane):** register + hardening plan đã redact operator machine paths sang `%USERPROFILE%` — hygiene contract `no tracked file leaks operator machine paths` green trở lại (3/3). Root cause breakage: register commits sau ATT-01 baseline đưa docs chứa operator paths vào tracked tree. **Forward discipline cho mọi seat: không bao giờ viết literal operator profile path vào file sẽ tracked — dùng `%USERPROFILE%` hoặc relative forms ngay từ đầu.**
- **Real gap được expose:** peer cần read single-assignment detail mà tool surface không cung cấp (`slp_assignment_list` render terse) — evidence strengthening SLP-06 priority. Agent hallucinate tool name một phần vì surface thiếu primitive mà expectation cho rằng phải có.
- **Ambient noise phát hiện kèm (không phải bugs mới):** notion-mcp-server OAuth retry loop (~1838 transport warnings/ngày across processes — user có thể tắt hoặc complete OAuth); daemon `workspace-git-service` gh api graphql fail định kỳ cho hzca/slp-room dù gh chạy tốt interactively — daemon truncate error message ở ~1KB nên root cause không observable từ log (observability gap của paseo daemon, không phải room); stale e2e-fixture workspace vẫn registered trong daemon làm git watcher canary fail mỗi ~5 phút.

### KI-14 — Message delivery interrupt in-flight turns + "user interrupt" misattribution (open, platform-layer defect — Human xác nhận không hề ngắt)

- **Evidence chain 2026-11-27 (Supervisor điều tra từ logs sau khi Human phủ nhận interrupt):** trong supervisor process log, cancel tokens fired tại **12:58:18.058638Z** — cùng millisecond với attention batch `flushedAt` 12:58:18.058Z, 8ms trước message injection; và **13:00:36.529Z** — khớp arrival của user message. Lần thứ ba lúc **13:08:12** — user message "kết luận" hủy một KI-13 edit đang làm dở (phải redo). Human xác nhận không hề thực hiện interrupt action nào trong suốt quá trình.
- **Operational fact đã prove:** cả automation messages (attention batch qua plugin SDK `agents.ref(id).send()`) lẫn user-typed messages đều **hủy in-flight tool calls của running devin agent**. In-flight work bị destroy giữa chừng — hai lần trong một giờ chỉ riêng supervisor seat.
- **Misattribution layer:** devin CLI surface externally-triggered cancels là `"Canceled due to user interrupt"` — cùng misleading-surfacing family với KI-13 nhưng defect riêng: không phải user action, là delivery-triggered.
- **Hệ quả nghiêm trọng cho room:** attention system — thứ được thiết kế để *inform* supervisor — đang *destroy* in-flight supervisor work mỗi khi batch flush trùng lúc supervisor đang chạy. Và user messages giết công việc đang làm mà user không hề biết hay chủ đích.
- **Integrity hazard kèm theo:** tool calls bị cancel giữa chừng có outcome unknown — cùng committed-or-error ambiguity class của KI-12 nhưng ở tầng runtime. Non-idempotent operations (desk writes) bị cancel mid-flight cần post-facto verification, không bao giờ assume cả hai hướng.
- **Mechanism chưa resolve (câu hỏi cho upstream paseo):** `send_agent_prompt` MCP path document queue là default cho agent-to-agent messages, nhưng plugin SDK `.send()` và app-composer user messages không có documented semantics — evidence cho thấy cả hai đều interrupt. Chưa xác định đây là design hay defect; có thể liên quan ACP constraint (session/prompt không overlap được, cancel+reprompt là cách duy nhất deliver cho busy agent nếu daemon không hold).
- **Refined hypothesis (2026-11-27, natural experiment):** agent-to-agent messages qua `send_agent_prompt` path CHƯA BAO GIỜ interrupt supervisor mid-turn — mọi Lead reports đều arrive between turns đúng queue semantics. Chỉ plugin SDK `.send()` (attention batches) và user composer messages interrupt. Clean split gợi ý queue machinery tồn tại và hoạt động đúng ở MCP/RPC path nhưng hai paths kia không đi qua nó — strengthen khả năng đây là platform defect fixable được (route automation/user deliveries qua cùng queue path), không phải ACP constraint bất khả kháng.
- **Room-level mitigations (binding):** (1) sau bất kỳ interrupt nào, re-issue công việc bị cancel — không assume đã xong, không assume chưa xong, verify; (2) treat `[Response interrupted]` / `"Canceled due to user interrupt"` là delivery-triggered mặc định, không phải Human intent — hỏi Human nếu cần biết ý định; (3) Human nên biết: gửi message khi agent đang mid-turn sẽ giết in-flight work — nếu không muốn interrupt, chờ turn end.

### KI-15 — Permission notification tới Lead thất lạc isolated (open, notification-delivery reliability — CORRECTED 2026-11-27)

- **Incident 2026-11-27 (Human phát hiện bằng mắt):** peer block **15+ phút** trên permission `d99c9d54` (`slp_snapshot_compute` — doctrine-mandated evidence tool) vì Lead không hề biết permission tồn tại. Chỉ unblock khi Supervisor alert thủ công.
- **CORRECTED root cause (Lead bilateral evidence, same day):** phân tích ban đầu "không tồn tại notification path" là **SAI**. Lead đã mediate **17 permission requests trong cùng assignment** — mỗi cái đều arrived as permission-required notification **within seconds**. Notification path TỒN TẠI ở platform layer (paseo routes child permission tới parent agent qua `paseo.parent-agent-id`) — không nằm trong plugin wiring nên source analysis của Supervisor miss nó. `d99c9d54` là **isolated delivery failure**: không notification dạng nào tới Lead, trong khi `respond_to_permission` vẫn accept response — permission pipeline khỏe, chỉ notification delivery hỏng cho instance này. Attempt trước đó (e99d8db1) vẫn notify bình thường.
- **Epistemic lesson (binding):** absence trong một layer's source ≠ absence trong system. Source analysis của Supervisor đúng ở plugin layer nhưng kết luận system-level sai — empirical evidence của operator (17 mediations) phải override inference từ single-layer reading. Phương pháp đúng lẽ ra là hỏi Lead trước khi kết luận mechanism.
- **Hypothesis cần test (chưa confirmed):** notification loss tương tác với KI-14 interrupt semantics — `send_agent_prompt` docs: "A steer the recipient has not read is lost if its turn stops or is interrupted, along with the messages it carried". Nếu permission notification arrive khi Lead mid-turn và delivery/interrupt dynamics làm mất nó, thì KI-14 không chỉ destroy in-flight work mà còn **lose messages entirely** — nghiêm trọng hơn đánh giá ban đầu. Cần correlate notification-loss instances với Lead turn state tại thời điểm đó (chưa làm).
- **ATT-01 interaction vẫn đúng nhưng giảm weight:** noise semantics demote fresh permissions là thiết kế đúng VÌ platform notification path tồn tại — giờ assumption đó đã confirmed là mechanism thật (17/18 thành công). Nhưng isolated failure cho thấy không có redundant/backup path: một notification thất lạc = peer chết đứng vô hạn.
- **Remediation direction (cập nhật):** redundancy, không phải creation — plugin `agent.permission.before` hook có thể làm backup notification path (direct plugin→Lead message) cho trường hợp platform delivery thất lạc. Cost nhỏ, value là redundancy cho mediation-critical events. Cần investigate thêm root cause của delivery failure trước khi quyết định build — nếu là KI-14 interaction thì fix đúng chỗ là platform.
- **Tạm thời cho Human (vẫn đúng):** thấy peer block permission quá ~1 phút mà Lead im — bấm Allow trực tiếp trong UI là legitimate, hoặc ping Supervisor.
- **Operational state 2026-11-27 (Human decision):** peer switched sang **bypass mode tạm thời** sau khi permission thứ hai (shell ledger-read) ngồi unmediated **17m45s** — instance thứ hai trong ngày, làm pattern "isolated" trở nên nghi vấn. Mediation suspended ⇒ supervision discipline chuyển sang post-hoc verification qua snapshot/candidate evidence chain. Lead đã được thông báo và được hỏi confirm occurrence count. Cần revert về accept-edits khi notification reliability được giải quyết.
- **Verification-gate discipline (binding cho mọi seat, từ UX-02 false-evidence incident 2026-11-27):** (1) **Piped exit-code masking** — `cmd | grep`/`cmd | head` exit code là của filter cuối pipe, KHÔNG phải của gate. `npm run typecheck | grep foo` exit 0 kể cả khi typecheck exit 2. Trap này đã cắn cả peer lẫn supervisor trong cùng session và là mechanism thật đằng sau false evidence claim "typecheck exit 0" của candidate-c3592cab — peer không fabricate, nó đọc sai exit code. Verification gates phải chạy UNPIPED, hoặc capture exit code riêng (`cmd; echo EXIT=$?` trên cmd.exe / pipefail trên bash). (2) **Re-run sau final edits** — evidence phải phản ánh tree cuối cùng, không phải tree của một iteration trước. (3) **Runtime green ≠ typecheck green** — `node --test` strip-types không bao giờ typecheck; hai gates độc lập, phải chạy và report cả hai riêng. Đây là assignment thứ hai liên tiếp (ATT-01, UX-02) có registered evidence false dưới independent reproduction — recurring silent-validation pattern; dispatch instructions nên embed discipline này thay vì rely on kinh nghiệm seat.
- **Owner-identity validation gap (SLP-06-adjacent, từ cùng incident):** assignment creation bind Paseo agent id thay vì desk seat id — silently unresolvable owner, chỉ surface khi peer register candidate bị reject. Desk validation nên reject owner identity không resolve được ngay creation time thay vì accept silently. Lead fixed bằng assignment_update; candidate cho validation hardening.
- **Regression boundary xác nhận (Lead full accounting, same day):** **17/17 permission notifications delivered** trước và kể cả `dbd78a40` (ls of devin CLI logs) — sau đó **0/2** (d99c9d54, ledger-read shell). Ranh giới rõ ràng trong cùng một assignment: có cái gì đó thay đổi mid-assignment trong delivery path, không phải random loss. **Asymmetry clue quan trọng nhất:** peer's implementation-complete finished notification vẫn arrive bình thường trong khi permission-required notifications fail — cùng recipient, delivery substrate chung hoạt động, chỉ permission-required subtype hỏng. Gợi ý type-specific routing: permission notifications có thể delivered với urgency/steer semantics khác completion notifications (time-critical nên có thể steer/interrupt-type), do đó subject to "steer lost if turn interrupted" rule còn completion notifications (queued) thì không — khớp với KI-14 interaction hypothesis. Lead correlation note: failure window bracket peer's MCP-tooling confusion phase (hermes probes, CLI exploration). Root cause unresolved — câu hỏi upstream paseo: permission-required notification được deliver bằng semantics nào, và có re-delivery/durability không.

### KI-16 cluster — Interrogate findings 2026-11-27 (open, tất cả verified bằng independent rerun trên production code paths)

Multi-agent adversarial review (3 seats, pstack interrogate) của thesis Windows-first viability. Method discipline: findings chỉ survive khi prove bằng run; supervisor rerun độc lập các load-bearing probes. Evidence bundle: `%TEMP%\slpaudit\` probe scripts. Full synthesis: `docs/assessments/2026-11-27-windows-first-viability.md`.

**(a) Critical active defects — contradict Windows-perfect thesis trực tiếp:**

- **KI-16a — FALSE-GREEN merge gates (critical, VERIFIED rerun):** `server/integration/gate-runner.ts` dùng `powershell.exe -Command <command>` làm default shell trên win32. PowerShell 5.1 semantics: exit 0 khi statement cuối là PowerShell command thành công — `npm test; echo done` report **green khi tests fail** (native exit thật 7). Rerun output: `native fail then echo → outcome=green exitCode=0`. Hệ quả: merge queue trusting gate evidence sẽ merge broken code; recorded gate evidence bị falsify (exit collapse 7→1). Cùng root class với pipe-masking incident — **Windows shell exit-code semantics là trap family lớn nhất của room**. Fix pattern đã proven: append `; exit $LASTEXITCODE` propagate đúng (`exit=7`). pwsh 7 cùng defect — không fix bằng đổi shell.
- **KI-16b — Desk-identity split bricking qua 8.3 aliasing (critical, VERIFIED rerun):** `server/util/paths.ts` canonicalize = resolve+lowercase+NFC, KHÔNG realpathSync — trong khi attention-bridge canonicalize bằng realpathSync.native. Split brain: một physical workspace (vd bất kỳ temp-rooted nào — `%TEMP%` mặc định 8.3-aliased) tạo **hai DeskStore instances** qua chính production wiring (`initializeEnabledWorkspace` + attention pump), bypass single-open guard. Write cả hai phía → sequence/hash corrupt → `SLP_DESK_CORRUPT_EVENT_LOG` refuse to open — desk permanently bricked, không repair tool. Verified end-to-end qua real DeskRuntime wiring. Fix direction: một canonicalization point (realpathSync.native + case) tại mọi store key computation — `desk/store.ts storeKeyFor`, `room/store.ts`, `room-runtime.ts runtimeKey` — không chỉ bridge.
- **KI-16c — cmd gate quoting corruption:** `cmd.exe /d /s /c <command>` single argv element không verbatim-quoting machinery — commands quote paths-with-spaces bị mangle. Correct implementation đã tồn tại trong repo (`scripts/paseo-cli.mjs buildWindowsCmdBatchCommand`, `server/util/executable.ts`) nhưng là **dead code không wired vào gate-runner**.
- **KI-16d — argv gates invoking .cmd shims fail outright:** spawn shell:false không resolve npm/npx/pnpm/yarn (.cmd shims) trên win32 → `spawn npm ENOENT` indistinguishable từ infra failure. Latent posix-shaped contract.

**(b) Structural — severity depends on threat model:**

- **KI-16e — Ledger forgeable undetectably bởi chính governed seats (structural):** ba facts compose: (i) hash chain unkeyed sha256 — checksum không phải MAC, ai write được file recompute được chain; (ii) reducer replay path **zero transition validation** (verified: 378 lines, không reference ASSIGNMENT_TRANSITIONS — API guard nhưng replay blind); (iii) desk nằm trong seat-writable workspace, không isolation boundary. Probe: forged ledger với assignment open→integrated không candidate/verdict được store accept. **Binding chỉ khi threat model là adversarial seats** — với honest-but-confused seats (agents tự vận hành), tool layer mostly guards correctly. Forgery-resistance là structural redesign (desk ngoài seat-writable storage hoặc daemon-held signing keys), không incremental.
- **KI-16f — Cross-process concurrent corruption, no repair:** single-writer guard in-process only, zero flock/lockfile (verified grep). Hai processes append concurrently → corrupt → fail-closed nhưng **không có repair tool** — manual surgery. Arguably incremental fix (lockfile + repair tool).
- **KI-16g — Reviewer role vaporware (structural cho independent-review design):** reviewer không nằm trong `SLP_ROLES` array → không provider nào tồn tại → không code path nào spawn được. Metadata key `reviewerForCandidateId` read trong actors.ts nhưng written nowhere. Giải thích production ledger: **0 reviews trên 6 accept verdicts** — topology không thể, không phải seats lười. Nếu independent review là giá trị thật của SLP design thì đây là missing pillar, không phải bug.
- **KI-16h — Evidence layer accepts zero-verification attestation:** probe accepted — bogus unresolvable owner, candidate zero evidence refs, fabricated commit SHA (40 zeros), nonexistent worktree, lead accept với zero reviews, enqueue thành công. Machinery invariants (self-review forbidden, exact-revision binding, stale rejection) real và tested — nhưng inputs là unverified attestation. Command/test evidence refs là free-text self-reported, không artifact binding.

**(c) Operational/infrastructure:**

- **KI-16i — Attention bridge lossy:** single transient room-lookup failure → doorbell dropped permanently (no retry/dead-letter — verified source: zero retry logic, unroutable-drop path exists). State keyed by cwd không phải workspace id → cross-workspace leakage khi share cwd. Delivery qua plugin SDK `.send()` — lossy+disruptive channel theo KI-14. SLP-02/SLP-03 hardening plan đã describe fixes này nhưng chưa implement.
- **KI-16j — Authority periphery gaps:** observe-only watcher write được incidents/capability-gaps (generic mutation() không requireTrustedRole); untrusted agent write incidents recorded as pseudo-privileged `system` actor; zero dedup — 3 identical-fingerprint incidents accepted. Core mutations guarded correctly — gaps ở periphery.
- **KI-16k — Test distribution inverted + zero real-shell coverage (root cause class):** desk core invariants 27/514 tests (5%); attention 129, plugin 103. Zero cross-process/crash-mid-write/transient-lookup tests — đúng các defect classes hiện hữu. **Mọi gate-runner test dùng FakeProcessRunner** — test evidence shape không test execution, đây là lý do suite green trong khi 16a-d active. Tautological test exists (roles.test.ts deep-equal constant against same-file literal; capability flags zero production references).

**Positive evidence interrogate xác nhận (không phải absence-of-failure):** in-process serialization real (promise-tail queue, canonical single-open); fail-closed corruption với quarantine forensics; write-ordering đúng (fsync events trước atomic ledger); snapshot-compute genuine path confinement; tree-kill Windows hoạt động thật; integration-git-runner argv-only never-pushes; staleness/invalidation cascades real và tested.

**Implication cho FIX-02 shaping:** semantic hardening scope phải mở rộng — gate exit-code semantics (16a) + canonicalization unification (16b) là falsify-evidence-foundation, priority trên cùng; 16f/16h/16i/16j theo sau; 16e/16g là design decisions cần Human direction (threat model + independent-review commitment), không phải implementation.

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
