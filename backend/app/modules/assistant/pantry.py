"""Gợi ý món theo nguyên liệu người dùng đang có ("nhà còn thịt ba chỉ, trứng, cà chua").

Hai việc, chạy hoàn toàn trong máy chủ:

- ``detect``: nhận ra lời kể nguyên liệu (có dấu hoặc không dấu, có định lượng "2 quả", "300g",
  nối bằng dấu phẩy/"và"/"với", gõ sai nhẹ) và tách thành danh sách nguyên liệu.
- ``rank``: xếp món trong kho theo độ phủ nguyên liệu chính của món (gia vị cơ bản như mắm,
  muối, đường, dầu, hành, tỏi coi như nhà nào cũng có) và chỉ rõ món còn thiếu gì.
"""

from __future__ import annotations

import difflib
import re
from collections.abc import Iterable
from dataclasses import dataclass
from functools import lru_cache
from typing import TYPE_CHECKING

from app.modules.assistant import tips
from app.modules.recipes.search import normalize_search

if TYPE_CHECKING:
    from app.modules.assistant.engine import RecipeEntry


def _wordset(text: str) -> frozenset[str]:
    return frozenset(text.split())


@dataclass(frozen=True, slots=True)
class Item:
    """Một nguyên liệu người dùng có: ``norm`` để so khớp, ``label`` giữ cách viết của họ."""

    norm: str
    label: str


# Chữ bỏ dấu trùng nhau giữa các nguyên liệu khác hẳn: dứa/dừa/dưa, bò/bơ, cá/cà, mè/me.
_HOMOGRAPHS = frozenset(("dua", "bo", "ca", "me", "mi"))


def _accent_ok(item: Item, need_label: str) -> bool:
    """Người dùng gõ có dấu "dứa" thì không khớp "nước cốt dừa"."""
    words = tips.words(item.label)
    if len(words) != 1 or item.norm not in _HOMOGRAPHS or not tips.has_accents(item.label):
        return True
    return words[0] in tips.words(need_label)


@dataclass(frozen=True, slots=True)
class Match:
    entry: RecipeEntry
    # Nguyên liệu của người dùng mà món dùng tới (theo cách viết của người dùng).
    used: tuple[str, ...]
    # Nguyên liệu chính của món mà người dùng chưa có (tên như trong công thức).
    missing: tuple[str, ...]
    coverage: float
    score: float

    @property
    def good(self) -> bool:
        """Món nấu được ngay hoặc chỉ cần mua thêm ít thứ."""
        return len(self.missing) <= 2 and self.coverage >= 0.5


# ---------------------------------------------------------------------------
# Gia vị/rau thơm cơ bản: không tính là nguyên liệu chính, không bắt người dùng mua thêm.
# ---------------------------------------------------------------------------
_STAPLE_TEXT = """
dau an|dau thuc vat|dau mau dieu|dau dieu|dau me|dau hao|dau hao chay|muoi|muoi hat|nuoc mam|
nuoc mam chay|duong|hanh|hanh tim|hanh kho|hanh la|hanh phi|hanh tam|toi|tieu|tieu xay|tieu den|
hat tieu|hat nem|hat nem chay|bot ngot|mi chinh|nuoc|nuoc loc|nuoc nau|nuoc che bien|nuoc am|
nuoc nong|nuoc soi|nuoc lanh|nuoc pha|nuoc hoa|nuoc ngam|nuoc mau|nuoc thang|nuoc tuong|xi dau|
giam|giam gao|ot|gung|sa|chanh|nuoc cot chanh|bot nang|bot bap|mo heo|mo lon|ruou|rau thom|
rau mui|ngo ri|ngo gai|mui tau|rau ram|thi la|rau hung|hung|tia to|kinh gioi|rau song|me rang|
me trang|vung|vung trang|lac rang|dau phong rang|tuong ot|sa te|ngu vi huong|bot canh|bot ot|
da vien|nuoc da|la chanh|bot tieu|rau gia vi|duong cat|duong phen|ot bot|toi phi|bot nem
"""
_STAPLES = frozenset(part.strip() for part in _STAPLE_TEXT.split("|") if part.strip())
# Bắt đầu bằng gia vị nhưng là nguyên liệu thật: ớt chuông, hành tây, chanh dây, ngô ngọt…
_NOT_STAPLE = ("ot chuong", "hanh tay", "chanh day", "toi tay", "duong thot not", "sa ot")


