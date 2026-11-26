# Troubleshooting

## Plugin reload xong thì panel trong app thành webview đen trống

Một plugin reload đôi khi làm plugin surface của app kẹt thành webview đen (a11y tree còn sống nhưng không còn text node). Daemon, plugin và agent là process riêng và không bị ảnh hưởng. Recovery: đóng hẳn Paseo.exe rồi mở lại từ `AppData\Local\Programs\Paseo\Paseo.exe`. Không cần restart daemon.

## Reload không nhận code mới

Dùng `paseo plugin reload slp-room`. Không reinstall vì plugin id đã tồn tại và install sẽ báo trùng. Nếu reload báo thành công mà hành vi không đổi, kiểm tra bạn đang sửa đúng checkout mà daemon load (xem `paseo plugin ls`).

## Apply bị từ chối với `plan-drift`

Paseo config đã thay đổi sau khi bạn review plan — có thể do một apply khác, một client khác, hoặc chính bạn chỉnh tay. Đây là cơ chế bảo vệ có chủ đích: consent gắn với đúng mutation đã review. Tải lại plan, review lại diff mới, rồi apply.

## Apply bị từ chối với `conflict`

Một provider id trùng tên `slp-*` đã tồn tại trong config nhưng không phải do plugin quản lý (không có ownership marker). Plugin không bao giờ ghi đè entry của người khác. Xóa hoặc đổi tên entry đó bằng Paseo config tooling rồi plan lại.

## Apply thất bại giữa chừng

Result có `mutationOutcome` nói rõ stage: `homes-failed` (chưa tạo được home, config chưa đụng), `config-patch-failed` (homes đã tạo nhưng patch lỗi — homes rỗng là trạng thái trung gian vô hại). Cả hai đều idempotent: sửa nguyên nhân rồi apply lại, hệ thống converge về cùng end state.

## Đường dẫn Windows có khoảng trắng hoặc dấu

Home provider và workspace có khoảng trắng/Unicode được xử lý đúng qua canonicalization. Nếu nghi ngờ vấn đề alias, dùng `realpathSync.native` để so path — Windows 8.3 short path (dạng `XXXXXX~1`) và long path là cùng một thư mục.

## Vietnamese IME làm hỏng input trong command palette của app

Telex biến `ee` thành `ế`, nên "peer" thành "pế" và "refresh" thành "rếh". Khi tìm trong palette, dùng query không có nguyên âm đôi: "lead", "activation", "slp".

## Verify live báo không connect được daemon

`verify:live` đọc credential từ `<home>/paseo.pid` và `<home>/local-credential`, và chỉ dùng được khi `listen` trong pid file khớp `--host` bạn truyền. Kiểm tra daemon đang chạy đúng home đó và host/port khớp nhau. Loopback `127.0.0.1` và `localhost` được normalize tương đương.
