from cvs_radar.official_catalog import (
    CatalogItem,
    HISTORY_START,
    load_catalog,
    merge_catalog,
    new_products,
    parse_family_catalog,
    parse_seven_catalog,
    write_catalog,
)
from cvs_radar.official_kcal import OfficialItem
from web.build_data import build_new_payload
from web.product_images import local_image_name

# Shape of the live feed on 2026-12-08: most items state no calories.
SEVEN_XML = """<?xml version="1.0" encoding="utf-8"?><BD>
<Item IType="images/light_1375.png"><name>OPEN-水梨袋</name><kcal /><price>69</price><image>images/light_1375.png</image><new>True</new></Item>
<Item><name>肉鬆玉子新極大飯糰</name><kcal>311</kcal><price></price><image>images/mystery_9.png</image></Item>
<Item><name></name><price>10</price></Item>
</BD>"""


def row(brand, name, first_seen, last_seen="2026-12-08", **extra):
    base = {"brand": brand, "official_name": name, "price": "", "image_url": "", "kcal": "",
            "first_seen": first_seen, "last_seen": last_seen}
    return {**base, **extra}


def test_seven_keeps_rows_without_calories_with_price_and_photo():
    # The calorie parser drops these, which is why 7-11 showed no new products in December.
    items = parse_seven_catalog(SEVEN_XML)
    assert items[0] == CatalogItem(
        "7-11", "OPEN-水梨袋", 69, "https://www.7-11.com.tw/freshfoods/2_Light/images/light_1375.png"
    )
    # An unknown photo folder gets no photo, not a guessed URL that 404s.
    assert items[1] == CatalogItem("7-11", "肉鬆玉子新極大飯糰", None, None)
    assert len(items) == 2


def test_family_photo_comes_from_the_product_code():
    payload = {"RESULT_CODE": "00", "LIST": [{"ITEM": [{"PRODNAME": "可可牛乳", "CMNO": "1234567"}]}]}
    assert parse_family_catalog(payload) == [
        CatalogItem("全家", "可可牛乳", None, "https://foodsafety.family.com.tw/product_img/003004.1234567.jpg")
    ]


def test_first_run_does_not_call_everything_listed_new():
    fetched = [CatalogItem("7-11", "老商品"), CatalogItem("7-11", "有熱量紀錄")]
    history = [{"brand": "7-11", "official_name": "有熱量紀錄", "first_seen": "2026-11-20"}]
    rows = merge_catalog(None, fetched, [], history, "2026-12-10")
    first_seen = {r["official_name"]: r["first_seen"] for r in rows}
    # Listed on day one says nothing about its age; the calorie cache does.
    assert first_seen == {"老商品": "", "有熱量紀錄": "2026-11-20"}


def test_later_runs_date_new_rows_and_keep_delisted_ones():
    existing = [row("7-11", "下架商品", "2026-11-01", "2026-12-09")]
    fetched = [CatalogItem("7-11", "新商品", 55, None)]
    rows = merge_catalog(existing, fetched, [OfficialItem("7-11", "新商品", 300)], [], "2026-12-10")
    by_name = {r["official_name"]: r for r in rows}
    assert by_name["新商品"]["first_seen"] == "2026-12-10"
    assert (by_name["新商品"]["price"], by_name["新商品"]["kcal"]) == ("55", "300")
    assert by_name["下架商品"]["last_seen"] == "2026-12-09"


def test_product_back_after_missing_the_first_run_keeps_its_old_date():
    # Codex on #150: delisted on the bootstrap day, relisted later, it must not
    # look new; the calorie cache still remembers when it was first listed.
    existing = [row("全家", "一直都在", "2026-10-01")]
    fetched = [CatalogItem("全家", "回來的商品", None, None)]
    history = [{"brand": "全家", "official_name": "回來的商品", "first_seen": "2026-10-03"}]
    rows = merge_catalog(existing, fetched, [], history, "2026-12-10")
    assert {r["official_name"]: r["first_seen"] for r in rows}["回來的商品"] == "2026-10-03"


def test_new_products_window_history_start_and_delisting():
    rows = [
        row("全家", "上週新品", "2026-12-01"),
        row("全家", "開始追蹤那天就有", HISTORY_START),
        row("全家", "年紀不明", ""),
        row("全家", "太久以前", "2026-09-01"),
        row("全家", "已下架", "2026-12-02", last_seen="2026-12-05"),
    ]
    # 90 days reaches back past HISTORY_START, so only that rule keeps the day-one row out.
    as_of, picked = new_products(rows, window_days=90)
    assert as_of == "2026-12-08"
    assert [r["official_name"] for r in picked] == ["上週新品"]


def test_relaunch_of_an_older_product_is_not_new_and_twins_show_once():
    rows = [
        row("全家", "典藏莓果Ｑ堤", "2026-10-01"),
        row("全家", "一配典藏莓果Ｑ堤", "2026-12-02"),  # relaunch of an old product
        row("全家", "咖哩豬肉飯", "2026-12-08"),
        row("全家", "二配咖哩豬肉飯", "2026-12-08"),  # same day: one card, plain name
    ]
    _, picked = new_products(rows, window_days=30)
    assert [r["official_name"] for r in picked] == ["咖哩豬肉飯"]


def test_new_payload_links_only_an_unambiguous_reviewed_product():
    catalog = [row("7-11", "麻油雞飯糰", "2026-12-05", price="49", kcal="210"),
               row("7-11", "官網長名字的便當", "2026-12-04"),
               row("7-11", "兩個同名", "2026-12-03")]
    products = [
        {"id": "7-11::麻油雞飯糰", "brand": "7-11", "productName": "麻油 雞飯糰"},
        {"id": "7-11::短名字便當", "brand": "7-11", "productName": "短名字便當"},
        {"id": "7-11::兩個同名-a", "brand": "7-11", "productName": "兩個同名"},
        {"id": "7-11::兩個同名-b", "brand": "7-11", "productName": "兩個同名"},
    ]
    matches = {"7-11::短名字便當": {"product_id": "7-11::短名字便當", "official_name": "官網長名字的便當", "verdict": "same"}}
    payload = build_new_payload(products, catalog, matches)
    linked = {item["name"]: item["productId"] for item in payload["items"]}
    assert linked == {"麻油雞飯糰": "7-11::麻油雞飯糰", "官網長名字的便當": "7-11::短名字便當", "兩個同名": None}
    assert payload["items"][0]["price"] == 49 and payload["items"][0]["kcal"] == 210


def test_new_payload_serves_our_saved_photo_and_falls_back_to_the_original(tmp_path):
    # The owner wants every new-product photo served from our own copy; a photo
    # the chain has not put up yet must still fall back to its URL, not vanish.
    saved = "https://www.7-11.com.tw/freshfoods/2_Light/images/light_1.png"
    pending = "https://foodsafety.family.com.tw/product_img/003004.1536043.jpg"
    (tmp_path / local_image_name(saved)).write_bytes(b"webp")
    catalog = [row("7-11", "有存", "2026-12-05", image_url=saved),
               row("全家", "沒存", "2026-12-04", image_url=pending),
               row("全家", "沒照片", "2026-12-03")]
    images = {item["name"]: item["image"] for item in build_new_payload([], catalog, {}, tmp_path)["items"]}
    assert images == {"有存": f"images/new/{local_image_name(saved)}", "沒存": pending, "沒照片": None}


def test_written_catalog_round_trips(tmp_path):
    path = tmp_path / "catalog.csv"
    assert load_catalog(path) is None
    rows = [row("7-11", "商品", "2026-12-01", price="49")]
    write_catalog(rows, path)
    assert load_catalog(path) == rows
