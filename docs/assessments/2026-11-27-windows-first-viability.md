# Windows-first SLP viability assessment — 2026-11-27

Strategic baseline từ multi-agent interrogate (3 adversarial seats, pstack) trả lời câu hỏi của Human: với mục tiêu Windows-perfect SLP operation đúng thiết kế và tối ưu Paseo Windows — ta đang ở đâu, repo có khả thi không, tiềm năng đạt parity với các implementations macos/linux-first ra sao.

Method: adversaries attack thesis bằng run-proven findings; supervisor rerun độc lập mọi load-bearing claims. Defect chi tiết và evidence: `docs/known-issues.md` KI-16 cluster. Document này là strategic frame, không phải defect list.

## 1. Premise correction — frame "parity" là false frame

**SLP không phải standardized protocol.** Nó là personal doctrine (Supervisor–Lead–Peer) — tác giả gốc tự mô tả "opinionated, phù hợp bài toán của tôi, có thể không hợp với bạn" (`slp-research/articles/agent-orchestration-multi-agent-slp.md`). Không tồn tại canonical upstream hay reference implementation như MCP/ACP.

Landscape thực tế (verified):

- **`duongvm57/paseo-slp-plugin`** — reference gần nhất trong Paseo ecosystem: engineering substance tốt nhưng POSIX-only by design ("Windows is not supported"; unix-socket transport là typed CAPABILITY_GAP chứ không fake adapter). Single-author (325/340 contributions), 16 stars, vài chục installs, đang chase Paseo 0.15.2 trong khi current đã 0.18. Đây là *semantic blueprint* — không phải implementation target.
- **`daymanondev/paseo-factory`** — breadth nhất về factory/verification machinery.
- **`linhlban150612/epistex`** — Paseo 0.17 integration pattern tốt nhất, intentionally không có desk/watcher.
- **Maestro/Herdr** — phổ biến hơn (238 stars) nhưng khác control plane (Herdr panes, không phải Paseo), đang *de-emphasize* SLP (off-by-default, đã xóa Supervisor seat).
- **Repo này là greenfield** — `slp-research/design/00-readme.md`: "không repo nào đủ điều kiện… phải build slp-room mới và port ý tưởng chọn lọc". Multi-repo synthesis: desk semantics từ duong, integration pattern từ epistex, gate/Windows lessons từ paseo-factory, watcher từ webplode.

Các hệ không thống nhất cả role topology (slp-room: 4 roles × 4 families với first-class watcher; duong: 3 roles × 6 families không watcher). **Không có single parity target** — "parity in what" là câu hỏi phải trả lời theo capability matrix, không phải implementation copying.

**Frame đúng: selective capability parity + Windows-first leadership.** Trong niche Paseo/Windows, repo này không chase ai — occupy uncontested territory. POSIX implementations explicitly không giải Windows.

## 2. Vị trí hiện tại — hai mặt đều verified

**Mặt mạnh (positive evidence, không phải absence-of-failure):**

- Evidence era machinery thật và vừa exercise production: trilateral byte-exact digest (peer/Lead/supervisor ba independent computations), snapshot-compute genuine path confinement, staleness/invalidation cascades real.
- Durability foundations đúng: fail-closed corruption + quarantine forensics, write-ordering đúng (fsync events trước atomic ledger), in-process serialization real.
- Windows process management hoạt động thật: tree-kill reaps grandchildren qua taskkill /T.
- Live room vận hành supervision thật: 2 false-evidence incidents đều bị intercept bởi independent verification — doctrine hoạt động đúng thiết kế dưới stress thật.
- Defect register honest — adversary ghi nhận là điểm mạnh hiếm có; integration machinery (FIX-01) vừa có first honest run end-to-end.

**Mặt khuyết — Windows-perfect thesis chưa được support (tất cả KI-16, verified):**

- 4 critical active defects trên default production paths: false-green merge gates (PowerShell exit semantics), desk-identity split bricking (8.3 aliasing), cmd gate quoting corruption, argv .cmd failure.
- Structural concerns threat-model-dependent: ledger forgeable bởi governed seats, cross-process corruption không repair, reviewer role vaporware, evidence layer unverified attestation.
- Root cause xuyên suốt: zero real-shell test coverage — suite green test evidence shape, không test execution.

## 3. Viability verdict — CÓ, với threat model rõ ràng

Verdict phân nhánh theo threat model:

- **Adversarial seats** (peers có thể malicious): structurally flawed — ledger forgery resistance đòi isolation boundary redesign.
- **Honest-but-confused seats** (agents do operator tự vận hành — realistic model hiện tại): **sound-with-repairable-defects**. Tool layer guards mostly correctly; defects còn lại đều incremental repairs, không phải architecture rewrite.

Quyết định threat model là Human direction, ảnh hưởng roadmap:
- Nếu honest-but-confused là đủ: skip forgery-resistance, tập trung KI-16a-d/f/h/i/j — months-scale incremental program.
- Nếu adversarial seats là tương lai thật (peers từ sources không control hoàn toàn): forgery-resistance là structural workstream riêng, thiết kế sớm nhưng implement có thể sau.

## 4. Platform bet — qualified yes, cần architectural hedge

Evidence for: Paseo cross-platform thật (Windows x64/ARM64 first-class packaging), plugin-attached agent tools xóa POSIX transport blocker lớn nhất, 25.9k stars, release velocity cao, plugin registry 676+ plugins đang grow, local-first positioning match trust model của room.

Evidence for caution: single-maintainer dominance (5458 vs 35 contributions của người kế), plugin API trẻ và breaking (0.18 vừa release, repo pin `>=0.17.4 <0.18`), 2260 open issues, registry review chỉ static không execute code, install counts modest.

**Implication kiến trúc binding:** giữ desk/room/evidence domain logic sau adapter boundary — migration path phải tồn tại nếu platform bet xấu đi. Không hard-code domain concepts vào Paseo API shapes.

## 5. Roadmap — thứ tự theo severity và dependency

1. **Falsify-evidence-foundation trước** (gộp vào SLP-FIX-02 shaping): KI-16a gate exit-code semantics + KI-16b canonicalization unification — vì chúng falsify chính evidence foundation room dựa vào. Kèm KI-16c/d wire dead machinery.
2. **Durability operability**: KI-16f lockfile + repair tool; real-shell test coverage (16k) — close root cause class.
3. **Evidence integrity hardening**: KI-16h verification-at-input (owner resolvability, commit SHA existence, evidence artifact binding) + 16j authority periphery + 16i attention reliability.
4. **Design decisions cần Human direction** (không phải implementation): threat model (16e) và independent-review commitment (16g).
5. **Portability without regression**: macOS/Linux validation có thể là goal sau, nhưng không bằng cách copy POSIX-only transport architecture.

Success metric thay cho "parity": capability matrix — durable desk model, authority enforcement, exact candidate identity, watcher reliability, merge queue/gate evidence correctness, provider isolation, activation honesty, Windows correctness, provider breadth, distribution story, live dogfood reliability — mỗi row benchmarked against một reference cụ thể.

## 6. Interrogate meta-lesson

Method itself validated: findings survived chỉ khi run-proven, supervisor independent rerun bắt được precision refinements (reducer blind confirm, reviewer wiring confirm). Cost: 3 background seats một phiên. Value: defect map months-scale được survey trong một phiên, trước khi production đau. Pattern này nên là định kỳ — sau mỗi milestone lớn, một adversarial sweep.
