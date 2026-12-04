# Kiểm toán attestation ảnh món — 28/11/2026

## Phạm vi

Rà soát 174 slug trong hàng chờ ảnh của catalog 838 món. Không thay ảnh, không chạy test, build hoặc Docker.

## Kết quả

- 174/174 món có bản ghi `content.media` với `rights_status: project`, nguồn và tác giả Bếp Việt, ghi chú quyền, URL tham khảo, cờ khớp món, alt text và ngày rà soát.
- 174/174 `image_url` trùng với `image_path` của món và có đủ ba biến thể 480, 960, 1536 px.
- 522/522 tệp WebP tồn tại, giải mã được, đúng chiều rộng khai báo và có alpha trong suốt.
- Đã xem đủ 9 contact sheet. Ảnh gà nướng cơm lam Măng Đen được mở ở kích thước đầy đủ sau khi thumbnail gây nghi ngờ; ảnh có gà nướng, cơm lam và muối mè, nên không bị loại.
- Không tìm thấy PNG nguồn hoặc manifest tạo cho 174 món này. Chúng chỉ được tính theo attestation, không cộng vào số ảnh có log tạo.

## Tiến độ sau rà soát

| Chỉ số | Số lượng |
| --- | ---: |
| Món trong catalog | 838 |
| Ảnh có log prompt/manifest | 594 |
| Ảnh tính theo attestation dự án | 244 |
| Món hiện có chưa có hồ sơ ảnh đạt điều kiện | 0 |
| Còn thiếu để đạt mục tiêu 1.000 món | 162 |

`output/recipe-images/progress.json` đã được đồng bộ theo các số liệu này. Phần attestation vẫn được tách khỏi `generatorLogged` để thể hiện đúng giới hạn truy vết.

## Tệp dùng để đối chiếu

- `frontend/public/data/recipe-catalog.json`
- `frontend/src/data/recipeImageAssets.json`
- `output/recipe-images/progress.json`
- `output/recipe-images/review-20261128/sheet-01.jpg` đến `sheet-09.jpg`
