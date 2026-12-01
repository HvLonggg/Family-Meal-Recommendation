"""Nạp kho món thật (bản chụp frontend/public/data/recipe-catalog.json) vào SQLite cho bài
đánh giá Chú Rồng, để kiểm tra trên đúng dữ liệu người dùng gặp ở production."""

from __future__ import annotations

import json
from decimal import Decimal
from pathlib import Path
from typing import Any

from sqlalchemy.orm import Session

from app.modules.recipes.models import Recipe, RecipeIngredient, RecipeStep
from app.modules.recipes.search import normalize_search

SNAPSHOT = Path(__file__).resolve().parents[2] / "frontend/public/data/recipe-catalog.json"


def _int(value: Any, default: int = 0) -> int:
    try:
        return int(float(value))
    except (TypeError, ValueError):
        return default


def load_snapshot(session: Session, path: Path = SNAPSHOT) -> int:
    items = json.loads(path.read_text(encoding="utf-8"))["data"]
    for item in items:
        content = dict(item.get("content") or {})
        tags = content.get("tags")
        # Giống trình nhập kho: thẻ dạng danh sách được chuẩn hóa thành {"keywords": [...]}.
        if isinstance(tags, list):
            content["tags"] = {"keywords": [tag for tag in tags if isinstance(tag, str)]}
        elif not isinstance(tags, dict):
            content["tags"] = {}
        aliases = content.get("aliases") or []
        recipe = Recipe(
            slug=item["slug"],
            name=item["name"],
            excerpt=item.get("excerpt") or "",
            region=item.get("region") or "",
            category=item.get("category") or "",
            difficulty=item.get("difficulty") or "Vừa",
            prep_minutes=_int(item.get("prep_minutes")),
            cook_minutes=_int(item.get("cook_minutes")),
            base_servings=_int(item.get("base_servings"), 4),
            image_path=item.get("image_path") or "",
            image_alt=item.get("image_alt") or "",
            serving=item.get("serving") or "",
            tip=item.get("tip") or "",
            source_name=item.get("source_name") or "",
            source_url=item.get("source_url") or "",
            status="published",
            catalog_id=item.get("catalog_id"),
            content=content,
            search_text=normalize_search(
                " ".join([item["name"], item.get("excerpt") or "", item.get("category") or ""])
                + " "
                + " ".join(map(str, aliases))
            ),
        )
        for position, row in enumerate(item.get("ingredients") or [], start=1):
            amount = row.get("amount")
            recipe.ingredients.append(
                RecipeIngredient(
                    group_name=row.get("group_name") or "Nguyên liệu chính",
                    name=row["name"],
                    amount=Decimal(str(amount)) if amount not in (None, "") else None,
                    unit=row.get("unit") or "",
                    note=row.get("note"),
                    scalable=bool(row.get("scalable", True)),
                    position=_int(row.get("position"), position),
                )
            )
        for row in item.get("steps") or []:
            recipe.steps.append(
                RecipeStep(
                    step_type=row.get("step_type") or "thuc_hien",
                    content=row["content"],
                    position=_int(row.get("position")),
                )
            )
        session.add(recipe)
    session.commit()
    return len(items)
