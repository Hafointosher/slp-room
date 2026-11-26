# Plan: activation contract v2 và setup hardening cho slp-room

## Thay đổi tổng thể

Sau khi hoàn thành, `slp-room` có:

1. Apply ordering an toàn. Không mutation nào xảy ra khi plan có conflict hoặc validation error.
2. Activation contract v2. Server enforce selective consent, bind apply vào exact reviewed plan bằng canonical hash, output typed thay vì `z.record`.
3. UI activation có selective consent thật, khớp server contract.
4. Repo hygiene sạch. Không còn probe artifact có đường dẫn máy thật được track, có hygiene test ngăn regression.
5. Package metadata đúng và có shape test.
6. Verification wiring qua npm scripts: `doctor`, `verify:source`, `smoke`, `verify:live`.
7. README tiếng Việt mô tả write boundary, lifecycle, auth model, verification và vùng chưa prove.
8. Acceptance script one-command chạy trên isolated Paseo harness.

Quyết định của operator đã chốt:

- Giữ all-16 provider làm mặc định. Không có PR giảm activation scope.
- Selective consent đầy đủ trong UI và server.
- Auth sharing bị defer vô thời hạn. Giữ `per-role-login`.

## Dependency graph

```text
trunk
├── PR-1 hygiene                    (independent)
├── PR-2 packaging metadata         (independent)
├── PR-3 apply ordering             (independent, server-only)
│     └── PR-4 contract v2          (depends PR-3, REVIEW-GATED UI)
│           ├── PR-6 docs           (depends PR-4, PR-5)
│           └── PR-7 acceptance     (depends PR-4, PR-5)
├── PR-5 verification wiring        (independent)
└── PR-8 ownership marker hardening (independent, optional, prototype-gated)
```

PR-1, PR-2, PR-3, PR-5, PR-8 branch trực tiếp từ trunk và land theo thứ tự bất kỳ. PR-4 branch từ trunk sau khi PR-3 land. PR-6 và PR-7 sau khi PR-4 và PR-5 land.

## File ownership theo PR

| PR | Files được phép chạm |
| --- | --- |
| PR-1 | `.gitignore`, `roomprobe2.err`, `roomprobe2.json`, `smoke-output.json`, test fixtures có machine path, `tests/hygiene/repo-hygiene.test.ts` |
| PR-2 | `package.json`, `tests/hygiene/package-shape.test.ts` |
| PR-3 | `server/plugin/activation-module.ts`, `tests/plugin/activation-module.test.ts` |
| PR-4 | `shared/rpc.ts`, `server/plugin/activation-module.ts`, `server/activation/config-activation.ts`, `client/activation-screen.tsx`, `client/view-model.ts`, `tests/plugin/activation-module.test.ts`, `tests/activation/config-activation.test.ts`, `tests/shared/rpc.test.ts` |
| PR-5 | `package.json`, `scripts/doctor.mjs`, `scripts/isolated-paseo.mjs` (chỉ nếu cần flag mới), `AGENTS.md` |
| PR-6 | `README.md`, `docs/*.md` |
| PR-7 | `scripts/acceptance.mjs`, `docs/acceptance.md`, `package.json` |
| PR-8 | `server/provider/catalog.ts`, `server/activation/config-activation.ts`, `tests/activation/config-activation.test.ts` |

Overlap duy nhất là PR-4 và PR-8 cùng chạm `config-activation.ts`. Nếu cả hai cùng mở, PR-8 land trước hoặc rebase sau PR-4.

---

## PR-1: repo hygiene

**Một thay đổi:** repo không còn track generated probe output và machine-specific path, có test ngăn regression.

### Checkboxes

- [ ] Depends on: không gì.
- [ ] Xóa `roomprobe2.err`, `roomprobe2.json`, `smoke-output.json` khỏi git index (`git rm --cached`), giữ file local nếu operator còn cần.
- [ ] Thêm ignore patterns cho `roomprobe*`, `smoke-output*.json`, `*.err` vào `.gitignore` trừ khi file là source intentionally.
- [ ] Scan toàn repo bằng `git grep` cho `Hafo Creative`, `HAFOCR~1`, `C:\\Users\\Hafo`. Đổi fixture/test sang `C:\Users\Test User` hoặc path tương đối. Không đổi `AGENTS.md` vì file đó là machine-specific runbook intentionally.
- [ ] Viết `tests/hygiene/repo-hygiene.test.ts`: đọc `git ls-files`, fail khi một tracked file (trừ allowlist `AGENTS.md`, `docs/plans/**`) chứa `Hafo Creative`, `HAFOCR~1`, hoặc tên file private-state (`auth.json`, `daemon-keypair.json`, `push-tokens.json`).
- [ ] **Result you see:** `git ls-files` không còn probe artifact, hygiene test pass.