def is_staple(name: str) -> bool:
    """``name`` đã bỏ dấu (normalize_search)."""
    if name.startswith(_NOT_STAPLE):
        return False
    if name.endswith(" cham") or name in _STAPLES:
        return True
    words = name.split()
    # "Tỏi băm", "ớt tươi", "gừng tươi", "nước mắm ngon": gia vị kèm mô tả ("nước" thì phải đúng
    # nguyên chữ: "nước dừa tươi" là nguyên liệu).
    return any(
        " ".join(words[:size]) in _STAPLES - {"nuoc"} for size in (3, 2, 1) if len(words) > size
    )


# ---------------------------------------------------------------------------
# So khớp nguyên liệu người dùng với nguyên liệu trong công thức.
# ---------------------------------------------------------------------------
# Cách gọi khác nhau của cùng một thứ (đã bỏ dấu).
_SYNONYMS = (
    ("ba roi", "ba chi"),
    ("thit lon", "thit heo"),
    ("suon lon", "suon heo"),
    ("mo lon", "mo heo"),
    ("dau hu", "dau phu"),
    ("tau hu", "dau phu"),
    ("dua chuot", "dua leo"),
    ("cai bap", "bap cai"),
    ("trung ga ta", "trung ga"),
    ("lac", "dau phong"),
    # "Bánh mì" không phải "mì" (sợi).
    ("banh mi", "banhmi"),
)
# Tiếng Anh -> tên tiếng Việt (đã bỏ dấu) để so với kho món.
_ENGLISH = {
    "eggs": "trung",
    "egg": "trung",
    "tomatoes": "ca chua",
    "tomato": "ca chua",
    "pork belly": "thit ba chi",
    "minced pork": "thit heo xay",
    "ground pork": "thit heo xay",
    "pork ribs": "suon heo",
    "pork": "thit heo",
    "chicken": "thit ga",
    "beef": "thit bo",
    "fish": "ca",
    "shrimp": "tom",
    "shrimps": "tom",
    "prawns": "tom",
    "prawn": "tom",
    "tofu": "dau phu",
    "mushrooms": "nam",
    "mushroom": "nam",
    "potatoes": "khoai tay",
    "potato": "khoai tay",
    "carrots": "ca rot",
    "carrot": "ca rot",
    "onions": "hanh tay",
    "onion": "hanh tay",
    "cabbage": "bap cai",
    "squid": "muc",
    "crab": "cua",
    "duck": "vit",
    "pumpkin": "bi do",
    "eggplant": "ca tim",
    "cucumber": "dua leo",
    "rice": "gao",
    "morning glory": "rau muong",
    "bean sprouts": "gia do",
    "garlic": "toi",
    "ginger": "gung",
    "lemongrass": "sa",
    "rice noodles": "bun",
    "noodles": "mi",
    "bok choy": "cai thia",
    "okra": "dau bap",
    "bitter melon": "muop dang",
    "spring onion": "hanh la",
    "pineapple": "dua",
}
# Nhóm đạm/nguyên liệu lớn: "thịt gà" của người dùng khớp "gà ta làm sạch" của công thức.
# Thứ tự quan trọng: trứng trước gà ("trứng gà"), heo sau cùng ("sườn bò" là bò).
_GROUPS: tuple[tuple[str, tuple[str, ...]], ...] = (
    ("trung", ("trung", "trungga", "trungvit", "trungcut")),
    ("dauphu", ("dauphu",)),
    ("nam", ("nam",)),
    ("bo", ("bo", "bap bo", "than bo")),
    ("ga", ("ga",)),
    ("vit", ("vit",)),
    ("ca", ("ca",)),
    ("tom", ("tom",)),
    ("muc", ("muc",)),
    ("cua", ("cua",)),
    ("heo", ("heo", "ba chi", "nac vai", "thit nac", "suon", "gio heo", "chan gio", "thit xay")),
)
# Dạng chung của nhóm (bỏ chữ "thịt", "tươi", "làm sạch"…): có "gà" là khớp mọi món gà.
_GENERIC = {key: frozenset(words) for key, words in _GROUPS}
_GENERIC["heo"] = frozenset(("heo", "thit xay"))
_DESCRIPTORS = re.compile(
    r"(?:^| )(?:lam sach|bo vo|chat mieng|nguyen con|dong lanh|cong nghiep|thit|tuoi|ta|song)"
    r"(?= |$)"
)
# Từ quá chung: một chữ này trong công thức không đủ để coi là người dùng đã có.
_WEAK_TOKENS = _wordset("thit rau nuoc bot la cu qua hat dau")


