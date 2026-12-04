# Kiểm tra chuỗi ID batch món ăn — 28/11/2026

> Cập nhật 29/11/2026: batch 102 đã thêm ba món BV835–BV837. Catalog có 841 bản ghi, curated ID liên tục tới BV837; mã tiếp theo là BV838. Các số liệu và ghi chú placeholder bên dưới phản ánh ảnh chụp tại ngày audit ban đầu.

## Trạng thái xác nhận

- `frontend/public/data/recipe-catalog.json` hiện khai báo và chứa 838 món.
- Có 101 tệp dữ liệu `batch_*.json`, gồm 504 công thức curate với ID liên tục từ `BV331` đến `BV834`; không thiếu hoặc lặp ID trong khoảng này.
- `frontend/scripts/sync-curated-recipes.mjs` ghép các batch theo số, rồi yêu cầu ID liên tục bắt đầu từ `BV331`. Nếu thêm món mới sau snapshot hiện tại, ID tiếp theo theo chuỗi là `BV835`.

## ID trong hồ sơ nghiên cứu

ID trong tài liệu candidate chỉ dùng để theo dõi, không phải ID nhập liệu:

- `batch-102-fish-and-regional-candidates.md` còn ghi `BV831`–`BV835`; bốn ID đầu đã thuộc dữ liệu đang nhập. Không dùng lại bất kỳ mã nào trong dải này.
- `batch-100-vegetarian-candidates.md` ghi `BV836`–`BV841`, còn `batch-101-white-meat-candidates.md` ghi `BV842`–`BV847`. Đây cũng là mã đề xuất cũ, chưa được importer chấp nhận.
- `batch-168-candidates.md` dùng mã nháp `T168-01`–`T168-04`; đây không phải catalog ID. Khi được duyệt phát hành, các món sẽ nhận mã liên tiếp từ BV835.

## Quy tắc khi chuyển candidate thành batch

1. Chốt món sau khi rà tên, alias, họ món, nguồn và nhóm ứng dụng.
2. Chỉ đưa món đạt duyệt vào thứ tự phát hành; candidate bị loại hoặc giữ lại không chiếm ID.
3. Gán ID mới liên tiếp từ `BV838` theo thứ tự phát hành cuối cùng, không giữ mã trong tài liệu nghiên cứu.
4. Có thể nhập hồ sơ ở trạng thái biên tập nháp khi đã rà nguồn và ảnh; chỉ đánh dấu sẵn sàng sản xuất sau khi định lượng, thử bếp, hướng dẫn an toàn và nội dung được duyệt.

Batch 102 thêm BV835–BV837, kèm ảnh PNG alpha, sidecar bản dịch và dữ liệu tìm kiếm. Các món chưa thử bếp và còn ở trạng thái editorial draft. Catalog, chỉ mục tìm kiếm và sitemap đã được đồng bộ; không chạy test, build ứng dụng hoặc Docker.