### Verification

- [ ] Unit: `npm test` pass, bao gồm hygiene test mới.
- [ ] Live: clone lại repo sang thư mục temp, `npm test` pass trong clone sạch (chứng minh không có hidden dependency vào file vừa untrack). Xóa temp clone sau khi xong.
- [ ] Perf: n/a, không chạm hot path.

---

## PR-2: packaging metadata

**Một thay đổi:** `package.json` mô tả đúng artifact và dependency thật, có shape test.

### Checkboxes

- [ ] Depends on: không gì.
- [ ] Quyết định `main`: hoặc xóa field nếu package không phải library (plugin được Paseo load qua manifest), hoặc trỏ đúng entry thật. Ghi quyết định vào PR description.
- [ ] Điền `description`, sửa `"private": true` thành boolean nếu đang là string, thêm `engines.node` theo version đang dùng strip-types (`>=22.6` hoặc version thực tế), thêm `packageManager` nếu operator muốn pin npm.
- [ ] Kiểm tra import thực tế của `@getpaseo/client` và `@getpaseo/protocol`. Declare đúng trong `peerDependencies`/`devDependencies` thay vì rely vào transitive resolution. Cân nhắc version pin ít nhất 7 ngày tuổi.
- [ ] Viết `tests/hygiene/package-shape.test.ts`: đọc `package.json`, assert `main` (nếu có) trỏ file tồn tại, mọi bare import trong `server/`, `client/`, `shared/`, `scripts/` hoặc là builtin Node, hoặc được declare, hoặc nằm trong allowlist documented.
- [ ] **Result you see:** `npm test` pass với shape test, `npm ls` không báo unmet dependency nào plugin dùng trực tiếp.

### Verification

- [ ] Unit: `npm test` và `npx tsc --noEmit -p tsconfig.json` pass.
- [ ] Live: `paseo plugin reload slp-room` trên isolated harness, plugin load thành công và `slp_ping` trả ok. Chứng minh metadata change không phá plugin loading.
- [ ] Perf: n/a.

---

## PR-3: apply ordering và honest partial-mutation reporting

**Một thay đổi:** `apply` validate toàn bộ trước khi tạo bất kỳ mutation nào; nếu một mutation thất bại giữa chừng, result nói rõ mutation nào đã xảy ra.

### Checkboxes

- [ ] Depends on: không gì.
- [ ] Test trước (failing): khi config có foreign provider conflict và `createHomes: true`, apply phải fail và `provider-homes` root không có directory nào mới. Test chạy trong temp root.
- [ ] Restructure `apply` trong `server/plugin/activation-module.ts`: get config → plan → nếu `!canApply` hoặc patch invalid thì return error trước mọi filesystem mutation → create homes (nếu consented) → patch config.
- [ ] Thêm vào result một field như `mutationOutcome` mô tả thứ tự đã xảy ra: `homes-created`, `config-patched`, hoặc `failed-at-<stage>` với message. Không giả vờ rollback tồn tại.
- [ ] Test failure injection: patch RPC throw sau khi homes đã tạo → result báo `failed-at-config-patch` và homes vẫn tồn tại (inert, retry-converge được).
- [ ] Test repeat apply sau partial failure converge về cùng end state.
- [ ] Giữ nguyên thứ tự homes-trước-config vì empty homes là inert còn dangling provider entry là active. Ghi lý do vào code comment hoặc PR description.
- [ ] **Result you see:** conflict case không tạo directory nào; partial failure report đúng stage; retry converge.

### Verification

- [ ] Unit: `npm test` pass với failure-injection tests mới.
- [ ] Live: trên isolated harness, apply với conflict giả lập không để lại homes; apply bình thường vẫn tạo đủ 16 homes và patch thành công.
- [ ] Perf: n/a.

---

## PR-4: activation contract v2 — selective consent, plan hash, typed output, UI consent

**Một thay đổi:** contract activation có server-enforced selective consent bind vào reviewed plan hash, output typed đầy đủ, UI gửi consent thật.

**REVIEW-GATED:** PR này thay interaction trong activation UI. Cần operator review UI trước khi merge.

### Data shape trước khi logic

```text
ActivationConsentV2 = {
  writeRoutingConfig: boolean   -- gate patch slp-* providers vào Paseo config
  createHomes: boolean          -- gate tạo provider home directories
  enableProviders: boolean      -- gate enable base codex/claude
  copyAuth?: false              -- chỉ được omit hoặc false; true vẫn refuse
  reviewedPlanHash: string      -- sha256 hex của canonical mutation set đã review
}

CanonicalMutationSet = {
  patch, baseProviderChanges, providerHomes,
  consentToggles: { writeRoutingConfig, createHomes, enableProviders }
}
reviewedPlanHash = sha256(stableJson(CanonicalMutationSet))
```