@lru_cache(maxsize=8192)
def canon(text: str) -> str:
    """Tên nguyên liệu đã bỏ dấu -> dạng chuẩn để so khớp (đổi từ đồng nghĩa, gộp từ ghép)."""
    from app.modules.assistant.engine import _fuse

    padded = f" {text} "
    for source, target in _SYNONYMS:
        padded = padded.replace(f" {source} ", f" {target} ")
    return _fuse(padded.strip())


def _group(phrase: str) -> str | None:
    padded = f" {phrase} "
    for key, words in _GROUPS:
        if any(f" {word} " in padded for word in words):
            return key
    return None


def _generic(phrase: str, group: str) -> bool:
    core = " ".join(_DESCRIPTORS.sub(" ", phrase).split())
    return core in _GENERIC[group]


def _subsequence(needle: list[str], hay: list[str]) -> bool:
    """``needle`` xuất hiện theo đúng thứ tự trong ``hay`` (có thể xen từ khác)."""
    position = 0
    for word in hay:
        if position < len(needle) and word == needle[position]:
            position += 1
    return bool(needle) and position == len(needle)


@lru_cache(maxsize=65536)
def matches(have: str, need: str) -> bool:
    """Nguyên liệu người dùng có (``have``) dùng được cho nguyên liệu công thức (``need``).

    Cả hai đã qua ``canon``."""
    have_words, need_words = have.split(), need.split()
    # Tiếng Việt đặt chữ chính trước: "tôm" khớp "tôm sú", "thịt xay" khớp "thịt heo xay",
    # nhưng "cải xanh" không khớp "bông cải xanh".
    head = need_words[1:2] if need_words[0] in _WEAK_TOKENS else need_words[:1]
    if have_words[0] in (need_words[0], *head) and _subsequence(have_words, need_words):
        return True
    # Công thức cần "cà chua", người dùng có "cà chua bi".
    if have_words[: len(need_words)] == need_words and (
        len(need_words) >= 2 or need_words[0] not in _WEAK_TOKENS
    ):
        return True
    group = _group(have)
    return (
        group is not None
        and group == _group(need)
        and (_generic(have, group) or _generic(need, group))
    )


