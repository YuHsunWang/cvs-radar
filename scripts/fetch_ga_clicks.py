#!/usr/bin/env python3
"""Save the last 30 days of shelf views and clicks per product from GA4.

Run daily by scripts/ops/rebackfill.sh before build_data. Needs:
  GA4_PROPERTY_ID                 the numeric GA4 property id
  GOOGLE_APPLICATION_CREDENTIALS  path to a service-account key with Viewer
                                  access to that property, kept outside the repo
and google-analytics-data. rebackfill.sh takes all three from ~/.config/ga4
(key.json, property_id, venv). Without them it skips and the previous
ga_item_clicks.csv stays; on any error it exits non-zero and leaves the file
as it was.
"""

from __future__ import annotations

import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
# Imported as a plain module, not through the cvs_radar package: the package's
# __init__ pulls in the crawler's dependencies, which the small GA4 venv lacks.
sys.path.insert(0, str(ROOT / "cvs_radar"))

from click_rate import CLICK_COUNTS_PATH, MIN_VIEWS, fetch_click_counts, write_click_counts  # noqa: E402


def main() -> int:
    property_id = os.environ.get("GA4_PROPERTY_ID", "").strip()
    if not property_id or not os.environ.get("GOOGLE_APPLICATION_CREDENTIALS"):
        print("[ga-clicks] SKIPPED: GA4_PROPERTY_ID or GOOGLE_APPLICATION_CREDENTIALS not set")
        return 0
    counts = fetch_click_counts(property_id)
    if not counts:
        # An empty report is more likely a wrong property or filter than a day
        # nobody visited; keep yesterday's ranking.
        print("[ga-clicks] FAILED: GA4 returned no shelf rows; keeping the previous file", file=sys.stderr)
        return 1
    write_click_counts(counts, CLICK_COUNTS_PATH)
    ranked = sum(1 for c in counts if c.views >= MIN_VIEWS)
    print(f"[ga-clicks] products={len(counts)} ranked={ranked} views={sum(c.views for c in counts)} clicks={sum(c.clicks for c in counts)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
