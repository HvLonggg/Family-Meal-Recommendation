# Image prompts — batch 151

Các prompt này chỉ dành cho ảnh mới của Bếp Việt. Chờ ImageGen khả dụng rồi tạo từng ảnh riêng; không lấy ảnh từ trang nguồn. Yêu cầu xuất PNG RGBA nền trong suốt, chủ thể đặt giữa với khoảng trống an toàn quanh toàn bộ bát/đĩa, không cắt thức ăn hay mép vật chứa. Ánh sáng studio mềm, chân thực, màu tự nhiên, bề mặt món rõ nét. Không bàn, phông, quầng nền, viền trắng, chữ, nhãn, logo, watermark, khói che món, vật dụng thừa hoặc nguyên liệu không thuộc công thức. Kiểm tra alpha và nhận diện đúng món trước khi xuất WebP responsive 480/960/1536; không phóng lớn ảnh nhỏ để giả 4K và không tải master nặng vào danh sách món.

## BV857 — `long-non-nuong-sa-te`

Ảnh ẩm thực studio chân thực của lòng non heo nướng sa tế Việt Nam, các đoạn lòng chín vàng nâu, hơi xém cạnh, xiên thưa trên que tre, phủ lớp gia vị sa tế mỏng có điểm sả và ớt đúng món. Bày gọn trên một đĩa sứ mộc đơn giản, có thể có vài lá rau thơm sát mép đĩa nhưng không thêm món ăn kèm. Giữ toàn bộ đĩa và xiên nằm trọn trong khung, góc chụp ba phần tư, chi tiết lòng rõ, nền alpha trong suốt.

## BV858 — `bao-tu-heo-khia-nuoc-dua`

Ảnh studio món bao tử heo khìa nước dừa Việt Nam, bao tử đã nấu chín cắt lát dày vừa, màu vàng nâu tự nhiên, mặt sốt nước dừa và ngũ vị hương bóng nhẹ, có tỏi thơm nhìn thấy được. Bày trong đĩa sứ nhỏ lòng nông, lượng sốt vừa đủ bám món, không đặt dừa nguyên trái hay rau củ không có trong công thức. Toàn bộ đĩa nằm trọn trong khung, không méo, nền alpha trong suốt.

## BV859 — `luoi-heo-nau-lagu`

Ảnh studio chân thực của lagu lưỡi heo kiểu gia đình Việt: tô sứ có nước lagu cà chua cam đỏ vừa sánh, lát lưỡi heo chín mềm nhận diện rõ, khoai tây và cà rốt cắt miếng vừa chín nằm tự nhiên trong nước sốt, điểm hành tây. Không biến thành món bò, không thêm đậu Hà Lan, bánh mì hay rau trang trí ngoài công thức. Thấy trọn miệng và thân tô, ánh sáng dịu làm rõ kết cấu, nền alpha trong suốt.

## BV860 — `canh-long-lon-ca-chua`

Ảnh studio bát canh lòng lợn cà chua đã nấu chín hoàn toàn, nước canh trong nhẹ có sắc đỏ dịu từ cà chua, vài miếng lòng và gan chín cắt vừa, hành lá xanh điểm ít. Hình ảnh sạch, hấp dẫn, không có nguyên liệu sống, không màu đỏ giống máu, không tiết canh. Giữ trọn bát trong khung, nền alpha trong suốt.

## BV861 — `hu-tieu-long-heo`

Ảnh studio tô hủ tiếu lòng heo Việt Nam: bánh hủ tiếu trắng mềm, nước dùng trong, vài lát lòng non, bao tử, gan và tim heo đã nấu chín, thêm củ cải/cà rốt, hành ngò và giá vừa phải. Từng thành phần nhìn rõ trong tô, không thêm thịt bò, tôm tươi hay topping không thuộc công thức. Góc chụp hơi cao để thấy mặt tô, không crop miệng tô, nền alpha trong suốt.

## BV862 — `long-gia-rim-tieu`

Ảnh studio món lòng già heo rim tiêu Việt Nam, miếng lòng già chín cắt vừa, màu nâu hổ phách từ nước mắm, hành tỏi, tiêu xanh hoặc tiêu đen nhìn thấy rõ, lớp sốt sánh nhẹ bám quanh món. Không làm lòng cháy đen hoặc bóng dầu quá mức; không thêm rau củ không có trong công thức. Bày gọn trên đĩa sứ, thấy trọn đĩa và món, nền alpha trong suốt.

## Hồ sơ đã có — `tiet-canh-cu-den` (batch 149, không cấp ID mới)

Ảnh studio một chén nhỏ món biến tấu củ dền tạo đông, mặt củ dền đỏ rượu vang trong nhẹ, bên trong có miếng lòng và gan heo đã nấu chín cắt hạt lựu, điểm đậu phộng rang và rau húng theo công thức. Đây là món biến tấu lạnh dùng nội tạng chín; tuyệt đối không có tiết hoặc thịt sống, không mô phỏng máu tươi, không gắn nhãn món chay hay truyền thống. Chén sứ và toàn bộ món nằm trọn khung, nền alpha trong suốt.

## Tối ưu và kiểm tra ảnh

- Không sinh một ảnh ghép nhiều món; mỗi slug nhận một tệp riêng để tránh sai ảnh khi tra cứu và hiển thị.
- Kiểm tra nền sáng/tối, viền alpha, vùng trong suốt quanh chủ thể, mép bát/đĩa, tỷ lệ ảnh và độ đúng nguyên liệu.
- Giữ ảnh gốc trong kho asset; ứng dụng dùng đúng các kích cỡ responsive hiện hành, lazy-load ở danh sách và tải ảnh lớn khi mở chi tiết.
- Chỉ gắn ảnh vào recipe sidecar khi biên tập viên xác nhận ảnh đúng món và công thức được duyệt; hiện chưa có ảnh nào trong batch này.
