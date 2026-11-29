# slp-room

Plugin Paseo Windows-first tạo phòng Supervisor-Lead-Peer(-Watcher) với desk state bền vững, provider home cô lập, attention theo event, review evidence, merge queue và gate runner.

## Yêu cầu

- Node.js >= 22.6 (plugin chạy trực tiếp TypeScript qua type stripping, không có build step).
- Paseo `>=0.17.4 <0.18` (daemon và app).
- Windows là nền được verify. macOS/Linux chưa được validate.

## Cài đặt

```bash
npm install
npm run doctor        # kiểm tra môi trường
npm run verify:source # typecheck + toàn bộ test
```

Cài plugin vào Paseo bằng `paseo plugin install <đường-dẫn-repo>` hoặc dùng isolated harness cho lần đầu thử nghiệm an toàn:

```bash
npm run smoke         # start + install + reload + slp_ping trên daemon disposable
```

Sau khi đã cài, mọi thay đổi code được áp dụng bằng `paseo plugin reload slp-room`. Không reinstall vì plugin id đã tồn tại.

## Activation lifecycle

Activation là một state machine ba bước qua RPC `slp_activation_plan` và `slp_activation_apply`, hoặc màn hình "Kích hoạt SLP" trong app:

1. **Plan** là read-only. Server đọc Paseo config hiện tại, tính diff cho 20 provider `slp-*` (4 families × 5 roles), liệt kê conflict, reset cần thiết, home sẽ tạo, và trả về `planHash` — sha256 của canonical mutation set cho tổ hợp consent toggles hiện tại.
2. **Review** là trách nhiệm của operator. Màn hình activation hiển thị diff, các toggle consent cho từng nhóm mutation, và plan hash rút gọn.
3. **Apply** yêu cầu `reviewedPlanHash` của đúng plan đã review. Server tính lại mutation set từ config hiện tại và từ chối với `plan-drift` nếu không còn khớp.

### Selective consent

Ba toggle độc lập, server enforce từng cái:

| Toggle | Mutation được phép |
| --- | --- |
| `writeRoutingConfig` | Patch 20 provider `slp-*` (và base codex/claude nếu chọn) vào Paseo config qua daemon config API |
| `createHomes` | Tạo 20 thư mục provider home rỗng dưới `.paseo-slp/provider-homes` |
| `enableProviders` | Bật base provider `codex` và `claude` (các slp-codex/slp-claude extend từ chúng) |

`copyAuth` không tồn tại như một khả năng. Nếu truyền `copyAuth: true`, server từ chối ngay.

## Write boundary chính xác

Plugin ghi:

- Provider overrides `slp-*` vào Paseo config, chỉ qua daemon config API. Provider nào đã tồn tại mà không có ownership marker của plugin sẽ là conflict và apply bị từ chối.
- Thư mục provider home rỗng dưới `%USERPROFILE%\.paseo-slp\provider-homes\<family>\<role>` khi được consent.
- Desk state dưới `<workspace>\.paseo-slp\` khi bật SLP cho workspace.

Plugin không bao giờ:

- Copy, đọc để hiển thị, hoặc ghi credential material. Mỗi role đăng nhập riêng (`per-role-login`).
- Ghi trực tiếp vào `~/.paseo` production ngoài config patch qua API.
- Ghi đè provider entry không do plugin sở hữu.

## Auth model

Mỗi provider home là một môi trường riêng với env redirection (`CODEX_HOME`, `CLAUDE_CONFIG_DIR`, `GROK_HOME`). Operator đăng nhập từng role một lần tại home của role đó. Credential không bao giờ được copy giữa các home hay hiển thị trong UI/RPC.

### Capability gaps đã biết

- **Grok home isolation là degraded**: `GROK_HOME` được inject nhưng probe thấy Grok vẫn ghi canonical home. Đang chờ validation thêm.
- **Devin session storage không redirect được**: Devin CLI resolve canonical per-user store không nhất quán và resume gãy với "Session not found". Hiện Devin dùng canonical storage; không cố redirect.
- **Paseo tool boundary của peer chưa strong**: peer bị từ chối orchestration tools qua static catalog của Paseo 0.17.4, nhưng Paseo chưa có allowlist primitive đủ mạnh.

## Verification

| Lệnh | Phạm vi |
| --- | --- |
| `npm run verify:source` | Typecheck + toàn bộ unit/behavior tests, không cần daemon |
| `npm run doctor` | Môi trường: Node, npm, git, paseo CLI, manifest, quyền ghi home root |
| `npm run smoke` | Isolated harness disposable: start + install + reload + `slp_ping` |
| `npm run verify:live -- --home <home> --host <host:port> --workspace <cwd>` | Read-only probe vào daemon được chỉ định explicit. Không bao giờ apply |

Đã prove trên Windows: activation plan/apply/repeat-noop qua daemon thật trong isolated harness, consent refusal (thiếu hash, drift, toggle tắt), selective consent từng mutation, cleanup temp root.

Chưa prove: hành vi GUI đầy đủ của activation screen trong app (xem `docs/acceptance.md`), authenticated provider sessions trong isolated homes, macOS/Linux.

## Tài liệu khác

- `docs/troubleshooting.md` — các lỗi vận hành thường gặp trên Windows.
- `docs/acceptance.md` — acceptance evidence và operator checks còn lại.
- `docs/plans/activation-contract-and-setup-hardening.md` — plan multi-PR của đợt hardening này.
- `AGENTS.md` — runbook machine-specific cho agent làm việc trên máy này.