# ---------------------------------------------------------------------------
# Tách danh sách nguyên liệu trong tin nhắn.
# ---------------------------------------------------------------------------
_CUES = tuple(
    phrase.split()
    for phrase in sorted(
        (
            "tu lanh con",
            "tu lanh co",
            "tu lanh chi con",
            "tu lanh dang co",
            "tu lanh nha minh con",
            "tu lanh nha minh co",
            "trong tu lanh co",
            "trong tu lanh con",
            "trong tu lanh",
            "nha con",
            "nha co",
            "nha minh con",
            "nha minh co",
            "nha toi con",
            "nha toi co",
            "nha em con",
            "nha em co",
            "nha dang co",
            "nha chi con",
            "nha chi co",
            "minh co",
            "toi co",
            "em co",
            "tui co",
            "to co",
            "minh con",
            "toi con",
            "em con",
            "tui con",
            "minh dang co",
            "toi dang co",
            "minh chi co",
            "toi chi co",
            "minh chi con",
            "toi chi con",
            "con co",
            "chi con",
            "chi co",
            "dang co",
            "san co",
            "co san",
            "nguyen lieu gom",
            "nguyen lieu co",
            "nguyen lieu",
            "tan dung",
            "nau gi tu",
            "lam gi tu",
            "nau gi voi",
            "lam gi voi",
            "nau mon gi voi",
            "nau mon gi tu",
            "nau duoc gi voi",
            "nau duoc gi tu",
            "i have",
            "i ve got",
            "ive got",
            "i got",
            "we have",
            "i only have",
            "cook with",
            "make with",
            "in my fridge",
        ),
        key=lambda phrase: -len(phrase),
    )
)
# Đầu câu "Có đậu phụ với nấm", "Còn mỗi gói mì": vẫn là kể nguyên liệu (cần thêm bằng chứng).
_LEADING_CUES = ("co", "con")
# Hết danh sách nguyên liệu khi gặp phần hỏi ("thì nấu gì", "làm gì ăn", "gợi ý giúp").
_STOPS = tuple(
    phrase.split()
    for phrase in (
        "thi",
        "thoi thi",
        "nen",
        "nau",
        "lam",
        "an",
        "goi y",
        "de xuat",
        "co the",
        "duoc khong",
        "giup",
        "what",
        "how",
        "can",
        "should",
        "could",
        "any",
        "ideas",
        "suggest",
        "recipe",
        "recipes",
        "for",
        "cho bua",
        "bua",
        "toi nay",
        "trua nay",
        "sang nay",
        "hom nay",
    )
)
_SEPARATORS = frozenset(("va", "voi", "and", "with", "cung", "hoac", "or", "plus", "|"))
_FILLERS = _wordset(
    "con co it mot moi vai may chut nua them some a an the few little chi tam khoang nhung"
)
# Từ đệm cuối cụm, so theo chữ gốc: "đó" là từ đệm nhưng "đỏ" (bí đỏ) thì không.
_TRAILING = _wordset("nữa thôi à nhé nha đấy rồi còn ít đó nè hà nua thoi a nhe day roi con it ne")
_UNITS = _wordset(
    "qua trai cu goi hop mieng lat nhanh tep chen bat muong lang kg g gr gram grams ml lit l "
    "chai tui vi khay cay bo con cai lon mo kilo can pack"
)
# Đơn vị bỏ được cả khi không có số đứng trước ("quả trứng", "gói mì"); "bó/con/cái/lon/cây" thì
# không, vì trùng chữ với nguyên liệu (bò, cải, lợn) hoặc từ thường.
_BARE_UNITS = _wordset("qua trai cu goi hop mieng lat nhanh tep chen bat khay vi tui")
_NUMBER_WORDS = _wordset("mot hai ba bon nam sau bay tam chin muoi nua vai may it")
_NUMBER = re.compile(r"^\d+(?:[a-z]+)?$")
_SPLIT = re.compile(r"[,;\n/+&.?!:()]+")


def _tokens(message: str) -> list[tuple[str, str]]:
    """(chữ gốc, chữ bỏ dấu); dấu câu thành "|" để giữ ranh giới giữa các nguyên liệu."""
    tokens: list[tuple[str, str]] = []
    for index, chunk in enumerate(_SPLIT.split(message)):
        if index:
            tokens.append(("|", "|"))
        for word in tips.words(chunk.replace("'", " ")):
            for part in normalize_search(word).split():
                tokens.append((word if part == normalize_search(word) else part, part))
    return tokens


def _at(norms: list[str], start: int, phrase: list[str]) -> bool:
    return norms[start : start + len(phrase)] == phrase


