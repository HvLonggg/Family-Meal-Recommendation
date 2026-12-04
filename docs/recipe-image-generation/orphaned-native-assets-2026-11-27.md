# Ảnh PNG gốc chưa gắn với catalog — 27/11/2026

Đối chiếu chỉ đọc giữa catalog, manifest giao diện, manifest ảnh dự án, sidecar batch và `output/recipe-images/native/`.

## Kết quả

- Catalog và manifest giao diện hiện có 837 món; mỗi món đang khai báo đường dẫn ảnh cục bộ.
- Thư mục `native` hiện có 666 PNG. Có 18 tên tệp không khớp chính xác slug trong catalog; không tính các ảnh đã nhập qua batch 99 như `bo-kho-chay`, `cuon-cha-chay`, `ca-com-than-chien-ca-ri` và `vit-om-dua-cai-khoai-so`.
- Hai bản ghi cũ có `catalog_sync_status: identity_conflict`: `banh-duc-nong-ha-noi` dùng ID BV430 đang thuộc Bún mắm nêm Đà Nẵng và trùng món hiện có BV228 Bánh đúc nóng; `ca-tim-kho-chay` dùng ID BV370 đang thuộc Đậu hũ sả ớt chay và gần trùng BV503 Cà tím kho đậu hũ chay. Không thêm chúng thành món mới.
- Năm ứng viên chưa trùng tên/slug đã được đối chiếu nguồn và biên tập bản nháp tại [`batch-101-candidates.md`](../recipe-batch-research/batch-101-candidates.md): cà tím xào thịt bằm, canh hến rau muống, canh rau dền khoai sọ nấu tôm, mứt me miền Tây và bánh chuối hấp nước cốt dừa. Ảnh PNG sẵn có của năm món còn quầng nền tối khi xem trực quan nên không dùng; cần tạo ảnh nền alpha sạch.
- `canh-ca-thac-lac-nau-hoa` vẫn cần tạo lại ảnh vì có chi tiết lạ. Các tên còn lại cần rà từng món về trùng lặp, nguồn công thức và quyền truy vết ảnh trước khi dùng.

## 18 tên PNG chưa khớp chính xác slug catalog

`banh-chuoi-hap-nuoc-cot-dua-ben-tre`, `banh-duc-nong-ha-noi`, `ca-tim-kho-chay`, `ca-tim-xao-thit-bam`, `canh-ca-thac-lac-nau-hoa`, `canh-hen-rau-muong`, `canh-rau-den-khoai-so`, `canh-rau-ngot-nau-trung-v2`, `cha-la-lot-bep-viet`, `chuoi-nep-nuong-ben-tre`, `dau-hu-sot-ca-chua-chay`, `ga-tiem-ot-hiem`, `mam-tep-chung-thit-hang-be`, `mut-me-ben-tre`, `nem-ran-ha-noi`, `ngon-su-su-luoc-mam-toi-ot-tam-dao`, `rau-sam-luoc-cham-mam-toi-hue`, `thit-dong-mien-bac`.

## Bước xử lý

Chỉ tái sử dụng tệp nào có công thức Việt đã đối chiếu nguồn, qua rà trùng, đúng món khi xem trực tiếp và truy được nguồn tạo ảnh. Với món được giữ, tạo/cập nhật prompt và sidecar rồi xuất lại bằng bộ xuất hiện hành. Không đổi tên tệp hoặc ghi đè ảnh catalog để né kiểm tra provenance.

## Bổ sung sau rà soát ngày 28/11/2026

- `ngon-su-su-luoc-mam-toi-ot-tam-dao` gần trùng món đang có BV658 `Ngọn su su luộc chấm mắm tỏi ớt Tam Đảo`; tên tệp thiếu chữ `cham`. Ảnh PNG có alpha ở bốn góc nhưng khi xem trực tiếp vẫn thấy quầng xanh quanh đĩa, nên không dùng làm ảnh sản phẩm.
- `chuoi-nep-nuong-ben-tre` gần trùng BV330 `Chuối nếp nướng cốt dừa`. Ảnh có alpha ở bốn góc nhưng nền nâu đen còn loang quanh món; không thêm món trùng hoặc đưa ảnh này lên catalog.
- `thit-dong-mien-bac` cùng món nền với BV015 `Thịt đông`. Ảnh có alpha ở bốn góc nhưng còn quầng sáng vàng và nền tối; chưa có căn cứ để tách thành công thức vùng miền riêng.
- Các kết quả trên chỉ xác nhận phần tên tệp đã rà. Không suy rộng kết luận về chất lượng cho các PNG chưa xem trực tiếp.

## Kiểm tra mép alpha

Rà 821 WebP `src` cho thấy 140 ảnh có pixel nội dung cách ít nhất một mép dưới 2,5%. Mẫu trực quan bốn ảnh có biên sát mép vẫn giữ trọn đĩa/bát; kết quả này không chứng minh toàn bộ 140 ảnh đều an toàn khi mọi bố cục giao diện. Không tự động padding hoặc cắt lại vì thao tác đó không phục hồi phần món đã mất khỏi ảnh gốc. Cần kiểm tra từng ảnh có dấu hiệu cụt trong bố cục thực tế rồi tạo lại đúng món nếu cần.
