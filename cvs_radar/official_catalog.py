"""Every product the chains' own catalogues list, for the new-products page.

`official_kcal.csv` keeps only rows that state calories, because that is all
it is for. The new-products page needs every listed product, calories or not,
plus the price and photo the catalogue shows. Same two catalogues, same daily
fetch (`scripts/fetch_official_kcal.py`), separate file so the calorie cache
and its matching rules stay exactly as they were.

"New" means first seen in a catalogue, the same rule leibulei.tw uses: the
catalogues give no launch date. Rows already listed when tracking started have
an unknown age, so they are never new:

- calorie tracking started on HISTORY_START; rows first seen that day are old.
- this file starts on its first run; rows then listed that the calorie cache
  never saw get a blank `first_seen` (unknown), not that day's date.
"""

from __future__ import annotations

import csv
import os
import re
import tempfile
import xml.etree.ElementTree as ET
from dataclasses import dataclass
from datetime import date, timedelta
from pathlib import Path
from typing import Iterable

from cvs_radar.official_kcal import OfficialItem, normalize_name

ROOT = Path(__file__).resolve().parent.parent
OFFICIAL_CATALOG_PATH = ROOT / "data" / "labels" / "official_catalog.csv"
CATALOG_FIELDS = ("brand", "official_name", "price", "image_url", "kcal", "first_seen", "last_seen")

# First day of official_kcal.csv: everything listed then was already on sale.
HISTORY_START = "2026-09-26"
NEW_WINDOW_DAYS = 30

# 7-11 gives `images/light_1375.png`; the folder is per category and is not in
# the feed. Mapped from photo URLs already in product_images.csv. A prefix not
# listed here gets no photo rather than a guessed, broken URL.
SEVEN_IMAGE_BASE = "https://www.7-11.com.tw/freshfoods/"
SEVEN_IMAGE_FOLDERS = {
    "ricerolls": "1_Ricerolls",
    "light": "2_Light",
    "snacks": "4_Snacks",
    "noodles": "6_Noodles",
    "bread": "11_bread",
    "luwei": "13_luwei",
    "sandwich": "16_sandwich",
    "ohlala": "17_ohlala",
    "veg": "18_veg",
    "star": "19_star",
    "rice": "23_rice",
    "dessert": "24_dessert",
}
FAMILY_IMAGE_URL = "https://foodsafety.family.com.tw/product_img/003004.{}.jpg"

# FamilyMart lists a relaunch as 一配/二配 + the name; one product, not two.
_DELIVERY_PREFIX = re.compile(r"^[一二三四]配")


@dataclass(frozen=True)
class CatalogItem:
    brand: str
    official_name: str
    price: int | None = None
    image_url: str | None = None


def _int_or_none(value: str | None) -> int | None:
    value = (value or "").strip()
    return int(value) if value.isdigit() and int(value) > 0 else None


def seven_image_url(image: str | None) -> str | None:
    path = (image or "").strip()
    if not re.fullmatch(r"images/[\w.-]+\.(?:png|jpe?g)", path, re.IGNORECASE):
        return None
    folder = SEVEN_IMAGE_FOLDERS.get(path.split("/", 1)[1].split("_", 1)[0].lower())
    return f"{SEVEN_IMAGE_BASE}{folder}/{path}" if folder else None


def parse_seven_catalog(payload: bytes | str) -> list[CatalogItem]:
    items = []
    for node in ET.fromstring(payload).iter("Item"):
        name = (node.findtext("name") or "").strip()
        if name:
            items.append(CatalogItem("7-11", name, _int_or_none(node.findtext("price")), seven_image_url(node.findtext("image"))))
    return items


def parse_family_catalog(payload: dict) -> list[CatalogItem]:
    if payload.get("RESULT_CODE") != "00":
        raise ValueError(f"FamilyMart API error: {payload.get('RESULT_DESC')!r}")
    items = []
    for category in payload.get("LIST") or []:
        for row in category.get("ITEM") or []:
            name = (row.get("PRODNAME") or "").strip()
            cmno = str(row.get("CMNO") or "").strip()
            if name:
                image = FAMILY_IMAGE_URL.format(cmno) if re.fullmatch(r"\w+", cmno) else None
                items.append(CatalogItem("全家", name, None, image))
    return items