def _clean(chunk: list[tuple[str, str]]) -> list[tuple[str, str]]:
    """Bỏ định lượng và từ đệm ở đầu/cuối: "2 quả trứng" -> "trứng", "ít rau muống" -> …"""
    words = list(chunk)
    changed = True
    while words and changed:
        changed = False
        head = words[0][1]
        nxt = words[1][1] if len(words) > 1 else ""
        if _NUMBER.match(head) or (head in _NUMBER_WORDS and nxt in _UNITS):
            words = words[1:]
            if words and words[0][1] in _UNITS and len(words) > 1:
                words = words[1:]
            changed = True
        elif (head in _FILLERS or head in _BARE_UNITS or words[0][0] == "cả") and len(words) > 1:
            words = words[1:]
            changed = True
    while len(words) > 1 and (
        words[-1][0] in _TRAILING
        or _NUMBER.match(words[-1][1])
        or (words[-1][1] in _UNITS and len(words) > 2 and _NUMBER.match(words[-2][1]))
    ):
        words = words[:-1]
        if words and _NUMBER.match(words[-1][1]) and len(words) > 1:
            words = words[:-1]
    return words


# Không phải nguyên liệu dù đứng sau "nhà có/còn": "nhà có 4 người", "còn bé"…
_NOT_ITEMS = _wordset(
    "nguoi suat phan khach be tre con nho gia dinh thanh vien people persons servings kids "
    "thoi gian phut gio tien"
)


def _english(norm: str) -> str | None:
    if norm in _ENGLISH:
        return _ENGLISH[norm]
    if norm.endswith("es") and norm[:-2] in _ENGLISH:
        return _ENGLISH[norm[:-2]]
    if norm.endswith("s") and norm[:-1] in _ENGLISH:
        return _ENGLISH[norm[:-1]]
    return None


def vocabulary(catalog: Iterable[RecipeEntry]) -> frozenset[str]:
    """Tên nguyên liệu (đã bỏ dấu) có trong kho, dùng để nhận ra và sửa lỗi gõ."""
    return frozenset(name for entry in catalog for name in entry.ingredients if name)


def _recognize(norm: str, vocab: frozenset[str], canon_vocab: frozenset[str]) -> str | None:
    """Dạng chuẩn của một nguyên liệu, hoặc None nếu không giống nguyên liệu nào."""
    english = _english(norm)
    if english:
        return english
    if norm in vocab or is_staple(norm):
        return norm
    if _NOT_ITEMS & set(norm.split()):
        return None
    if len(norm) >= 4:
        # Gõ sai nhẹ ("ca chau", "dau phuj"): sửa về tên nguyên liệu gần nhất, cùng số chữ.
        close = difflib.get_close_matches(norm, list(vocab), n=1, cutoff=0.84)
        group = _group(canon(norm))
        # "cá hồi" là một loại cá (giữ nguyên), "ca chau" mới là gõ sai của "cà chua".
        if (
            close
            and len(close[0].split()) == len(norm.split())
            and (
                group is None
                or _group(canon(close[0])) != group
                or difflib.SequenceMatcher(None, norm, close[0]).ratio() >= 0.92
            )
        ):
            return close[0]
    canonical = canon(norm)
    if _group(canonical) is not None:
        return norm
    if any(matches(canonical, need) for need in canon_vocab):
        return norm
    return None


def _split_items(stream: list[tuple[str, str]]) -> list[list[tuple[str, str]]]:
    chunks: list[list[tuple[str, str]]] = [[]]
    for token in stream:
        if token[1] in _SEPARATORS:
            chunks.append([])
        else:
            chunks[-1].append(token)
    return [chunk for chunk in chunks if chunk]


def _segment(norms: list[str], start: int) -> int:
    """Vị trí kết thúc danh sách nguyên liệu bắt đầu từ ``start``."""
    for index in range(start, len(norms)):
        if any(_at(norms, index, stop) for stop in _STOPS):
            return index
    return len(norms)


@dataclass(frozen=True, slots=True)
class Request:
    items: tuple[Item, ...]
    # Có lời kể rõ ("nhà còn", "tủ lạnh có", "I have") hay chỉ là danh sách kèm câu hỏi.
    explicit: bool


