# Tối ưu giao ảnh món — 28/11/2026

## Thay đổi

- Ứng dụng phát ảnh món qua các biến thể 480, 960, 1536 px; ảnh cũ có biến thể 1600 px vẫn được hỗ trợ. Ảnh mới không còn sinh WebP 3840 px vào `frontend/public`.
- Chuyển 650 WebP 3840 px khỏi thư mục public sang `output/recipe-images/4k-webp-archive/`. Đã xác nhận đủ 650 PNG 3840 × 2160 tương ứng tại `output/recipe-images/4k/`; các bản PNG master vẫn được giữ.
- Đồng bộ `srcSet` và `master` trong manifest giao diện, manifest ảnh cục bộ và sidecar. Sidecar tách biến thể 3840 px ra `archived_variants`.

## Kiểm kê tệp

- Sau khi chuyển: `frontend/public` có 3.178 tệp, tổng 397.859.639 byte; thư viện `edited` có 2.853 tệp, tổng 370.889.732 byte.
- `frontend/public/images/recipes/edited` không còn WebP 3840 px. Nhóm 650 tệp đã chuyển chiếm 397.969.946 byte; chúng không còn bị chép vào gói web.
- Kiểm tra tĩnh trên 838 mục trong manifest: 2.514 đường dẫn `srcSet`, rộng nhất 1600 px; mọi đường dẫn và master còn được tham chiếu đều tồn tại. Sidecar có 228 biến thể lưu trữ và tất cả đường dẫn archive đều tồn tại.

## Tình trạng ảnh chờ hồ sơ

- Rà hồ sơ phát hiện BV711 — **Canh rau ngót nấu trứng** — đã có PNG nguồn alpha, PNG master, ba WebP responsive và metadata khớp món. Sidecar trước đó dùng tên tệp `canh-rau-ngot-nau-trung-v2` làm slug, trong khi catalog dùng slug `canh-rau-ngot-nau-trung`; đã nối sidecar về slug catalog và cập nhật tiến độ thành 664/838 ảnh dự án được ghi nhận, trong đó 594 có log/prompt và 70 chỉ có attestation.
- Còn 174 món chờ ảnh có hồ sơ đủ tin cậy. Các WebP cũ có alpha nhưng thiếu PNG nguồn hoặc hồ sơ tạo để xác nhận; rà contact sheet cũng cho thấy một số ảnh quá sát hoặc cụt mép. Chúng chưa được tính là ảnh Bếp Việt hoàn tất.
- Rà kích thước và xem contact sheet đánh dấu trước các ảnh cần tạo lại: `banh-canh-trang-bang`, `banh-hoi-long-heo-binh-dinh`, `ca-bong-song-tra-kho-tieu-quang-ngai`, `ca-linh-tam-bot-chien-gion-mien-tay`, `lau-mam-mien-tay`, `canh-chua-chay-mien-nam`, `cha-muc-ha-long`, `che-bap-hoi-an`. Năm ảnh đầu có pixel đục chạm cạnh trong bản 960 px; ba ảnh sau đã được xem ở kích thước lớn và có lỗi lề/cắt theo audit trước. Đây là hàng chờ sửa, không phải danh sách ảnh đã duyệt.

Không chạy build, test suite hoặc Docker trong lượt này. Thư mục `frontend/dist` vì vậy vẫn là bản build cũ và chưa phản ánh thay đổi giới hạn kích thước ảnh.
