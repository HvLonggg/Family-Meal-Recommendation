# Rà soát tên món gần trùng — 27/11/2026

## Phạm vi

Đối chiếu snapshot hiện có (`frontend/public/data/recipe-catalog.json`, 825 món) với các batch curated và `legacy_recipes.json`. Đây là kiểm tra tên/công thức, không phải quyết định xóa dữ liệu.

## Các cặp cần xử lý trước khi tính mục tiêu món duy nhất

### Bánh tôm Hồ Tây — BV347 và BV533

- BV347, slug `banh-tom-ho-tay`, nguồn [Cổng thông tin an toàn thực phẩm Hà Nội](https://antoanthucpham.hanoi.gov.vn/banh-tom-ho-tay-tu-ganh-hang-rong-co-ngu-den-thuc-qua-thuong-pham-cua-nguoi-ha-thanh-23926042317095805.htm); đây là bản canonical trong `batch_04.json`.
- BV533, slug `banh-tom-ho-tay-ha-noi`, nguồn [Ngôi Sao/VnExpress](https://ngoisao.vnexpress.net/banh-tom-ho-tay-o-sai-gon-2602962.html), một bài giới thiệu quán ở TP.HCM chứ không phải công thức độc lập.
- Cả hai đang hiện cùng tên “Bánh tôm Hồ Tây” và cùng vùng Bắc. Cả hai đều mô tả tôm và khoai lang áo bột rồi chiên; bài báo về quán ở Sài Gòn ghi thêm trứng vịt và nước dừa trong nguyên liệu. Chưa có bằng chứng đây là một món Việt riêng biệt thay vì một cách làm/định lượng khác của cùng món.
- **Đề xuất:** chọn một hồ sơ làm công thức chính; chỉ giữ bản thứ hai nếu biên tập thành biến thể có tên và điểm khác biệt đã được nguồn xác nhận rõ. Nếu không, chuyển slug cũ thành bí danh/đường dẫn chuyển hướng và không tính BV533 là món duy nhất.

### Bánh canh Trảng Bàng — BV382 và BV534

- BV382, slug `banh-canh-trang-bang`, là bản canonical trong `batch_11.json`.
- BV534, slug `banh-canh-trang-bang-tay-ninh`.
- Cả hai có cùng tên hiển thị, vùng ghi khác nhau (“Đông Nam Bộ” và “Nam”) và cùng một URL nguồn: [GoVietnam — Bánh canh Trảng Bàng](https://govietnam.travel/food/banh-canh-2/banh-canh-trang-bang/). Nguồn nhận diện món thuộc Tây Ninh, miền Nam. Hai công thức trong snapshot khác một số bước ninh xương và xử lý thịt, nhưng không có nguồn độc lập cho phiên bản thứ hai.
- **Đề xuất:** dùng BV382 làm hồ sơ chính, đối chiếu lại các chi tiết từ nguồn một lần và chuẩn hóa vùng thành Tây Ninh trong metadata, theo taxonomy hiện hành. Giữ BV534 như định danh cũ nếu có liên kết hoặc dữ liệu người dùng tham chiếu.

## Rủi ro dữ liệu và cách xử lý

- Không xóa hàng món trực tiếp: `user_favorite_recipes` và `user_meal_plan_items` tham chiếu `mon_an.id` bằng khóa ngoại có `ON DELETE CASCADE`. Xóa món có thể xóa yêu thích và kế hoạch cá nhân.
- Lịch sử nấu lưu cả ID và slug; cần giữ khả năng mở lại món theo slug cũ.
- Hai hồ sơ trùng chưa xuất hiện trong các batch curation tương ứng với ID BV533/BV534 hoặc trong `legacy_recipes.json`; cần xác định nguồn authoritative của snapshot/DB trước khi sửa.
- Không cập nhật số mục tiêu 1.000 theo tổng dòng snapshot cho đến khi các cặp này và các va chạm ngữ nghĩa khác được phân loại. Hiện có 825 dòng snapshot; số món duy nhất theo khái niệm cần kiểm tra thêm.

## Trạng thái

Chưa chỉnh catalog, ID, liên kết, dữ liệu người dùng hoặc route. Cần quyết định canonical và cách giữ alias trước khi triển khai thay đổi dữ liệu.