def detect(message: str, catalog: list[RecipeEntry], *, asks_dishes: bool) -> Request | None:
    """Nguyên liệu người dùng kể là đang có; None nếu tin nhắn không phải kiểu đó."""
    tokens = _tokens(message)
    norms = [norm for _, norm in tokens]
    if not norms:
        return None
    start: int | None = None
    explicit = False
    for index in range(len(norms)):
        cue = next((cue for cue in _CUES if _at(norms, index, cue)), None)
        if cue is not None:
            start, explicit = index + len(cue), True
            break
    if start is None and norms[0] in _LEADING_CUES:
        start = 1
    if start is None:
        start = 0
    end = _segment(norms, start)
    vocab = vocabulary(catalog)
    display = {
        norm: name.strip().lower()
        for entry in catalog
        for norm, name in zip(entry.ingredients, entry.ingredient_names, strict=False)
    }
    canon_vocab = frozenset(canon(name) for name in vocab if not is_staple(name))
    items: list[Item] = []
    for chunk in _split_items(tokens[start:end]):
        cleaned = _clean(chunk)
        if not cleaned or len(cleaned) > 5:
            continue
        norm = " ".join(norm for _, norm in cleaned)
        if norm in _FILLERS or norm in _UNITS:
            continue
        recognized = _recognize(norm, vocab, canon_vocab)
        if recognized is None:
            continue
        label = " ".join(word for word, _ in cleaned)
        if _english(norm) is None and recognized in display and not tips.has_accents(label):
            # Gõ không dấu hoặc gõ sai nhẹ: hiển thị đúng tên nguyên liệu như trong kho.
            label = display[recognized]
        if all(item.norm != recognized for item in items):
            items.append(Item(norm=recognized, label=label))
    if not items:
        return None
    main = [item for item in items if not is_staple(item.norm)]
    if not main:
        return None
    if explicit or (start == 1 and (len(items) >= 2 or asks_dishes)):
        return Request(items=tuple(items), explicit=explicit)
    if asks_dishes and len(main) >= 2:
        return Request(items=tuple(items), explicit=False)
    return None


# ---------------------------------------------------------------------------
# Xếp món theo độ phủ nguyên liệu.
# ---------------------------------------------------------------------------
def main_ingredients(entry: RecipeEntry) -> list[tuple[str, str]]:
    """(dạng chuẩn, tên hiển thị) của nguyên liệu chính, đã bỏ gia vị cơ bản và trùng lặp."""
    labels = entry.ingredient_names or entry.ingredients
    seen: set[str] = set()
    mains: list[tuple[str, str]] = []
    for norm, label in zip(entry.ingredients, labels, strict=False):
        if not norm or is_staple(norm):
            continue
        key = canon(norm)
        if key in seen:
            continue
        seen.add(key)
        mains.append((key, label.strip().lower() if label != norm else label))
    return mains


def _name_hits(entry: RecipeEntry, items: list[str]) -> int:
    name = canon(entry.name_norm).split()
    return sum(1 for item in items if _subsequence(item.split(), name))


def rank(items: Iterable[Item], pool: Iterable[RecipeEntry]) -> list[Match]:
    """Món dùng được ít nhất một nguyên liệu chính của người dùng, tốt nhất trước."""
    wanted = [item for item in items if not is_staple(item.norm)]
    if not wanted:
        return []
    haves = [canon(item.norm) for item in wanted]
    results: list[Match] = []
    for entry in pool:
        mains = main_ingredients(entry)
        if not mains:
            continue
        covered = [
            [
                index
                for index, (item, have) in enumerate(zip(wanted, haves, strict=True))
                if matches(have, need) and _accent_ok(item, label)
            ]
            for need, label in mains
        ]
        used_index = {index for hits in covered for index in hits}
        if not used_index:
            continue
        used = [item.label for index, item in enumerate(wanted) if index in used_index]
        missing = tuple(label for (_, label), hits in zip(mains, covered, strict=True) if not hits)
        coverage = (len(mains) - len(missing)) / len(mains)
        score = (
            1.2 * len(used) / len(wanted)
            + coverage
            + 0.25 * _name_hits(entry, haves) / len(wanted)
            - 0.08 * len(missing)
            - (0.3 if len(entry.ingredients) > 14 else 0.0)
        )
        results.append(
            Match(
                entry=entry,
                used=tuple(used),
                missing=missing,
                coverage=round(coverage, 3),
                score=round(score, 4),
            )
        )
    results.sort(key=lambda match: (-match.score, len(match.missing), match.entry.minutes))
    return results