### Checkboxes

- [ ] Depends on: PR-3.
- [ ] Xóa `writeRoutingConfig` khỏi nghĩa dead cũ. Trong v2 nó là flag gate config patch, có semantics thật.
- [ ] Server `plan` trả typed `ActivationPlan` (zod schema trong `shared/rpc.ts` thay cho `z.record`): targetProviderIds, changedProviderIds, diff, conflicts, summary, canApply, providerHomes, warnings, và `planHash` cho tổ hợp consent toggles hiện tại.
- [ ] Server `apply` refuse khi thiếu `reviewedPlanHash`, hash mismatch (config đã drift hoặc operator đổi toggles sau khi review), hoặc không có mutation nào được consent.
- [ ] Server enforce từng flag: không `createHomes` thì không mkdir; không `writeRoutingConfig` thì không patch providers; không `enableProviders` thì không đụng base codex/claude. `copyAuth: true` vẫn throw như hiện tại.
- [ ] Hash recompute từ current config tại apply time, không tin payload client gửi ngoài hash và toggles.
- [ ] UI `client/activation-screen.tsx`: một `ConsentToggle` cho mỗi mutation group (routing config, provider homes, base providers), hiển thị plan hash rút gọn, gửi `consent` đầy đủ trong `callApply`. Xóa text "server contract không nhận selective consent flags" vì giờ nó nhận.
- [ ] Khi server refuse do hash mismatch, UI hiện hint "plan đã thay đổi, tải lại plan và review lại" thay vì error chung chung.
- [ ] `client/view-model.ts`: xóa phần normalization defensive không còn cần sau khi output typed. Chỉ giữ phần còn dùng.
- [ ] Tests: consent thiếu hash → refuse; hash đúng → apply; config drift sau review → refuse; từng toggle tắt → mutation tương ứng không xảy ra; `copyAuth: true` → throw; typed output parse được bằng schema mà không cần normalization.
- [ ] Cập nhật `slp_ping` capabilities hoặc schema version nếu contract version cần phân biệt.
- [ ] **Result you see:** apply không consent bị server refuse; UI có 3 toggles + hash; mismatch hash có hint rõ.

### Verification

- [ ] Unit: `npm test` pass với consent matrix tests.
- [ ] Live: trên isolated harness chạy kịch bản đầy đủ bằng RPC client thật (`scripts/probe-room-e2e.mjs` hoặc script tương tự): plan → apply không consent → refuse; plan → apply đúng hash → 16 providers trong `paseo provider ls`; repeat apply → noop.
- [ ] Live UI: mở Paseo app thật, đi qua activation screen bằng agent-desktop theo recipe trong `AGENTS.md`, toggle từng consent, apply, screenshot kết quả. Chú ý Vietnamese IME gotcha khi type trong palette.
- [ ] Perf: n/a, activation là cold path chạy một lần.
- [ ] Operator review UI trước merge.

---

## PR-5: verification wiring

**Một thay đổi:** mọi verification operator cần chạy được qua npm scripts, không cần nhớ raw incantations.

### Checkboxes

- [ ] Depends on: không gì.
- [ ] `scripts/doctor.mjs`: kiểm tra Node version, npm, git, Paseo CLI có trên PATH không, plugin manifest parse được, provider home root writable, port 6767/6768 không bị isolated harness chiếm nhầm. Output theo format `OK/FAIL <check>` giống external.
- [ ] `package.json` scripts: `doctor`, `smoke` (wrap `node scripts/isolated-paseo.mjs smoke`), `verify:source` (test + typecheck + hygiene + shape), `verify:live` (probe vào daemon operator chỉ định qua env/flag, refuse khi không có target explicit).
- [ ] `verify:live` không bao giờ default vào production home. Yêu cầu `--host` explicit hoặc isolated harness đang chạy.
- [ ] Cập nhật `AGENTS.md` section verification commands với script names mới.
- [ ] **Result you see:** `npm run doctor` in ra checklist pass/fail; `npm run smoke` chạy isolated smoke end-to-end.

### Verification

- [ ] Unit: shape test cập nhật nếu scripts thay đổi; doctor có smoke test trên máy dev.
- [ ] Live: chạy thật `npm run doctor`, `npm run smoke`, `npm run verify:source` trên máy này, paste output vào PR.
- [ ] Perf: n/a.

---

## PR-6: operator documentation tiếng Việt

**Một thay đổi:** operator đọc README là cài và vận hành được mà không cần đọc code hay `AGENTS.md`.

### Checkboxes

