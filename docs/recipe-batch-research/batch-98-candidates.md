# Batch 98 — món đã nhập và ứng viên nghiên cứu

Ngày rà soát: 28/11/2026  
Catalog đối chiếu trước khi nhập lô này có 837 món. Các mã `BV818`–`BV824` ở bản nháp cũ đã lỗi thời; batch 99–100 đã dùng mã `BV818`–`BV833`. Món cá thác lác bên dưới đã được gán `BV834`; các ứng viên còn lại chưa được cấp ID.

Các ứng viên đã được rà theo tên, slug, bí danh, từ khóa, nhóm nguyên liệu và cách chế biến trong catalog và các batch 95–97. Nguồn bên dưới chỉ dùng để đối chiếu tên món, nguyên liệu và kỹ thuật; nội dung Bếp Việt cần được biên tập bằng lời riêng, bỏ tên sản phẩm thương mại và không chép lại ảnh.

## Canh cá thác lác nấu hoa — BV834

- **Slug:** `canh-ca-thac-lac-nau-hoa`.
- **Nhóm / vùng:** món canh; nguồn không xác nhận vùng miền.
- **Nguồn:** [Món Ngon Mỗi Ngày — BOOKLET No39, mục “Canh cá thác lác nấu hoa”](https://monngonmoingay.com/wp-content/uploads/2015/08/BOOKLET-No39.pdf). Nguồn ghi 4 người, 20 phút; cá thác lác 150 g, cà chua, bông bí, bông hẹ, bông thiên lý, me và nước dùng. Cách làm vo cá thành viên, nấu chín trong nước me rồi mới cho các loại hoa vào.
- **Bản biên tập dự kiến:** Quết cá với tiêu, hành lá, một ít nước mắm và dầu phi tỏi rồi vo viên nhỏ. Nấu me với nước và cà chua, nêm nhẹ; thả viên cá vào đến khi chín. Cho bông bí, bông hẹ và bông thiên lý ở lượt cuối, vừa mềm thì tắt bếp, thêm rau om, ngò gai và tỏi phi. Dọn nóng với cơm hoặc bún.
- **Đối chiếu nguyên liệu:** lớp văn bản PDF hiển thị “Mè 50 g”, trong khi bước nấu yêu cầu nửa chén nước me. Bảng thành phần đối chiếu riêng của món cũng ghi 50 g quả me, nên cách hiểu phù hợp là **me**, không phải mè. Cần kiểm tra lại hình scan khi nguồn tải được ổn định và thử vị chua trước khi chốt lượng nước me. Nguồn dùng gia vị đóng gói; công thức Bếp Việt sẽ dùng gia vị phổ thông và giữ trạng thái chưa thử bếp. [Đối chiếu thành phần món](https://amthucdinhduong.com.vn/mon-an/canh-ca-thac-lac-nau-hoa/).
- **Rà trùng:** Catalog có `Chả cá thác lác chiên thì là`, nhưng đây là món canh nấu với ba loại hoa và nước me, khác cấu trúc, cách nấu và vai trò trong mâm cơm.
- **Ảnh:** PNG Bếp Việt 1536 × 1024 có alpha thật; bốn bản xuất WebP có nền trong suốt. Đã kiểm tra ảnh trên nền trắng, xác nhận tô nguyên vẹn, món đúng công thức và không có quầng nền. Ghi nhận ở `assets_101.json` và `prompts-batch-98.md`.
- **Catalog:** đã nhập trong `backend/app/data/curated_recipe_batches/batch_101.json`; công thức vẫn là bản thảo, chưa thử bếp.

## Ứng viên ưu tiên rà biên tập

### Canh cải thảo thịt bò

- **Nhóm dự kiến:** món canh gia đình; chưa gán vùng miền.
- **Nguồn:** [Knorr — Canh cải thảo thịt bò](https://www.knorr.com/vn/r/canh-ci-tho-tht-b-mn-ngon-t-b.html/157953).
- **Nguồn xác nhận:** cải thảo, thịt bò, hành tỏi; xào bò trước, nấu cải trong nước dùng rồi cho bò trở lại; thời gian và khẩu phần tham khảo.
- **Hướng biên tập Bếp Việt:** chuẩn hóa thành canh trong, thịt bò thái ngang thớ và xào nhanh riêng để giữ mềm; cho cải thảo vào gần cuối để còn độ giòn. Tự chốt lượng nước và nêm gia vị phổ thông sau khi thử bếp.
- **Rà trùng:** món gần nhất là `Cải thảo xào nấm đùi gà chay` (`BV759`), khác cách nấu, thành phần đạm và vai trò trong mâm. Không thấy canh cải thảo nấu bò trong tên, bí danh, từ khóa hoặc nguyên liệu chính.
- **Còn thiếu:** định lượng Bếp Việt đã thử bếp và ảnh món riêng nền trong suốt.

### Bí đao xào tôm thịt

- **Nhóm dự kiến:** món xào ăn cơm; chưa gán vùng miền.
- **Nguồn:** [Knorr — Bí đao xào tôm thịt](https://www.knorr.com/vn/r/b-ao-xo-tm-tht-mn-xo-ngon.html/157794).
- **Nguồn xác nhận:** bí đao, tôm, thịt; thứ tự xào thịt rồi tôm và bí; khẩu phần và thời gian tham khảo.
- **Hướng biên tập Bếp Việt:** dùng bí đao non cắt miếng vừa, để ráo sau khi chần nhanh nếu cần; xào thịt và tôm vừa chín rồi mới thêm bí, nêm nhẹ để giữ vị ngọt tự nhiên và tránh ra nhiều nước.
- **Rà trùng:** món cùng nguyên liệu gần nhất là `Canh bí đao nhồi chay` (`BV770`), khác dạng món, nhân, protein và kỹ thuật. Không thấy công thức xào bí đao với tôm thịt trong catalog hay batch 95–97.
- **Còn thiếu:** định lượng đã thử bếp và ảnh món riêng nền trong suốt.

### Nấm nướng giấy bạc

- **Nhóm dự kiến:** món chay ăn kèm; chưa gán vùng miền.
- **Nguồn:** [Knorr — Nấm nướng giấy bạc](https://www.knorr.com/vn/r/n%E1%BA%A5m-n%C6%B0%E1%BB%9Bng-gi%E1%BA%A5y-b%E1%BA%A1c---th%C6%B0%E1%BB%9Fng-th%E1%BB%A9c-h%C6%B0%C6%A1ng-v%E1%BB%8B-t%E1%BB%B1-nhi%C3%AAn-c%C3%B9ng-knorr.html/202773).
- **Nguồn xác nhận:** phối hợp nhiều loại nấm, ướp gia vị rồi gói kín và nướng thời gian ngắn; khẩu phần tham khảo.
- **Hướng biên tập Bếp Việt:** chọn 2–3 loại nấm dễ mua, nêm bằng nước tương, hành tím và tiêu; mô tả rõ cách dùng lò nướng hoặc nồi chiên phù hợp. Không giữ nguyên định lượng gia vị mang thương hiệu và không đưa tuyên bố sức khỏe từ trang nguồn.
- **Rà trùng:** catalog có các món nấm xào, kho và canh nhưng không thấy món nấm gói giấy bạc hoặc món nấm nướng trong tên, bí danh, từ khóa và cách chế biến.
- **Còn thiếu:** kiểm tra thời gian theo thiết bị gia đình và ảnh riêng đúng món, nền trong suốt.

### Cơm chiên hoa thiên lý

- **Nhóm dự kiến:** món cơm chay gia đình; chưa gán vùng miền.
- **Nguồn:** [Knorr — Cơm chiên hoa thiên lý](https://www.knorr.com/vn/r/c%C6%A1m-chi%C3%AAn-hoa-thi%C3%AAn-l%C3%BD-%E2%80%93-m%C3%B3n-ngon-%C4%91%C3%A3i-ti%E1%BB%87c-d%E1%BB%85-l%C3%A0m.html/157767).
- **Nguồn xác nhận:** dùng hoa thiên lý cùng cơm, cà rốt và gia vị; nêu thứ tự sơ chế và xào, khẩu phần bốn người tham khảo.
- **Hướng biên tập Bếp Việt:** hướng dẫn dùng cơm đã để nguội để hạt tơi, chần hoa rất nhanh rồi xào ở lượt cuối; giữ hoa xanh và không đảo quá lâu. Kiểm tra lại độ hợp lý của định lượng nguồn trước khi chuẩn hóa.
- **Rà trùng:** catalog có cơm rang trứng, dưa bò, thập cẩm, cá mặn và cơm chiên ngũ sắc chay; chưa thấy cơm chiên hoa thiên lý. Các món hoa thiên lý hiện có là món xào hoặc canh, không phải món cơm.
- **Còn thiếu:** thử bếp với cơm nguội và ảnh đĩa cơm có hoa thiên lý rõ nét, nền trong suốt.

## Ứng viên dự phòng — chỉ giữ nếu xác nhận đủ khác biệt

### Đậu bắp xào hải sản

- **Nhóm dự kiến:** món xào ăn cơm; chưa gán vùng miền.
- **Nguồn:** [Món Ngon Mỗi Ngày — Đậu bắp xào hải sản](https://monngonmoingay.com/dau-bap-xao-hai-san/).
- **Nguồn xác nhận:** kết hợp đậu bắp với tôm, mực, ớt chuông và hành cần; xào hải sản trước, cho rau sau; nêu cách tạo sốt sánh.
- **Hướng biên tập Bếp Việt:** giữ thứ tự xào để hải sản vừa chín, điều chỉnh lượng nước sốt vừa đủ áo nguyên liệu và giảm gia vị thương mại; kiểm tra độ chín riêng của tôm, mực và độ giòn của đậu bắp.
- **Rà trùng:** danh mục đã có các món đậu bắp luộc, chấm chao, xào tỏi, xào nấm chay và xào cà chua chay. Ứng viên này dùng tôm–mực và kỹ thuật xào sốt; đây là một biến thể cùng nguyên liệu nền nên chỉ giữ nếu biên tập viên xác nhận khác biệt đủ rõ sau khi đặt cạnh các công thức hiện hành. Không có món đậu bắp xào hải sản trong tên, bí danh hoặc nội dung batch đã rà.
- **Còn thiếu:** nấu thử để xác nhận món đủ khác biệt và ảnh riêng đúng thành phần hải sản, nền trong suốt.

### Đậu bắp kho nước tương chay

- **Nhóm dự kiến:** món chay kho ăn cơm; chưa gán vùng miền.
- **Nguồn:** [Món Ngon Mỗi Ngày — Đậu bắp kho nước tương](https://monngonmoingay.com/dau-bap-kho-nuoc-tuong/).
- **Nguồn xác nhận:** đậu bắp, bắp non và chả lụa chay; áp chảo/xào nguyên liệu rồi kho với nước dừa, sả và nước tương.
- **Hướng biên tập Bếp Việt:** ưu tiên đậu bắp non và bắp non; mô tả cách áp chảo để đậu giữ dáng, kho vừa thấm thay vì nấu rục; tự điều chỉnh lượng nước dừa, nước tương và thời gian sau khi thử bếp.
- **Rà trùng:** catalog có nhiều món đậu bắp luộc/xào, nhưng không có món đậu bắp kho. Tuy nhiên nguyên liệu nền đậu bắp đã xuất hiện nhiều lần và phương pháp kho có thể quá gần nhóm món kho chay; đây không phải candidate ưu tiên, chỉ giữ nếu biên tập viên đánh giá cấu trúc món đủ khác biệt.
- **Còn thiếu:** nấu thử, đánh giá trùng lặp ở cấp công thức và ảnh riêng nền trong suốt.

## Ứng viên đã loại

- **Cải thảo xào lòng gà:** cùng nhóm lòng gà xào rau với `Lòng gà xào mướp` (`BV067`) và candidate `Lòng gà xào mướp` của batch 97; không mở thêm một món có cấu trúc gần giống.
- **Thịt bò xào rau bí:** cùng dạng bò xào rau với `Măng tây xào thịt bò` trong batch 97 và `Bò xào hoa thiên lý` (`BV580`); chưa đủ khác biệt để thêm.
- **Gỏi su hào nấm tuyết chay:** catalog đã có `Nộm su hào cà rốt`; khác phần nấm/đậu nhưng dùng cùng nền su hào và dạng nộm, nên loại để tránh biến thể quá gần.
- **Thịt bò viên xào nấm kim châm:** quá gần `Thịt bò xào nấm kim châm` hiện có.
- **Canh nấm tàu hũ:** quá gần `Canh nấm rơm đậu phụ` hiện có.
- **Bông cải xào tiêu xanh:** quá gần `Bông cải xào tỏi` và các món xào rau hiện hành.
- **Rau củ xào xốt chay / rau củ xào đậu hũ xốt mè:** trùng cấu trúc với nhiều món rau củ xào chay, chưa nên bổ sung thêm.

## Trạng thái phát hành

- Bốn candidate ưu tiên và hai candidate dự phòng chỉ là mã gợi ý; chưa tạo JSON batch, chưa thêm catalog và chưa tính vào tổng công thức công khai.
- Chưa có ảnh gốc Bếp Việt cho bất kỳ món nào. Cần tạo và kiểm tra ảnh riêng, đúng thành phần món, có nền trong suốt trước khi đưa vào bản phát hành.
- Công thức nguồn chưa phải kết quả nấu thử của Bếp Việt. Cần xác minh định lượng, thời gian, khẩu phần và cách phân loại trước khi chuyển thành batch.
- Ứng viên `Đậu bắp xào hải sản` và `Đậu bắp kho nước tương` là dự phòng do nhóm đậu bắp đã khá dày; không nên mặc định nhập cả hai.
