# Prompt ảnh món ăn — batch 154

Chỉ sinh ảnh gốc của Bếp Việt khi ImageGen khả dụng. Mỗi món một ảnh riêng, PNG RGBA có alpha nền trong suốt thật, sau đó kiểm tra thủ công và xuất WebP responsive 480/960/1536 theo luồng asset hiện hành. Không dùng ảnh trên các trang nguồn làm ảnh phát hành. Chừa viền an toàn quanh toàn bộ bát/đĩa, không crop góc, không méo phối cảnh, không thêm chữ, logo, watermark, viền trắng hay nền giả trong suốt.

## BV867 — `banh-duc-tau-hai-phong`

Ảnh ẩm thực chụp studio chân thực cho bánh đúc tàu kiểu hàng quán Hải Phòng: một bát sứ nhỏ màu sáng, bên trong là các miếng bánh bột gạo trắng mềm cắt vuông, phủ tôm chín và thịt ba chỉ rang, đu đủ xanh cắt hạt lựu còn giòn, vài sợi mộc nhĩ và hành phi; chan vừa đủ nước mắm chua ngọt màu hổ phách nhạt. Bố cục gọn, nhìn rõ cả bánh và topping, không biến thành bánh đúc nóng Hà Nội, bánh đa cua hay tô bún; không thêm rau sống hoặc món phụ ngoài công thức. Bát và thức ăn nằm trọn khung với khoảng thở đều, ánh sáng mềm và màu thật, alpha trong suốt.

## BV868 — `chao-khoai-hai-phong`

Ảnh ẩm thực studio chân thực của cháo khoái Hải Phòng: cháo bột gạo sánh mịn màu xanh ngọc nhạt tự nhiên từ rau ngót, trong bát có một ít sườn heo chín mềm, đậu xanh nghiền/bào thành phần nhỏ và hành phi vàng rắc vừa phải. Mặt cháo mịn, màu rau dịu chứ không xanh neon; không phải cháo nguyên hạt, không thêm trứng, hải sản hay rau trang trí ngoài công thức. Góc nhìn hơi cao để thấy trọn mặt bát và thành phẩm, không cắt mép bát, ánh sáng tự nhiên, nền alpha trong suốt.

## BV869 — `thit-ba-chi-rang-tram-den`

Ảnh ẩm thực studio chân thực của thịt ba chỉ rang trám đen miền Bắc: một đĩa sứ nhỏ có các miếng ba chỉ chín xém cạnh, phần thịt trám đen màu tím nâu đã ỏm mềm, gừng thái chỉ và tiêu nhìn thấy vừa đủ; lớp nước mắm/nước màu bám nhẹ, không bóng dầu. Trám là quả trám đen Việt Nam với thịt vàng nâu bùi, không dùng quả ô-liu Tây phương. Không thêm rau luộc trong ảnh chính, không thêm nguyên liệu chưa nêu. Toàn bộ đĩa nằm gọn giữa khung, không cắt góc, kết cấu thịt và trám rõ, ánh sáng mềm, nền alpha trong suốt.

## BV870 — `ruoi-kho-tu-ky`

Ảnh ẩm thực studio tinh tế của rươi kho nồi đất Tứ Kỳ: thành phẩm đã nấu chín hoàn toàn trong một niêu đất nhỏ, có lớp rươi màu vàng nâu mềm quyện với ba chỉ, khế chua, gừng và chút vỏ quýt; nước kho rút sánh nhẹ. Thể hiện như món kho quê Việt Nam hấp dẫn, sạch sẽ, không có rươi sống, không có sinh vật bò/động đậy, không phóng đại thành hình giun gây ghê sợ, không thêm nguyên liệu ngoài món. Giữ trọn niêu và thức ăn trong ảnh, bề mặt món rõ, màu tự nhiên, không khói che, alpha trong suốt.

## Kiểm duyệt ảnh trước khi ghép

- So tên món, nhóm nguyên liệu và cách bày với bản biên tập; loại ảnh sai nguyên liệu hoặc lẫn món.
- Xem cả nền sáng lẫn nền tối để phát hiện viền alpha, vùng nền sót, bóng viền trắng và phần bát/đĩa bị cắt.
- Không phóng ảnh kích thước nhỏ thành ảnh “4K”; không tải ảnh master lớn vào lưới danh sách.
- Chỉ cập nhật `assets`/catalog sau khi công thức được duyệt và ảnh qua kiểm tra đúng món, alpha, góc cạnh và dung lượng.