- [ ] Depends on: PR-4 (docs mô tả contract final), PR-5 (docs mô tả commands final).
- [ ] `README.md` tiếng Việt: plugin là gì, prerequirements (Node, Paseo version range), cài đặt, activation lifecycle plan/consent/apply/verify.
- [ ] Write boundary chính xác: plugin ghi gì vào Paseo config, workspace metadata, `.paseo-slp/provider-homes`. Không gì vào `~/.paseo` production ngoài config patch qua API. Không copy credential.
- [ ] Auth model: `per-role-login`, operator login từng role một lần, credential không bao giờ bị copy hay hiển thị.
- [ ] Capability gaps đã biết: Grok/Devin home isolation là degraded/partial, Paseo tool allowlist chưa strong.
- [ ] Verification section: `npm run verify:source`, `npm run smoke`, `npm run doctor`, `npm run verify:live`, và bảng "đã prove / chưa prove".
- [ ] `docs/troubleshooting.md`: plugin reload wedged webview, IME telex trong palette, symlink/permission Windows, 8.3 path aliasing.
- [ ] Compatibility matrix trong README: Paseo `>=0.17.4 <0.18`, Node version, Windows-first với macOS/Linux chưa validate.
- [ ] **Result you see:** một operator mới đọc README chạy được verify:source và smoke mà không hỏi.

### Verification

- [ ] Unit: n/a.
- [ ] Live: đi theo README trên máy thật từ đầu đến smoke pass. Mọi lệnh trong README phải chạy được verbatim.
- [ ] Perf: n/a.

---

## PR-7: acceptance script

**Một thay đổi:** một lệnh chứng minh activation lifecycle hoạt động end-to-end trên isolated harness.

### Checkboxes

- [ ] Depends on: PR-4, PR-5.
- [ ] `scripts/acceptance.mjs`: start isolated harness → install/reload plugin → activation plan qua RPC → apply không consent bị refuse → apply đúng consent + hash → assert đúng 16 provider qua Paseo API → repeat apply noop → workspace enable → room start → assert seat inventory → stop và cleanup temp root.
- [ ] Pass predicate in ra `SLP_ACCEPTANCE_OK` một dòng khi tất cả pass, fail fast với stage name khi không.
- [ ] `npm run acceptance` script.
- [ ] `docs/acceptance.md`: kết quả run gần nhất, môi trường, và danh sách operator-checks còn lại (GUI, authenticated sessions).
- [ ] **Result you see:** `npm run acceptance` in `SLP_ACCEPTANCE_OK`.

### Verification

- [ ] Unit: acceptance script có smoke test ở mức argument validation.
- [ ] Live: chạy `npm run acceptance` thật trên máy này, pass.
- [ ] Perf: ghi wall-clock duration vào acceptance output để sau này phát hiện regression, không set threshold trong PR này.

---

## PR-8: ownership marker hardening (optional, prototype-gated)

**Một thay đổi:** ownership marker không còn là substring ai copy cũng được.

### Checkboxes

- [ ] Depends on: không gì. Prototype trước: kiểm tra `ProviderOverrideSchema` của Paseo có strip hay preserve unknown keys khi patch/get roundtrip. Nếu strip, ownership marker chỉ có thể encode trong `description`.
- [ ] Nếu schema preserve unknown keys: thêm metadata key có version vào catalog entries, `managedByPlugin` check key đó. Nếu strip: encode `slp-owned v1` trong description với format chính xác hơn substring.
- [ ] Migration path: entries cũ vẫn được nhận diện là owned một lần để apply upgrade chúng sang marker mới, sau đó format cũ bị retire.
- [ ] Test: foreign entry copy nguyên description cũ không còn được coi là owned sau migration.
- [ ] **Result you see:** ownership check dựa trên structured marker, không phải substring lỏng.

### Verification

- [ ] Unit: test matrix owned/foreign/legacy.
- [ ] Live: apply trên isolated harness với config có sẵn entry format cũ → migrate đúng, không conflict.
- [ ] Perf: n/a.

---

## Deferred rõ ràng, không nằm trong plan này

- Auth sharing/symlink credentials. Giữ `per-role-login` cho đến khi có Windows probe chứng minh an toàn.
- Giảm activation scope xuống selected-family. Operator đã chọn giữ all-16.
- Docker/container acceptance. Windows-native acceptance script đủ cho giai đoạn này.
- Full transaction journal/rollback kiểu external. Ordering fix + idempotent retry là đủ ở mutation scale hiện tại.
- Port bất kỳ Bash/Python/jq installer logic nào từ `codex-room-setup`.

## Thứ tự land đề xuất

1. PR-1, PR-2, PR-5 (independent, quick wins, giảm noise cho các PR sau).
2. PR-3 rồi PR-4 (core contract, PR-4 review-gated).
3. PR-6, PR-7 sau khi contract final.
4. PR-8 bất cứ lúc nào, sau prototype.
