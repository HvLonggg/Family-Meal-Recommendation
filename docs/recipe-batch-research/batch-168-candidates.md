# Batch 168 — món ăn ngày Tết

Rà soát ngày 29/11/2026. Theo yêu cầu mới, dừng bổ sung các món dùng nội tạng gia cầm; batch này không có ứng viên thuộc nhóm đó. Dưa hành miền Bắc đã loại vì trùng Hành muối BV189. Ba món Tết mới đã được đưa vào batch dữ liệu với ID BV835–BV837, ảnh Bếp Việt nền alpha và trạng thái biên tập nháp; chưa thử bếp và chưa sẵn sàng phát hành. Mã T168 chỉ để theo dõi hồ sơ nghiên cứu.

Catalog hiện còn năm món nội tạng gia cầm từ các đợt trước: BV067, BV356, BV825, BV826 và BV830. Yêu cầu lần này chỉ dừng bổ sung mới nên các mục hiện có được giữ nguyên; BV356 cũng đang bị giữ khỏi hàng đợi tạo ảnh. Đã đóng các ứng viên chưa nhập gồm Mề gà xào cay, Đậu cô ve xào lòng gà, Giả hạnh nhân và Gà lên mâm; không tạo ảnh hoặc nhập thêm món nhóm này.

| Mã nháp | Món | Nhóm | Nguồn, rà trùng và điểm cần giữ đúng |
| --- | --- | --- | --- |
| T168-01 | Dưa hành miền Bắc | Món ăn kèm | **Đã loại khỏi lô mới:** catalog có Hành muối BV189, bí danh “Dưa hành”, vùng Bắc. Không tạo recipe hoặc ảnh trùng. |
| T168-02 — BV835 | Dưa món miền Trung | Món ăn kèm | [VTC News](https://vtcnews.vn/mon-ngon-chong-ngan-ngay-tet-dua-mon-mien-trung-ar592331.html) mô tả món dưa rau củ ăn cùng bánh tét, giò chả trong dịp Tết miền Trung và đưa cách sơ chế, ngâm mắm. Khác dưa cải muối và củ kiệu chua ngọt về nguyên liệu, cách làm và thành phẩm. |
| T168-03 — BV836 | Lạp xưởng nấu nước dừa | Món mặn | [Báo Cà Mau](https://baocamau.vn/lap-xuong-que-don-tet-a2140.html) ghi nhận cách nấu lạp xưởng với nước dừa đến khi nước rút cạn và dùng trong bữa ăn Tết miền Tây. Chỉ biên tập cách chế biến sản phẩm mua sẵn; không hướng dẫn tự ủ, phơi hoặc bảo quản thịt sống. |
| T168-04 — BV837 | Bánh chưng nhân thịt đậu xanh | Món chính | [VietnamNet](https://vietnamnet.vn/cach-goi-banh-chung-dep-cho-ngay-tet-285747.html) ghi rõ mẻ 5 bánh khuôn 12 × 12 cm, 2 kg nếp, 500 g đậu và 500 g thịt. VTC News ghi thời lượng ngắn hơn nhưng không nêu cùng cỡ khuôn; nội dung dùng mốc VietnamNet và vẫn giữ trạng thái chờ thử bếp. |

## Đối chiếu trùng

- Catalog đã có **Thịt đông (BV015)**, **Thịt kho trứng (BV002)**, **Giò thủ (BV016)**, **Nem rán (BV224)**, **Xôi gấc (BV205)**, **Củ kiệu chua ngọt (BV188)**, **Hành muối (BV189)**, **Gà luộc (BV044)**, **Canh bóng thập cẩm (BV171)**, **Canh bóng thả Hà Nội (BV514)**, **Canh măng sườn (BV159)**, **Bánh tét lá cẩm (BV279)**, **Bánh tét chay Tây Ninh (BV420)**, **Bánh tét lá cẩm Cần Thơ (BV542)**, **Bánh chưng đen Lạng Sơn (BV532)** và **Bánh chưng gù Hà Giang (BV550)**. Không tạo thêm bản ghi Thịt đông, thịt kho trứng, hành muối hay bánh tét. Riêng BV015, `recipeImageAssets.json` trỏ giao diện tới ảnh Bếp Việt có nền alpha; `content.media` giữ liên kết Cookbeo làm nguồn tham khảo công thức, không phải ảnh hiển thị. Không tạo prompt ảnh thay thế hoặc bản ghi Thịt đông mới. T168-04 là công thức bánh chưng vuông nhân thịt, đậu xanh phổ thông, khác hai biến thể vùng miền; vẫn cần rà soát độ gần trong họ món trước khi duyệt nhập.
- Catalog đã có **Trứng chiên lạp xưởng** và **Tung lò mò An Giang (BV437)**, món lạp xưởng bò Chăm được nướng. T168-03 dùng lạp xưởng heo mua sẵn nấu với nước dừa, không đổi tên hai món kia; cần xác nhận rõ loại lạp xưởng và cách chế biến trong bước duyệt trùng.
- T168-01 không được nhập: bí danh “Dưa hành” đã thuộc Hành muối BV189, vùng Bắc. Dưa món T168-02 là hỗn hợp cà rốt, su hào và củ kiệu được hong se rồi ngâm mắm đường; khác BV178 Dưa cải muối chua, BV699 Dưa cải củ muối xổi và BV188 Củ kiệu chua ngọt về nguyên liệu, cách làm và thành phẩm.
- Nội dung cần được diễn đạt riêng cho Bếp Việt theo [chính sách nguồn](../CONTENT_SOURCE_POLICY.md). Không sử dụng ảnh từ trang tham khảo.
- Bảo tàng Lịch sử Quốc gia ghi nhận thịt đông và bánh chưng ở mâm Tết miền Bắc, dưa món và bánh tét/bánh chưng trong mâm miền Trung, cùng lạp xưởng trong mâm Tết Nam Bộ: [Mâm cỗ Tết ba miền](https://baotanglichsuquocgia.vn/vi/Articles/3096/68458/mam-co-tet-ba-mien.html). Nguồn này dùng để xác minh bối cảnh vùng miền; từng công thức vẫn dựa trên nguồn cách làm riêng ở bảng trên.

## Trạng thái

- Ba món mới đã nhập thành BV835–BV837 ở trạng thái bản nháp, chưa sẵn sàng phát hành. Dưa món cần thử tỉ lệ nước mắm, độ chua, vệ sinh hũ và điều kiện giữ lạnh; nguồn không phải quy trình kiểm nghiệm bảo quản của Bếp Việt.
- Lạp xưởng dùng sản phẩm có nhãn và hướng dẫn nấu rõ ràng; thời gian chiên phụ thuộc loại tươi/khô và kích thước, cần thử trước khi khóa công thức.
- Bánh chưng cần thử khẩu phần, cách gói và độ chín tại bếp; không khóa thời gian luộc ngoài khoảng nguồn nêu. Hướng dẫn làm nguội và bảo quản cần được biên tập an toàn trước khi phát hành.
- Catalog hiện nhập liên tục đến BV837; ID tiếp theo là BV838. T168-01–T168-04 là mã nghiên cứu, không phải catalog ID.
- Không chạy kiểm thử, build hoặc Docker trong lượt này.

## Rà soát kho ảnh ngày 28/11/2026

- Các thư mục con trong `output/recipe-images/staging/` có bản xuất cũ: `batch_96` chứa năm slug đã có trong catalog; `unassigned` chứa hai slug đã có trong catalog và `canh-rau-den-khoai-so`. Không có slug nào khớp ba ứng viên Tết đang mở. Ảnh `canh-rau-den-khoai-so` còn quầng nền tối khi xem trực tiếp nên không dùng làm ảnh sản phẩm. Trong `inbox/` cũng chưa có ảnh khớp ba slug; không gán ảnh chỉ dựa theo tên gần giống.
- Ảnh có nguồn tạo và hồ sơ trong manifest cho Thịt đông, Giò thủ, Củ kiệu chua ngọt và Bánh tét lá cẩm đang thuộc các món đã có trong catalog; không dùng chúng làm ảnh cho món mới. BV015 có ảnh ImageGen riêng trong `output/recipe-images/native/thit-dong.png` (1536 × 1024 RGBA) cùng bản xuất 3840 × 2160 và WebP có alpha; `frontend/src/data/recipeImageAssets.json` trỏ UI tới ảnh này. `content.media` vẫn giữ Cookbeo làm nguồn công thức, không phải tài sản ảnh hiển thị.
- `thit-dong-mien-bac.png` là ảnh mồ côi, đã được ghi nhận còn quầng nền và cùng món với BV015; không dùng làm món/ảnh mới.
- ImageGen trả `usage_limit_reached`; thời điểm reset ghi trong phản hồi là **2026-11-28 15:03 UTC (22:03 giờ Việt Nam)**. Giữ nguyên ImageGen theo lựa chọn đã có, không chuyển sang CLI/API.
- Vì chưa có ảnh riêng đúng món, ba công thức mới vẫn ở trạng thái bản nháp nghiên cứu; chưa nhập catalog và chưa tuyên bố hoàn thiện để phát hành.
