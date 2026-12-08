"""How often shoppers open each product on the shelf, from GA4.

The site sends GA4 ecommerce list events (web/lib/analytics.ts):
view_item_list when a card is shown and select_item when one is opened, each
with item_id = product id. GA4's built-in itemsViewedInList / itemsClickedInList
count them per item with no custom dimension.

The homepage's default order (近期推薦) puts products with enough views first,
by click rate. Click rate, not clicks: the top of the list gets clicked because
it is on top, and a raw count would keep it there. The owner chose rate, a
30-day window and a 30-view floor on 2026-12-08.
"""

from __future__ import annotations

import csv
import os
import tempfile
from dataclasses import dataclass
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CLICK_COUNTS_PATH = ROOT / "data" / "labels" / "ga_item_clicks.csv"
FIELDS = ("product_id", "views", "clicks")
WINDOW_DAYS = 30
MIN_VIEWS = 30  # below this a rate is noise: 2 views, 2 clicks is not 100%


@dataclass(frozen=True)
class ClickCount:
    product_id: str
    views: int
    clicks: int


def click_rate(views: int, clicks: int) -> float | None:
    if views < MIN_VIEWS:
        return None
    # A card opened from a shared link or search can be clicked without a
    # counted view; a rate above 1 would outrank every real one.
    return round(min(clicks, views) / views, 4)


def load_click_counts(path: Path = CLICK_COUNTS_PATH) -> dict[str, ClickCount]:
    if not path.is_file():
        return {}
    with path.open(encoding="utf-8", newline="") as handle:
        return {
            row["product_id"]: ClickCount(row["product_id"], int(row["views"]), int(row["clicks"]))
            for row in csv.DictReader(handle)
        }


def write_click_counts(counts: list[ClickCount], path: Path = CLICK_COUNTS_PATH) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    handle = tempfile.NamedTemporaryFile("w", encoding="utf-8", newline="", dir=path.parent, suffix=".tmp", delete=False)
    try:
        with handle:
            writer = csv.writer(handle)
            writer.writerow(FIELDS)
            for count in sorted(counts, key=lambda c: c.product_id):
                writer.writerow((count.product_id, count.views, count.clicks))
        os.chmod(handle.name, 0o644)
        os.replace(handle.name, path)
    except BaseException:
        os.unlink(handle.name)
        raise


def parse_report_rows(rows: list[tuple[str, str, str]]) -> list[ClickCount]:
    """(itemId, itemsViewedInList, itemsClickedInList) rows from the Data API."""
    counts: dict[str, ClickCount] = {}
    for item_id, views, clicks in rows:
        # GA4 reports events sent without an item_id as "(not set)".
        if not item_id or item_id == "(not set)":
            continue
        counts[item_id] = ClickCount(item_id, int(views), int(clicks))
    return list(counts.values())


def fetch_click_counts(property_id: str, days: int = WINDOW_DAYS) -> list[ClickCount]:
    """The last `days` full days of shelf views and clicks, per product."""
    from google.analytics.data_v1beta import BetaAnalyticsDataClient
    from google.analytics.data_v1beta.types import (
        DateRange,
        Dimension,
        Filter,
        FilterExpression,
        Metric,
        RunReportRequest,
    )

    # Credentials come from GOOGLE_APPLICATION_CREDENTIALS (a service-account key
    # kept outside the repo).
    client = BetaAnalyticsDataClient()
    rows: list[tuple[str, str, str]] = []
    offset = 0
    while True:
        response = client.run_report(RunReportRequest(
            property=f"properties/{property_id}",
            dimensions=[Dimension(name="itemId")],
            metrics=[Metric(name="itemsViewedInList"), Metric(name="itemsClickedInList")],
            date_ranges=[DateRange(start_date=f"{days}daysAgo", end_date="yesterday")],
            dimension_filter=FilterExpression(filter=Filter(
                field_name="itemListId", string_filter=Filter.StringFilter(value="shelf"),
            )),
            limit=10_000,
            offset=offset,
        ))
        rows += [(r.dimension_values[0].value, r.metric_values[0].value, r.metric_values[1].value) for r in response.rows]
        offset += len(response.rows)
        if not response.rows or offset >= response.row_count:
            break
    return parse_report_rows(rows)
