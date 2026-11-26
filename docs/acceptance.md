# Acceptance evidence

## Automated acceptance

`npm run acceptance` chạy toàn bộ activation lifecycle trên isolated Paseo harness disposable. Pass predicate: mọi stage OK và output kết thúc bằng `SLP_ACCEPTANCE_OK`.

Kết quả gần nhất (2026-11-26, Windows, Node v24.20.0, Paseo 0.17.4):

```text
OK    isolated-start
OK    plugin-install
OK    plugin-reload
OK    activation-plan-hash
OK    activation-apply (stage=completed)
OK    repeat-apply-noop
OK    exactly-16-providers (16 targets)
OK    all-16-providers-converged ({"added":0,"updated":0,"unchanged":16,"conflicts":0})
OK    isolated-cleanup
duration_ms=17390
SLP_ACCEPTANCE_OK
```

Acceptance chứng minh: plugin load và reload được trong daemon thật, plan trả sha256 hợp lệ, apply với reviewed plan hash apply thành công, repeat apply là noop, đúng 16 provider converge và không có conflict, temp root của harness được dọn sạch.

## Đã prove thêm qua unit/behavior tests (460 tests)

- Apply không có `reviewedPlanHash` bị từ chối với `consent-required`, không mutation nào xảy ra.
- Config drift sau review bị từ chối với `plan-drift`, không mutation nào xảy ra.
- Mọi mutation toggle tắt bị từ chối với `no-mutation-consented`.
- Selective consent: `writeRoutingConfig=false` không patch config nhưng vẫn tạo homes khi `createHomes=true`.
- Conflict với foreign provider entry chặn toàn bộ mutation kể cả home creation.
- `copyAuth: true` throw trước mọi mutation.
- Config patch failure sau home creation được report đúng stage và retry converge.
- Repo hygiene: không tracked file nào chứa machine path hay private-state artifact.

## Operator checks còn lại (chưa automate)

- **Activation screen trong app thật**: toggle từng consent, xem plan hash, apply, quan sát hint khi drift. Cần operator review vì đây là interaction thay đổi trong PR contract v2.
- **Authenticated provider sessions trong isolated homes**: mỗi role cần đăng nhập một lần tại home riêng. Chưa có probe nào chứng minh flow login end-to-end cho cả 4 families.
- **Room start với seat inventory đầy đủ trong isolated env**: seats cần credential riêng nên không thể spawn trong harness không auth. Hiện chỉ prove được trên production với provider đã login.
- **macOS/Linux**: toàn bộ verification hiện chạy trên Windows.
