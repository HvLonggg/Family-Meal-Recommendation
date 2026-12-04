# Bản nháp lô 112: món cơm nhà chờ ảnh

Ngày rà soát: 01/12/2026. Bản này chỉ là nội dung nghiên cứu trước ảnh, chưa nhập kho món.

## Kết quả rà trùng

Đã đối chiếu tên, slug và aliases Việt/Anh trong 111 batch liên tục, catalog xuất bản, dữ liệu legacy, index tìm kiếm và các JSON món bổ sung. Không tìm thấy món trùng hoặc công thức tương đương cho bốn ứng viên. Các kết quả gần tên nhưng khác món gồm Cá bạc má nướng sả ớt, Gà hấp sả lá chanh và Trứng hấp nấm; không gộp với các món dưới đây.

Kết quả: giữ 4 món, loại 0 món. Các định lượng và thời gian dưới đây là bản biên tập dự kiến; cần thử bếp trước khi phát hành. Cả bốn món mang trạng thái `editorial_draft`, `test_cook_status: not_tested`, `production_ready: false`.

## Nguồn đã đối chiếu

| Món | Nguồn và thông tin dùng |
|---|---|
| Thịt băm rang hành | [Cookpad – Thịt băm rang hành](https://cookpad.com/vn/cong-thuc/23852088), công thức cộng đồng của Bếp nhà Linh: thịt nạc vai xay, hành hoa, hành khô, ướp với nước mắm/tiêu/gia vị; phi hành rồi rang thịt tơi và ráo. Dùng để đối chiếu tên món, nguyên liệu và trình tự; định lượng giảm cho bữa bốn người. Đối chiếu thêm [Handmade VN – Cách rang thịt băm hành mắm](https://www.youtube.com/watch?v=MPPZCe6PHl8), chỉ dùng danh sách nguyên liệu thịt vai, hành tím, hành lá và gia vị làm tham khảo chéo. |
| Thịt heo hấp sả | [Điện máy XANH – 2 cách làm thịt heo hấp sả và bia](https://www.dienmayxanh.com/vao-bep/2-cach-lam-thit-heo-hap-sa-va-bia-thom-ngon-don-gian-tai-nha-05127): ba chỉ, sả, gừng, hành tím, tỏi, ớt và gia vị; ướp rồi hấp trên sả. Bài nêu 20 phút chuẩn bị và 30 phút chế biến, trong khi phần bước ghi ướp khoảng 15 phút và hấp khoảng 20 phút; thời gian Bếp Việt tách rõ và cần thử lại. |
| Cá bạc má hấp gừng | [Điện máy XANH – 2 cách làm cá bạc má hấp gừng và hấp giấm](https://www.dienmayxanh.com/vao-bep/2-cach-nau-mon-ca-bac-ma-hap-don-gian-tuoi-ngot-00034): 5 cá bạc má cho 4 người, gừng, hành lá, tỏi, ớt, chanh; cá hấp khoảng 15 phút, phủ mỡ hành, dùng kèm rau sống và nước chấm. Bếp Việt giữ kỹ thuật hấp gừng, biên tập lại khẩu phần và lượng gia vị. |
| Trứng kho nước mắm | [FPT Shop – Công thức làm món trứng kho nước mắm](https://fptshop.com.vn/tin-tuc/dien-may/trung-kho-nuoc-mam-154369): trứng gà hoặc vịt, nước mắm, hành lá, ớt, tiêu; luộc trứng khoảng 10 phút, bóc vỏ rồi kho trong sốt đến khi sánh. Đối chiếu thêm [Nước mắm An Châu – Trứng kho nước mắm](https://nuocmamanchau.com/trung-kho-nuoc-mam/), dùng để tham khảo cách cân bằng nước mắm, đường, nước và hành tỏi, kho lửa nhỏ. Bài An Châu có nội dung giới thiệu sản phẩm; không lấy tuyên bố quảng bá làm dữ kiện công thức. |

Nguồn an toàn thực phẩm tham khảo chung: [USDA FSIS – nhiệt độ an toàn cho thịt](https://ask.fsis.usda.gov/article/What-is-a-safe-internal-temperature-for-cooking-meat-and-poultry), [FDA – an toàn hải sản tươi và đông lạnh](https://www.fda.gov/food/buy-store-serve-safe-food/selecting-and-serving-fresh-and-frozen-seafood-safely), [FoodSafety.gov – bốn bước an toàn thực phẩm](https://www.foodsafety.gov/keep-food-safe/4-steps-to-food-safety). Role nguyên liệu dùng bên dưới đều nằm trong `INGREDIENT_GROUPS` của `backend/app/scripts/import_recipe_catalog.py`.

---

## BV863 · Thịt băm rang hành

- **Slug:** `thit-bam-rang-hanh`
- **Aliases:** Thịt heo băm rang hành; Thịt băm rang hành lá.
- **Nhóm:** Món mặn · rang/áp chảo · bữa trưa, bữa tối.
- **Khẩu phần:** 4 người.
- **Thời gian dự kiến:** sơ chế 10 phút, ướp 10 phút, nấu 15 phút; tổng khoảng 35 phút. Thời gian này cần thử bếp.
- **Trạng thái:** `editorial_draft`; `test_cook_status: not_tested`; `production_ready: false`.

### Nội dung Bếp Việt

**Mô tả:** Thịt vai băm rang cùng hành tím và hành lá đến khi tơi, thơm, áo nhẹ gia vị. Món mặn vừa, dễ ăn với cơm nóng và hợp những bữa cơm ngày thường.

**Thành phẩm:** Thịt chín đều, tơi thành hạt nhỏ, cạnh hơi vàng; hành thơm và còn màu xanh tươi, chảo không đọng nhiều nước hay dầu.

**Cách dùng:** Dọn nóng với cơm trắng, có thể ăn cùng canh rau hoặc dưa leo.

**Mẹo:** Chọn thịt vai có chút mỡ để thịt rang không khô; tách riêng đầu hành và phần lá để cho vào chảo đúng lúc; giảm nước mắm nếu hạt nêm đã mặn.

### Nguyên liệu dự kiến

| Nguyên liệu | Lượng | Đơn vị | Role | Ghi chú |
|---|---:|---|---|---|
| Thịt nạc vai xay | 500 | g | `meat` | Chọn thịt xay tươi, có chút mỡ. |
| Hành lá | 50 | g | `herb` | Tách phần đầu trắng và lá xanh. |
| Hành khô | 20 | g | `aromatic` | Bóc vỏ, thái mỏng. |
| Nước mắm | 15 | ml | `condiment` | Nêm vừa, có thể giảm tùy loại nước mắm. |
| Hạt nêm | 4 | g | `seasoning` | Gia giảm sau khi nếm. |
| Tiêu xay | 1 | g | `seasoning` | Chia một phần để ướp, một phần để hoàn thiện. |
| Dầu ăn | 12 | ml | `frying_oil` | Dùng vừa đủ để phi hành. |

Định lượng được biên tập giảm từ công thức cộng đồng; cần thử vị mặn và độ ráo trước khi chốt.

### Sơ chế

1. Ướp thịt với nước mắm, hạt nêm và một phần tiêu khoảng 10 phút trong ngăn mát.
2. Rửa hành lá, để ráo; thái riêng phần đầu trắng và lá xanh. Thái mỏng hành khô.

### Cách nấu

1. Làm nóng dầu, phi hành khô đến thơm vàng nhẹ rồi cho đầu hành trắng vào đảo nhanh.
2. Thêm thịt đã ướp, dùng sạn dằm nhỏ để thịt không vón cục. Rang lửa vừa, đảo đều đến khi thịt chín và nước trong chảo bay gần hết.
3. Nếm lại; cho hành lá xanh và phần tiêu còn lại vào đảo nhanh rồi tắt bếp.

### Bản tiếng Anh

- **Name:** Vietnamese Minced Pork Stir-Fried with Scallions.
- **Aliases:** Minced pork with scallions; Vietnamese pork and scallion stir-fry.
- **Category / type:** Savory dish; pan-fried family meal. **Meal:** Lunch, Dinner. **Difficulty:** Easy. **Servings:** 4.
- **Serving basis:** Four portions served with rice; adjust the fish sauce and seasoning granules to taste.
- **Description:** Minced pork shoulder is dry-fried with shallot and scallions until tender, fragrant and separated into small crumbles. Its balanced seasoning makes it an easy everyday dish to serve with rice.
- **Finished dish:** The pork is fully cooked, crumbly and lightly browned at the edges. The scallions remain fragrant and green, with little liquid or excess oil in the pan.
- **Serving:** Serve hot with steamed rice, a vegetable soup or cucumber.
- **Tips:** Choose pork shoulder with a little fat to prevent dryness. Add the white and green parts of the scallions at different stages. Reduce the fish sauce if the seasoning granules are salty.
- **Ingredients:** Ground pork shoulder — 500 g (`meat`); scallions — 50 g (`herb`); shallots — 20 g (`aromatic`); fish sauce — 15 ml (`condiment`); seasoning granules — 4 g (`seasoning`); ground black pepper — 1 g (`seasoning`); cooking oil — 12 ml (`frying_oil`).
- **Preparation:** Marinate the pork with fish sauce, seasoning granules and some pepper for about 10 minutes in the refrigerator. Rinse and dry the scallions; separate and slice the white and green parts. Thinly slice the shallot.
- **Cooking:** Heat the oil and fry the shallot until lightly golden and fragrant. Add the white scallion and stir briefly. Add the pork and break it up with a spatula. Dry-fry over medium heat until cooked and most liquid has evaporated. Taste, add the green scallion and remaining pepper, stir briefly and turn off the heat.
- **Allergens and safety:** Fish sauce contains fish; check product labels for other ingredients. Keep raw pork refrigerated while marinating and use separate boards and utensils for raw and cooked food. Cook ground pork to at least 71°C (160°F); refrigerate leftovers within 2 hours.
- **Editorial:** `editorial_draft`; `not_tested`; `production_ready: false`. Quantities and cooking time require a kitchen trial.
- **Visual brief for later image:** Photorealistic Vietnamese home-style minced pork with visibly separate browned crumbles and green scallion, served on one complete simple ceramic plate. Center the full plate in a landscape 16:9 transparent-alpha cutout, leave generous safe margins, natural food texture and restrained highlights; no table, props, extra dishes, text, logo, watermark or cropped rim.

---

## BV864 · Thịt heo hấp sả

- **Slug:** `thit-heo-hap-sa`
- **Aliases:** Thịt ba chỉ hấp sả; Thịt heo hấp sả gừng.
- **Nhóm:** Món mặn · hấp · bữa trưa, bữa tối.
- **Khẩu phần:** 4 người.
- **Thời gian dự kiến:** sơ chế 20 phút, ướp 15 phút, hấp khoảng 25 phút; tổng khoảng 60 phút. Thời gian hấp phụ thuộc độ dày miếng thịt và cần thử bếp.
- **Trạng thái:** `editorial_draft`; `test_cook_status: not_tested`; `production_ready: false`.

### Nội dung Bếp Việt

**Mô tả:** Ba chỉ hấp trên lớp sả, ướp gừng, tỏi và hành tím để giữ vị ngọt của thịt cùng mùi thơm dịu. Miếng thịt mềm, thơm, dùng với cơm hoặc rau cuốn đều hợp.

**Thành phẩm:** Thịt chín tới, lát cắt rõ lớp nạc mỡ, không còn phần sống ở giữa; sả và gừng thơm nhưng không át vị thịt.

**Cách dùng:** Để thịt nghỉ vài phút rồi thái lát. Dùng nóng với mắm tôm pha chanh hoặc nước chấm phù hợp, rau sống và cơm.

**Mẹo:** Chia thịt thành hai khối vừa xửng để hơi nóng lưu thông; không xếp thịt chồng dày; đo nhiệt ở phần dày nhất thay vì chỉ căn thời gian.

### Nguyên liệu dự kiến

| Nguyên liệu | Lượng | Đơn vị | Role | Ghi chú |
|---|---:|---|---|---|
| Thịt ba chỉ | 500 | g | `meat` | Cắt thành hai khối vừa xửng, không quá dày. |
| Sả | 50 | g | `aromatic` | Một phần băm, phần còn lại đập dập lót xửng. |
| Gừng | 20 | g | `aromatic` | Một nửa thái sợi, một nửa băm. |
| Hành tím | 30 | g | `aromatic` | Bóc vỏ, băm nhỏ. |
| Tỏi | 10 | g | `aromatic` | Bóc vỏ, băm nhỏ. |
| Ớt tươi | 1 | quả | `vegetable` | Tùy chọn, băm nhỏ. |
| Hạt nêm | 4 | g | `seasoning` | Gia giảm theo khẩu vị. |
| Muối | 2 | g | `seasoning` | Dùng lượng vừa phải. |
| Tiêu xay | 1 | g | `seasoning` | Dùng để ướp. |
| Mắm tôm | 30 | g | `dipping` | Tùy chọn khi dọn; có thể thay bằng loại nước chấm phù hợp. |
| Chanh | 1/2 | quả | `acid` | Dùng pha nước chấm nếu chọn mắm tôm. |

Định lượng sả, hành và gia vị được điều chỉnh theo khẩu phần bốn người; cần thử bếp để xác nhận thời gian hấp và độ thấm.

### Sơ chế

1. Rửa thịt dưới vòi nước sạch, thấm khô rồi chia thành hai khối. Có thể khứa nông vài đường ở mặt thịt dày để gia vị bám đều.
2. Rửa sả, đập dập phần cọng để lót xửng; băm phần non. Gọt gừng, thái sợi một phần và băm phần còn lại. Băm hành tím, tỏi và ớt.
3. Ướp thịt với gừng, sả băm, hành tím, tỏi, hạt nêm, muối và tiêu khoảng 15 phút trong ngăn mát.

### Cách nấu

1. Lót sả đập dập dưới xửng hấp, đặt thịt lên trên và đậy kín.
2. Hấp khi nước sôi mạnh khoảng 20–30 phút tùy độ dày. Kiểm tra phần thịt dày nhất đã chín đều; với miếng nguyên, hướng dẫn an toàn tham khảo là lõi đạt 63°C và nghỉ ít nhất 3 phút.
3. Lấy thịt ra, để nghỉ vài phút rồi thái lát. Pha mắm tôm với chanh nếu dùng làm nước chấm; dọn thịt khi còn nóng.

### Bản tiếng Anh

- **Name:** Vietnamese Pork Belly Steamed with Lemongrass.
- **Aliases:** Pork belly steamed with lemongrass; Vietnamese lemongrass-and-ginger steamed pork.
- **Category / type:** Savory dish; steamed family meal. **Meal:** Lunch, Dinner. **Difficulty:** Easy. **Servings:** 4.
- **Serving basis:** Four shared portions with rice or fresh greens; dipping sauce is optional.
- **Description:** Pork belly is steamed over lemongrass and seasoned with ginger, garlic and shallot. The gentle steaming preserves the pork’s natural flavor and gives it a fresh aromatic finish.
- **Finished dish:** The pork is cooked through and slices cleanly through its lean and fat layers. Lemongrass and ginger smell fragrant without overpowering the meat.
- **Serving:** Rest the pork briefly, then slice. Serve hot with rice, fresh greens and shrimp paste mixed with lime, or another suitable dipping sauce.
- **Tips:** Divide the pork into two pieces that fit the steamer, leave room for steam to circulate and avoid stacking the meat thickly. Check the center of the thickest piece instead of relying on time alone.
- **Ingredients:** Pork belly — 500 g (`meat`); lemongrass — 50 g (`aromatic`); ginger — 20 g (`aromatic`); shallots — 30 g (`aromatic`); garlic — 10 g (`aromatic`); fresh chili — 1 piece, optional (`vegetable`); seasoning granules — 4 g (`seasoning`); salt — 2 g (`seasoning`); ground black pepper — 1 g (`seasoning`); shrimp paste — 30 g, optional dip (`dipping`); lime — 1/2 fruit for the dip (`acid`).
- **Preparation:** Rinse and pat dry the pork, then divide it into two steamer-sized pieces. Lightly score the thicker surface if desired. Bruise some lemongrass for the steamer and mince the tender part. Peel and prepare the ginger, shallots, garlic and chili. Marinate the pork with the aromatics, seasoning granules, salt and pepper for 15 minutes in the refrigerator.
- **Cooking:** Line the steamer with bruised lemongrass, place the pork on top and cover. Steam over actively simmering water for about 20–30 minutes depending on thickness. Check that the center is cooked through; for an intact pork cut, the safety reference is 63°C (145°F) followed by a 3-minute rest. Rest briefly before slicing. Mix the optional shrimp-paste dip with lime and serve hot.
- **Allergens and safety:** Pork is the main animal protein. Shrimp paste contains crustaceans; omit it for a crustacean allergy and check the replacement sauce label. Keep raw pork chilled and separate from ready-to-eat food. For an intact pork cut, use a thermometer to reach 63°C and rest for 3 minutes.
- **Editorial:** `editorial_draft`; `not_tested`; `production_ready: false`. The steaming time and seasoning require a kitchen trial.
- **Visual brief for later image:** Photorealistic sliced Vietnamese steamed pork belly with visible tender lean-and-fat layers, a restrained lemongrass and ginger garnish, presented on one complete serving plate. Transparent-alpha landscape 16:9 cutout; show the entire plate with safe margins, natural soft light, no table, props, extra dishes, text, logo, watermark or cropped edges.

---

## BV865 · Cá bạc má hấp gừng

- **Slug:** `ca-bac-ma-hap-gung`
- **Aliases:** Cá hấp gừng; Cá bạc má hấp gừng cuốn bánh tráng.
- **Nhóm:** Món mặn · hải sản · hấp · bữa trưa, bữa tối.
- **Khẩu phần:** 4 người.
- **Thời gian dự kiến:** sơ chế 15 phút, chuẩn bị cá thấm gia vị 10 phút, hấp và hoàn thiện 20 phút; tổng khoảng 45 phút. Nguồn ghi 15 phút chuẩn bị/20 phút chế biến; thời gian ngấm là ước tính biên tập và cần thử bếp.
- **Trạng thái:** `editorial_draft`; `test_cook_status: not_tested`; `production_ready: false`.

### Nội dung Bếp Việt

**Mô tả:** Cá bạc má hấp cùng gừng, hành lá và tỏi để giữ vị ngọt tự nhiên của cá, điểm thêm chút cay nhẹ từ ớt. Dọn với rau sống, bánh tráng và chén nước mắm chua dịu cho bữa ăn thanh vị.

**Thành phẩm:** Cá chín, thịt còn ẩm và tách thớ dễ dàng; gừng thơm dịu, hành vừa chín, nước cá trong và không có mùi tanh nồng.

**Cách dùng:** Rưới ít mỡ hành lên cá. Ăn với cơm hoặc cuốn bánh tráng cùng rau sống, chấm nước mắm pha.

**Mẹo:** Làm sạch mang và ruột cá kỹ; khía nhẹ phần thân dày để cá chín đều; không hấp quá lâu vì thịt cá dễ bở.

### Nguyên liệu dự kiến

| Nguyên liệu | Lượng | Đơn vị | Role | Ghi chú |
|---|---:|---|---|---|
| Cá bạc má nhỏ | 5 | con | `seafood` | Làm sạch vảy, mang và ruột; chọn cá tươi. |
| Gừng | 20 | g | `aromatic` | Cạo vỏ, thái lát hoặc đập dập. |
| Hành lá | 50 | g | `herb` | Thái nhỏ; một phần dùng làm mỡ hành. |
| Tỏi | 10 | g | `aromatic` | Bóc vỏ, băm nhỏ. |
| Ớt tươi | 1 | quả | `vegetable` | Tùy chọn, thái lát. |
| Hạt nêm | 3 | g | `seasoning` | Dùng ướp cá và nêm mỡ hành. |
| Dầu ăn | 15 | ml | `frying_oil` | Dùng làm mỡ hành. |
| Nước mắm | 30 | ml | `condiment` | Dùng pha nước chấm. |
| Đường | 6 | g | `sweetener` | Cân vị nước chấm. |
| Chanh | 1 | quả | `acid` | Vắt lấy nước cốt, bỏ hạt. |
| Nước lọc | 30 | ml | `liquid` | Pha nước chấm, điều chỉnh theo độ mặn. |
| Rau sống ăn kèm | 150 | g | `accompaniment` | Rửa kỹ, để ráo. |
| Dưa leo | 1 | quả | `vegetable` | Rửa sạch, thái lát để cuốn. |

Nguồn dùng gừng khoảng 5 g và ghi khẩu phần 5 con cá cho bốn người; lượng gừng Bếp Việt tăng nhẹ để hương thơm rõ hơn. Định lượng này cần thử bếp, đặc biệt với kích thước cá và độ mặn nước chấm.

### Sơ chế

1. Cạo vảy, bỏ mang và ruột cá; rửa sạch, để ráo. Có thể khía nông hai đường ở phần thân dày.
2. Gọt gừng, thái lát và đập dập một phần. Băm tỏi, thái ớt và hành lá; để riêng phần hành làm mỡ hành.
3. Ướp cá với gừng, một ít dầu ăn và hạt nêm khoảng 10 phút. Pha nước mắm, nước cốt chanh, đường và nước lọc; thêm tỏi, ớt theo khẩu vị.

### Cách nấu

1. Xếp cá vào đĩa chịu nhiệt, đặt gừng lên trên rồi cho vào xửng khi nước đã sôi. Hấp khoảng 15 phút; cá lớn có thể cần thêm thời gian.
2. Làm nóng phần dầu còn lại, cho hành lá vào đảo nhanh với một ít hạt nêm rồi tắt bếp khi hành vừa xẹp.
3. Kiểm tra thịt cá ở phần dày nhất đã đục và dễ tách bằng nĩa; nếu có nhiệt kế, đạt khoảng 63°C. Rưới mỡ hành lên cá và dọn với rau, dưa leo, bánh tráng tùy chọn cùng nước chấm.

### Bản tiếng Anh

- **Name:** Vietnamese Ginger-Steamed Indian Mackerel.
- **Aliases:** Ginger-steamed mackerel; Vietnamese ginger-steamed Indian mackerel for rice-paper rolls.
- **Category / type:** Savory seafood dish; steamed. **Meal:** Lunch, Dinner. **Difficulty:** Moderate. **Servings:** 4.
- **Serving basis:** Five small fish shared by four people; serve with rice or fresh greens and rice paper.
- **Description:** Indian mackerel is steamed with ginger, scallion and garlic to preserve its naturally sweet flavor, with optional chili for gentle heat. Fresh greens, rice paper and a light fish-sauce dip make a fresh accompaniment.
- **Finished dish:** The fish is moist and cooked through, with flesh that separates easily. Ginger is fragrant, scallion is just wilted, and the juices remain clear without a strong fishy odor.
- **Serving:** Spoon a little scallion oil over the fish. Serve with rice, or roll it in rice paper with fresh greens and dip in seasoned fish sauce.
- **Tips:** Clean the gills and cavity thoroughly, score the thickest part lightly and avoid over-steaming because the fish can become soft and fall apart.
- **Ingredients:** Small Indian mackerel — 5 fish (`seafood`); ginger — 20 g (`aromatic`); scallions — 50 g (`herb`); garlic — 10 g (`aromatic`); fresh chili — 1 piece, optional (`vegetable`); seasoning granules — 3 g (`seasoning`); cooking oil — 15 ml (`frying_oil`); fish sauce — 30 ml (`condiment`); sugar — 6 g (`sweetener`); lime — 1 fruit (`acid`); water — 30 ml (`liquid`); fresh greens — 150 g (`accompaniment`); cucumber — 1 fruit (`vegetable`).
- **Preparation:** Scale the fish, remove the gills and cavity, rinse and drain. Lightly score the thickest part. Peel and prepare the ginger; mince the garlic, slice the chili and scallions, and reserve some scallion for the topping. Season the fish with ginger, a little oil and seasoning granules for about 10 minutes. Mix fish sauce, lime juice, sugar and water; add garlic and chili to taste.
- **Cooking:** Place the fish on a heatproof plate with ginger and steam over boiling water for about 15 minutes; larger fish may take longer. Warm the remaining oil, briefly soften the scallion with a little seasoning and turn off the heat. Check that the thickest flesh is opaque and flakes easily, or reaches about 63°C (145°F). Spoon the scallion oil over the fish and serve with greens, cucumber, optional rice paper and the dip.
- **Allergens and safety:** Fish and fish sauce contain fish. Check labels for other ingredients in prepared dipping sauces. Keep raw seafood separate from cooked food, thaw it in the refrigerator and cook finfish to 63°C (145°F), or until opaque and easily separated with a fork.
- **Editorial:** `editorial_draft`; `not_tested`; `production_ready: false`. Fish size, steaming time, ginger and dipping-sauce balance require a kitchen trial.
- **Visual brief for later image:** Photorealistic Vietnamese ginger-steamed Indian mackerel, showing one or two small whole silver fish with visible ginger and scallion on a complete oval ceramic serving plate. Keep the entire plate centered in a transparent-alpha 16:9 landscape cutout with generous margins; authentic moist steamed texture, natural color and no table, rice paper, utensils, extra dishes, text, logo, watermark or crop.

---

## BV866 · Trứng kho nước mắm

- **Slug:** `trung-kho-nuoc-mam`
- **Aliases:** Trứng kho mắm; Trứng luộc kho nước mắm.
- **Nhóm:** Món mặn · món trứng · kho · bữa trưa, bữa tối.
- **Khẩu phần:** 4 người.
- **Thời gian dự kiến:** sơ chế và luộc trứng 10 phút, kho khoảng 15 phút; tổng khoảng 25 phút. Nguồn FPT Shop dùng thời gian luộc khoảng 10 phút và kho đến khi sốt sánh; cần thử bếp để chốt độ thấm và thời gian.
- **Trạng thái:** `editorial_draft`; `test_cook_status: not_tested`; `production_ready: false`.

### Nội dung Bếp Việt

**Mô tả:** Trứng luộc bóc vỏ được kho nhẹ trong nước mắm pha đường, hành tỏi và chút nước đến khi phủ lớp sốt nâu bóng. Vị đậm vừa, dễ kết hợp với cơm nóng và rau luộc.

**Thành phẩm:** Trứng còn nguyên hình, lòng trắng thấm màu nâu hổ phách; sốt sánh nhẹ, mặn ngọt cân bằng, không khét hoặc quá mặn.

**Cách dùng:** Dọn nóng với cơm trắng và rau luộc; rắc hành lá, tiêu trước khi ăn.

**Mẹo:** Ngâm trứng luộc vào nước mát trước khi bóc; cho trứng vào khi sốt sôi nhẹ rồi lăn nhẹ để sốt bám đều; nêm nước mắm từ từ.

### Nguyên liệu dự kiến

| Nguyên liệu | Lượng | Đơn vị | Role | Ghi chú |
|---|---:|---|---|---|
| Trứng gà | 6 | quả | `protein` | Rửa sạch trước khi luộc. |
| Nước mắm | 20 | ml | `condiment` | Điều chỉnh theo độ mặn của nhãn hàng. |
| Đường | 8 | g | `sweetener` | Cân vị mặn, tạo màu nhẹ. |
| Nước lọc | 100 | ml | `liquid` | Pha sốt kho. |
| Hành tím | 15 | g | `aromatic` | Bóc vỏ, băm nhỏ. |
| Tỏi | 5 | g | `aromatic` | Bóc vỏ, băm nhỏ. |
| Hành lá | 15 | g | `herb` | Thái nhỏ, cho vào cuối. |
| Ớt tươi | 1 | quả | `vegetable` | Tùy chọn, thái lát. |
| Tiêu xay | 1 | g | `seasoning` | Rắc khi hoàn thiện. |
| Dầu ăn | 10 | ml | `frying_oil` | Dùng phi hành tỏi. |

Định lượng trứng được điều chỉnh thành sáu quả cho bốn người; tỷ lệ nước mắm, đường, nước là mức khởi đầu của Bếp Việt, cần thử vị và độ mặn thực tế.

### Sơ chế

1. Cho trứng vào nồi nước nguội, đun sôi nhẹ và luộc đến khi lòng trắng, lòng đỏ chín chắc, khoảng 9–10 phút. Ngâm nước mát rồi bóc vỏ.
2. Băm hành tím và tỏi; thái hành lá, ớt. Hòa nước mắm, đường và nước lọc.

### Cách nấu

1. Làm nóng dầu, phi hành tím và tỏi trên lửa nhỏ đến thơm, không để sẫm màu.
2. Đổ hỗn hợp nước mắm vào, đun sôi nhẹ rồi cho trứng vào. Lăn trứng nhẹ để phủ sốt.
3. Kho lửa nhỏ khoảng 10–15 phút đến khi trứng ngả màu và sốt sánh nhẹ. Nếm lại, thêm ớt nếu dùng; rắc hành lá và tiêu rồi tắt bếp.

### Bản tiếng Anh

- **Name:** Vietnamese Eggs Braised in Fish Sauce.
- **Aliases:** Fish-sauce braised eggs; boiled eggs simmered in Vietnamese fish sauce.
- **Category / type:** Savory egg dish; braised. **Meal:** Lunch, Dinner. **Difficulty:** Easy. **Servings:** 4.
- **Serving basis:** Six eggs shared among four people, served with rice and vegetables.
- **Description:** Peeled boiled eggs are gently simmered in a balanced fish-sauce, sugar and aromatics mixture until coated with a light amber glaze. The savory-sweet flavor pairs well with rice and boiled greens.
- **Finished dish:** The eggs remain whole and evenly coated in an amber-brown glaze. The sauce is lightly thickened and balanced, never scorched or overly salty.
- **Serving:** Serve warm with steamed rice and boiled greens; finish with scallion and black pepper.
- **Tips:** Cool the boiled eggs before peeling. Add the eggs once the sauce is gently simmering and turn them carefully so the sauce coats the surface. Season with fish sauce gradually.
- **Ingredients:** Chicken eggs — 6 (`protein`); fish sauce — 20 ml (`condiment`); sugar — 8 g (`sweetener`); water — 100 ml (`liquid`); shallot — 15 g (`aromatic`); garlic — 5 g (`aromatic`); scallion — 15 g (`herb`); fresh chili — 1 piece, optional (`vegetable`); ground black pepper — 1 g (`seasoning`); cooking oil — 10 ml (`frying_oil`).
- **Preparation:** Rinse the eggs. Add them to cool water, bring to a gentle boil and cook until both white and yolk are firm, about 9–10 minutes. Cool and peel. Mince the shallot and garlic; slice the scallion and optional chili. Stir the fish sauce, sugar and water together.
- **Cooking:** Warm the oil and gently fry the shallot and garlic until fragrant without browning them deeply. Pour in the fish-sauce mixture and bring it to a gentle simmer. Add the eggs and turn them carefully to coat. Simmer over low heat for about 10–15 minutes until the eggs take on color and the sauce lightly thickens. Taste, add chili if using, finish with scallion and pepper, then turn off the heat.
- **Allergens and safety:** Contains egg and fish (fish sauce). Check packaged sauces for additional allergens. Cook eggs until the white and yolk are firm, use clean utensils and refrigerate leftovers within 2 hours.
- **Editorial:** `editorial_draft`; `not_tested`; `production_ready: false`. The egg quantity, seasoning ratio and braising time require a kitchen trial.
- **Visual brief for later image:** Photorealistic whole boiled eggs braised in a restrained amber fish-sauce glaze with a little scallion and pepper, in one complete small Vietnamese ceramic bowl or shallow dish. Center the whole vessel in a transparent-alpha landscape 16:9 cutout with safe margins; eggs intact and clearly visible, sauce shallow rather than soupy, no table, props, extra dishes, cut egg halves, text, logo, watermark or cropped rim.

---

## Ghi chú trước khi tạo ảnh

Không có ảnh nào được tạo hoặc đưa vào dự án trong bước nghiên cứu này. Mỗi ảnh sau này cần đúng món, nền alpha thật, toàn bộ đĩa/bát nằm trọn trong khung 16:9, không chữ hoặc watermark. Trước khi chuyển món khỏi `editorial_draft`, cần thử bếp, kiểm tra lại định lượng/thời gian, ảnh và bản dịch EN.