def load_catalog(path: Path = OFFICIAL_CATALOG_PATH) -> list[dict[str, str]] | None:
    """None when the file does not exist yet (the first run bootstraps it)."""
    if not path.exists():
        return None
    with path.open(encoding="utf-8-sig", newline="") as handle:
        return list(csv.DictReader(handle))


def merge_catalog(
    existing: list[dict[str, str]] | None,
    fetched: Iterable[CatalogItem],
    kcal_items: Iterable[OfficialItem],
    kcal_history: list[dict[str, str]],
    today: str,
) -> list[dict[str, str]]:
    """Add new rows, refresh listed ones, keep delisted ones.

    A row's first_seen comes from the calorie cache when it has one there. Else
    it is blank on the first run (being listed then says nothing about when the
    product launched) and today on later runs. The cache is read on later runs
    too: a product delisted on the first run that comes back is not new.
    """
    kcal = {(item.brand, item.official_name): item.kcal for item in kcal_items}
    bootstrap = existing is None
    history = {(row["brand"], row["official_name"]): row["first_seen"] for row in kcal_history}
    rows = {(row["brand"], row["official_name"]): dict(row) for row in existing or []}
    for item in fetched:
        key = (item.brand, item.official_name)
        row = rows.get(key)
        if row is None:
            first_seen = history.get(key, "" if bootstrap else today)
            row = {"brand": item.brand, "official_name": item.official_name, "first_seen": first_seen}
        row.update(
            price="" if item.price is None else str(item.price),
            image_url=item.image_url or "",
            kcal="" if kcal.get(key) is None else str(kcal[key]),
            last_seen=today,
        )
        rows[key] = row
    return [rows[key] for key in sorted(rows)]


def write_catalog(rows: list[dict[str, str]], path: Path = OFFICIAL_CATALOG_PATH) -> None:
    # BOM + CRLF like official_kcal.csv.
    path.parent.mkdir(parents=True, exist_ok=True)
    handle = tempfile.NamedTemporaryFile(
        "w", encoding="utf-8-sig", newline="", dir=path.parent, suffix=".tmp", delete=False
    )
    try:
        with handle:
            writer = csv.DictWriter(handle, fieldnames=CATALOG_FIELDS)
            writer.writeheader()
            writer.writerows(rows)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(handle.name, path)
    except Exception:
        Path(handle.name).unlink(missing_ok=True)
        raise


def catalog_key(brand: str, name: str) -> tuple[str, str]:
    """Name key shared by a relaunch (二配X) and the original (X)."""
    return brand, normalize_name(_DELIVERY_PREFIX.sub("", name.strip()))


def new_products(rows: list[dict[str, str]], window_days: int = NEW_WINDOW_DAYS) -> tuple[str | None, list[dict[str, str]]]:
    """(as_of, rows) for products first seen in the last `window_days` days.

    as_of is the newest last_seen in the file, not today's date, so the same
    CSV always builds the same page. Only products still listed on as_of count,
    and a relaunch counts only if no row under the same name is older.
    """
    if not rows:
        return None, []
    as_of = max(row["last_seen"] for row in rows)
    cutoff = (date.fromisoformat(as_of) - timedelta(days=window_days)).isoformat()
    oldest: dict[tuple[str, str], str] = {}
    for row in rows:
        key = catalog_key(row["brand"], row["official_name"])
        seen = row["first_seen"] or HISTORY_START  # unknown age counts as old
        oldest[key] = min(oldest.get(key, seen), seen)
    picked: dict[tuple[str, str], dict[str, str]] = {}
    for row in rows:
        seen = row["first_seen"]
        key = catalog_key(row["brand"], row["official_name"])
        if (
            not seen
            or seen <= HISTORY_START
            or seen <= cutoff
            or row["last_seen"] != as_of
            or oldest[key] < seen
        ):
            continue
        current = picked.get(key)
        # Prefer the plain name over its 一配/二配 twin.
        if current is None or len(row["official_name"]) < len(current["official_name"]):
            picked[key] = row
    ordered = sorted(picked.values(), key=lambda row: (row["first_seen"], row["brand"], row["official_name"]), reverse=True)
    return as_of, ordered
