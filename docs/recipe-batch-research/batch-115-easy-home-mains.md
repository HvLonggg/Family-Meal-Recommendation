# Lô 115: món gia đình dễ nấu

Ngày rà soát: 2026-12-01

## Món được chọn

| ID | Tên | Slug | Nguồn đối chiếu |
| --- | --- | --- | --- |
| BV874 | Thịt heo xào gừng | `thit-heo-xao-gung` | [Điện máy XANH](https://www.dienmayxanh.com/vao-bep/cach-lam-thit-lon-thit-heo-xao-gung-thom-lung-dam-vi-cuc-dua-14601) |
| BV875 | Trứng cút chiên nước mắm | `trung-cut-chien-nuoc-mam` | [Điện máy XANH](https://www.dienmayxanh.com/vao-bep/cach-lam-trung-cut-chien-nuoc-mam-la-mieng-dua-com-cho-ca-nha-00977) |
| BV876 | Đậu hũ kho tiêu | `dau-hu-kho-tieu` | [Điện máy XANH](https://www.dienmayxanh.com/vao-bep/cach-lam-dau-hu-kho-tieu-thom-ngon-bat-vi-cho-bua-com-13463) |

Nội dung được biên tập lại cho bốn phần ăn, không sao chép ảnh hay câu chữ nguồn. Công thức đậu hũ dùng nguyên liệu thuần chay; kiểm tra nhãn hạt nêm và nước tương trước khi ghi nhận chế độ chay.

## Rà soát trùng lặp

Đã so tên, slug, aliases và search terms với 877 bản ghi trong `frontend/public/data/recipe-catalog.json` và các món batch 112–114. Không có tên/biến thể trùng trực tiếp cho ba món đã chọn. Không đưa `Trứng hấp thịt băm` vào lô vì nhóm nguyên liệu và kỹ thuật gần `Chả trứng hấp` đã có trong kho. `Trứng cút xào chua ngọt` cũng đã có nên không dùng thêm biến thể sốt me.

## Trạng thái

- Nội dung tiếng Việt và bản dịch tiếng Anh đã tạo trong batch/translation sidecar.
- Ảnh gốc PNG nền alpha đã tạo riêng cho từng món, rà trực quan khớp món và xuất WebP 480/960/1536 px. Bản PNG 3840 × 2160 là ảnh phóng lớn, không phải render 4K gốc.
- Ba món đã được đồng bộ vào catalog cục bộ; công thức vẫn là bản nháp biên tập, chưa thử bếp và chưa được xác nhận production-ready.
- Lô 116–117 có nội dung nhưng còn chờ ảnh, vì hạn mức ImageGen đã hết; các món đó không được đưa vào catalog.
