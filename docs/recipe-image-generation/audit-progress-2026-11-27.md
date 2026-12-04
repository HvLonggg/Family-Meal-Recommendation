# Rà soát tiến độ ảnh — 27/11/2026

## Số liệu hiện tại

- Catalog có **837 món**; mục tiêu là 1.000, còn **163 món** cần bổ sung.
- **593 ảnh** có hồ sơ tạo trong prompt, manifest hoặc lô tài sản.
- Thêm **69 ảnh** có PNG RGBA, bản xuất và metadata catalog ghi ảnh dự án Bếp Việt, quyền `project`, khớp món và ngày rà soát. Nhóm này chưa có hồ sơ prompt/manifest độc lập.
- Tổng số món có hồ sơ ảnh dự án theo hai mức bằng chứng: **662/837**. Còn **175 món** chưa có ảnh dự án được ghi nhận.

Batch 100 đã thêm BV822–BV833: 12 món lòng, tim, gan, huyết đã nấu chín và niễng, có công thức song ngữ, nguồn biên tập và ảnh Bếp Việt nền alpha. Các công thức vẫn ghi `not_tested` và chưa sẵn sàng sản xuất cho tới khi được thử bếp.

## Phân biệt ảnh đang hiển thị với hồ sơ ảnh dự án

175 slug đang ở danh sách chờ của `output/recipe-images/progress.json` vẫn có `image_path` trong catalog và entry trong `frontend/src/data/recipeImageAssets.json`. 174/175 có các bản WebP 480, 960 và 1536 px đang được website dùng; riêng `canh-rau-ngot-nau-trung` thiếu cả ba tệp chuẩn. Không slug nào trong nhóm chờ có PNG tại `output/recipe-images/native/` hoặc `output/recipe-images/inbox/`, và không có bản 3840 px.

Vì vậy, “175 món chưa có ảnh dự án được ghi nhận” không có nghĩa là website đang để trống ảnh; nhóm này đang dùng ảnh WebP cũ nhưng thiếu tệp nguồn và hồ sơ đủ để xác nhận ảnh do Bếp Việt tạo, đúng món và có alpha thật. Không tính các ảnh đó là ảnh dự án hoàn tất chỉ dựa trên `image_path`, tên `source_name` hoặc câu alt.

Đã xem trực tiếp ba bản WebP trong nhóm: `che-bap-hoi-an-1536.webp` bị đặt quá sát mép khung; `canh-chua-chay-mien-nam-1536.webp` bị cắt miệng tô và có dấu lạ ở mép trên; `cha-muc-ha-long-1536.webp` bị cắt đĩa ở hai cạnh. Đây là kiểm tra mẫu, không đại diện cho toàn bộ 175 ảnh; cần rà từng ảnh trước khi giữ hoặc thay.

## Giới hạn truy vết của 69 ảnh

Trong nhóm này, 66 món có metadata ảnh trong bản ghi công thức của curated batch; ba món BV533–BV535 chỉ có metadata trong catalog fallback do xung đột danh tính. Các PNG đều có alpha và các tệp xuất khớp slug; 67 món có đủ bốn kích thước WebP, hai món có ba kích thước.

Catalog ghi nguồn/tác giả Bếp Việt, ghi chú quyền sử dụng, xác nhận khớp món và ngày rà soát. Đây là attestation nội bộ đủ để phân loại ảnh là tài sản `project` theo chính sách nguồn nội dung. Tuy vậy, không tìm thấy 69 PNG nguồn trong `output/recipe-images/inbox/`, cũng không có prompt hoặc mục tương ứng trong `prompts.json`, `manifest.json` hay asset sidecar. Git ghi nhận ảnh đã được đưa vào dự án nhưng không chứng minh độc lập quá trình tạo.

Vì vậy tiến độ giữ hai mức riêng: **593 ảnh có hồ sơ tạo** và **69 ảnh chỉ có attestation từ metadata catalog**. Không gộp nhóm thứ hai vào số ảnh có prompt/log.

Không chạy test, production build hoặc Docker. Đã đồng bộ catalog và chỉ mục tìm kiếm từ batch 100.
