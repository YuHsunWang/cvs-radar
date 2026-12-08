from __future__ import annotations

import csv
import json
import os
import re
import sys
import tempfile
import unicodedata
from datetime import datetime, timedelta, timezone
from math import sqrt
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

sys.dont_write_bytecode = True

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from cvs_radar.app_helpers import consensus_distribution, volume_label  # noqa: E402
from cvs_radar.config import SCORING  # noqa: E402
from cvs_radar.official_catalog import NEW_WINDOW_DAYS, catalog_key, load_catalog, new_products  # noqa: E402
from cvs_radar.official_kcal import load_lookup as load_kcal_lookup, load_matches, load_official  # noqa: E402
from cvs_radar.official_nutrition import NUTRIENTS, load_nutrition_lookup  # noqa: E402
from cvs_radar.scoring.compute import _classify, _confidence  # noqa: E402
from cvs_radar.product_categories import resolve_category  # noqa: E402
from cvs_radar.scoring._common import _FULL_URL_RE  # noqa: E402
from cvs_radar.store import load_results  # noqa: E402
from cvs_radar.youtube_reviews import load_reviews as load_youtube_reviews, public_review  # noqa: E402
from web.product_images import NEW_IMAGES_DIR, PTT_POST, load_product_images, local_image_name, valid_image  # noqa: E402


PRODUCT_OVERRIDES_PATH = ROOT / "data" / "labels" / "product_overrides.csv"
PRODUCT_IMAGES_PATH = ROOT / "data" / "labels" / "product_images.csv"
VEGETARIAN_PATH = ROOT / "data" / "labels" / "vegetarian.csv"
CLEAR_VALUE = "__CLEAR__"
REPRESENTATIVE_LIMIT = 3
DATA_STALE_DAYS = 14
# Largest share of products one rebuild may lose before publishing is refused.
MAX_PRODUCT_DROP = 0.2
ALLOW_PRODUCT_DROP_ENV = "CVS_ALLOW_PRODUCT_DROP"
TAIPEI_TIMEZONE = ZoneInfo("Asia/Taipei")
URL_PATTERN = re.compile(r"(?:https?://|www\.)\S+", re.IGNORECASE)


def resolve_data_timestamps(
    source: Path, site_built_at: datetime, now: datetime | None = None
) -> tuple[str, str]:
    source_payload = json.loads(source.read_text(encoding="utf-8"))
    source_generated_at = source_payload.get("generated_at")
    if not source_generated_at:
        print("WARNING: source data has no generated_at; using site build time for generatedAt")
        return site_built_at.isoformat(), site_built_at.isoformat()

    data_generated_at = datetime.fromisoformat(str(source_generated_at))
    if data_generated_at.tzinfo is None:
        data_generated_at = data_generated_at.replace(tzinfo=TAIPEI_TIMEZONE)
    # Measure against the clock, not site_built_at: that value is carried over from
    # the committed artifact so rebuilds stay reproducible, and once it is older than
    # the data (it froze on 2026-08-25) the age came out negative and never warned.
    data_age = (now or datetime.now(timezone.utc)) - data_generated_at.astimezone(timezone.utc)
    if data_age > timedelta(days=DATA_STALE_DAYS):
        print(
            "WARNING: source data is stale: "
            f"generated_at={source_generated_at} is "
            f"{data_age.total_seconds() / 86400:.1f} days old "
            f"(threshold: {DATA_STALE_DAYS} days)"
        )

    return data_generated_at.isoformat(), site_built_at.isoformat()


def existing_site_built_at(output: Path) -> datetime | None:
    """Reuse the committed artifact timestamp so a no-op rebuild stays reproducible."""
    if not output.exists():
        return None
    try:
        value = json.loads(output.read_text(encoding="utf-8")).get("siteBuiltAt")
        timestamp = datetime.fromisoformat(str(value))
    except (OSError, TypeError, ValueError, json.JSONDecodeError):
        return None
    return timestamp if timestamp.tzinfo is not None else None


def existing_product_count(output: Path) -> int | None:
    """Product count of the snapshot about to be replaced, or None if there is none."""
    try:
        products = json.loads(output.read_text(encoding="utf-8")).get("products")
    except (OSError, ValueError, AttributeError):
        return None
    return len(products) if isinstance(products, list) else None


def assert_no_product_collapse(previous: int | None, current: int) -> None:
    """Refuse to replace a snapshot with one that lost a large share of its products.

    Day to day the count moves by a handful. On 2026-08-26 it went 2,342 -> 812 and
    shipped, because nothing on the publish path looked at volume. A drop that size
    means a truncated store or a broken parser, not a change on PTT.
    """
    if not previous or os.environ.get(ALLOW_PRODUCT_DROP_ENV) == "1":
        return
    if current < previous * (1 - MAX_PRODUCT_DROP):
        raise ValueError(
            f"refusing to publish: product count fell from {previous} to {current} "
            f"(more than {MAX_PRODUCT_DROP:.0%}); set {ALLOW_PRODUCT_DROP_ENV}=1 if intended"
        )


def load_product_overrides(path: Path = PRODUCT_OVERRIDES_PATH) -> dict[str, dict[str, Any]]:
    """Load reviewed public-product corrections keyed by the original product ID."""
    if not path.exists():
        return {}

    overrides: dict[str, dict[str, Any]] = {}
    with path.open(encoding="utf-8-sig", newline="") as handle:
        for row in csv.DictReader(handle):
            product_id = (row.get("product_id") or "").strip()
            if not product_id:
                continue
            values = {
                key: value.strip()
                for key in ("brand", "productName", "category", "price", "excerpt", "exclude")
                if (value := row.get(key)) is not None and value.strip()
            }
            price = values.get("price")
            if price and price != CLEAR_VALUE and not price.isdigit():
                raise ValueError(f"invalid product override price for {product_id}: {price!r}")
            exclude = values.get("exclude", "").lower()
            if exclude and exclude not in {"1", "true", "yes"}:
                raise ValueError(f"invalid product override exclude flag for {product_id}: {exclude!r}")
            overrides[product_id] = values
    return overrides


def load_vegetarian_labels(path: Path = VEGETARIAN_PATH) -> dict[str, str]:
    """Reviewed vegetarian wording keyed by product ID.

    The label is the package's own mark copied as printed, or 「素食」 when the
    package has no mark and its ingredient list shows nothing animal. Every row
    names the PTT post whose photo shows that evidence.
    """
    labels: dict[str, str] = {}
    with path.open(encoding="utf-8-sig", newline="") as handle:
        reader = csv.DictReader(handle)
        if reader.fieldnames != ["product_id", "label", "source_page_url", "checked_at"]:
            raise ValueError("invalid vegetarian label columns")
        for line, row in enumerate(reader, start=2):
            product_id, label = row["product_id"], row["label"]
            if not product_id or not label or product_id in labels:
                raise ValueError(f"invalid vegetarian label row at line {line}")
            if not PTT_POST.fullmatch(row["source_page_url"]):
                raise ValueError(f"vegetarian label at line {line} needs its PTT evidence post")
            labels[product_id] = label
    return labels


def apply_product_override(
    product: dict[str, Any], override: dict[str, Any] | None
) -> dict[str, Any] | None:
    """Apply an audited correction without mutating the source report."""
    if not override:
        return product
    if override.get("exclude", "").lower() in {"1", "true", "yes"}:
        return None

    corrected = dict(product)
    for field in ("brand", "productName", "category", "excerpt"):
        if field in override:
            corrected[field] = "" if override[field] == CLEAR_VALUE else override[field]
            if field == "excerpt" and "reviewProvisional" in corrected:
                corrected["reviewProvisional"] = False
    if "price" in override:
        corrected["price"] = None if override["price"] == CLEAR_VALUE else int(override["price"])
    corrected["id"] = f"{corrected['brand']}::{corrected['productName']}"
    return corrected


def _evidence(product: dict[str, Any]) -> float:
    n_eff = float(product.get("_nEff") or 0)
    return n_eff if n_eff > 0 else float(product.get("nComments") or 0)


def strip_urls(value: str) -> str:
    """Keep representative comments readable without publishing embedded links.

    URL_PATTERN stays greedy for *detecting* a leaked link in validate_payload;
    removal uses the CJK-aware pattern so stripping a link pasted against Chinese
    text does not take the sentence with it.
    """
    return " ".join(_FULL_URL_RE.sub(" ", value).split())


def clean_representatives(representatives: list[str]) -> list[str]:
    """Remove URLs, blanks, and duplicates from a representative-comment list."""
    cleaned = (strip_urls(item) for item in representatives)
    return list(dict.fromkeys(item for item in cleaned if item))[:REPRESENTATIVE_LIMIT]


def _unique_representatives(products: list[dict[str, Any]], field: str) -> list[str]:
    representatives = (item for product in products for item in product.get(field, []))
    return clean_representatives(list(representatives))


def _percentages(weights: tuple[float, float, float]) -> tuple[int, int, int] | None:
    total = sum(weights)
    if total <= 0:
        return None
    raw = [weight / total * 100 for weight in weights]
    values = [int(value) for value in raw]
    for index in sorted(
        range(3), key=lambda item: raw[item] - values[item], reverse=True
    )[: 100 - sum(values)]:
        values[index] += 1
    return values[0], values[1], values[2]


def merge_products(products: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Merge products that canonicalize to the same final public ID."""
    grouped: dict[str, list[dict[str, Any]]] = {}
    for product in products:
        grouped.setdefault(product["id"], []).append(product)

    merged_products = []
    for members in grouped.values():
        dominant = max(members, key=lambda item: (_evidence(item), item.get("nComments", 0)))
        merged = dict(dominant)

        if len(members) > 1:
            for field in (
                "nPosts",
                "rawComments",
                "eligibleComments",
            ):
                if any(field in item for item in members):
                    merged[field] = sum(item.get(field, 0) for item in members)
            # Account identities are stripped before this projection, so exact
            # set unions are unavailable. max() is a conservative lower bound;
            # summing falsely claims overlapping people/threads are distinct.
            for field in (
                "nComments",
                "uniqueEligibleCommenters",
                "independentThreads",
            ):
                if any(field in item for item in members):
                    merged[field] = max(item.get(field, 0) for item in members)

            weight_sum = sum(float(item.get("_scoreWeight") or 0) for item in members)
            weighted_sum = sum(
                float(item.get("_scoreWeightedSum") or 0) for item in members
            )
            weight_square_sum = sum(
                float(item.get("_scoreWeightSquareSum") or 0) for item in members
            )
            if weight_sum > 0:
                prior_strength = float(SCORING["prior_strength"])
                prior_mean = float(SCORING["prior_mean"])
                merged_fair_score = (
                    prior_strength * prior_mean + weighted_sum
                ) / (prior_strength + weight_sum) * 100
                mean01 = weighted_sum / weight_sum
                second_moment = sum(
                    float(item.get("_scoreWeight") or 0)
                    * (
                        float(item.get("_scoreStd") or 0) ** 2
                        + float(item.get("_scoreMean") or 0) ** 2
                    )
                    for item in members
                ) / weight_sum
                std = sqrt(max(0.0, second_moment - mean01 * mean01))
                n_eff = (
                    weight_sum * weight_sum / weight_square_sum
                    if weight_square_sum > 0
                    else 0.0
                )
                merged["fairScore"] = round(merged_fair_score)
                merged["consensus"] = _classify(mean01, std, n_eff)
                # The merged commenter count is a lower bound (max of members),
                # so a merge can only stay gated, never be wrongly un-gated.
                merged["confidence"] = gate_confidence(
                    _confidence(n_eff), merged.get("uniqueEligibleCommenters", 0)
                )
                publishable_score = _has_publishable_score(
                    merged["confidence"], merged["consensus"]
                )
                merged["recommendationScore"] = (
                    calibrate_recommendation_score(merged_fair_score)
                    if publishable_score
                    else None
                )
                if not publishable_score:
                    distribution = None
                else:
                    distribution = _percentages(
                        tuple(
                            sum(float(item.get(field) or 0) for item in members)
                            for field in (
                                "_positiveWeight",
                                "_neutralWeight",
                                "_negativeWeight",
                            )
                        )
                    )
                if distribution is None:
                    merged["positivePct"] = merged["neutralPct"] = merged["negativePct"] = None
                else:
                    (
                        merged["positivePct"],
                        merged["neutralPct"],
                        merged["negativePct"],
                    ) = distribution
            else:
                merged["fairScore"] = None
                merged["recommendationScore"] = None
                merged["consensus"] = "資料不足"
                merged["confidence"] = "低"
                merged["positivePct"] = merged["neutralPct"] = merged["negativePct"] = None

            latest_dates = [item["latestDate"] for item in members if item.get("latestDate")]
            merged["latestDate"] = max(latest_dates) if latest_dates else None
            if any("firstDate" in item for item in members):
                first_dates = [item["firstDate"] for item in members if item.get("firstDate")]
                merged["firstDate"] = min(first_dates) if first_dates else None
            merged["likes"] = _unique_representatives(members, "likes")
            merged["cautions"] = _unique_representatives(members, "cautions")
            merged["postUrls"] = sorted(
                {url for item in members for url in item.get("postUrls", [])}
            )
            newest = sorted(
                members,
                key=lambda item: (item.get("latestDate") or "", item.get("id") or ""),
                reverse=True,
            )
            merged["price"] = next(
                (item.get("price") for item in newest if item.get("price") is not None),
                None,
            )
            merged["excerpt"] = next(
                (item.get("excerpt", "") for item in newest if item.get("excerpt")),
                "",
            )
            merged["reviewProvisional"] = any(
                bool(item.get("reviewProvisional", False)) for item in members
            )
            merged["volumeLevel"] = clean_volume_label(
                volume_label(
                    type(
                        "MergedVolume",
                        (),
                        {
                            "confidence": merged["confidence"],
                            "consensus": merged["consensus"],
                            "n_posts": merged["nPosts"],
                        },
                    )()
                )
            )

        for key in tuple(merged):
            if key.startswith("_"):
                merged.pop(key)
        merged_products.append(merged)

    return merged_products


YOUTUBE_ONLY_CONSENSUS = "YouTuber 開箱"
YOUTUBE_REVIEW_KEYS = {"channel", "summary", "score", "url", "date"}


def _id_key(product_id: str) -> str:
    # data.json ids keep their case; compare case-folded (TRAPS.md #6).
    return unicodedata.normalize("NFKC", product_id).lower()


def youtube_only_product(product_id: str, rows: list[dict[str, str]]) -> dict[str, Any]:
    """A product no PTT post covers: shown without a score, only the creators' words."""
    latest = max(rows, key=lambda row: row["video_date"])
    price = next((int(row["price"]) for row in sorted(rows, key=lambda r: r["video_date"], reverse=True) if row["price"]), None)
    brand, name = product_id.split("::", 1)
    return {
        "id": product_id, "brand": brand, "productName": name, "price": price,
        "category": resolve_category(brand, name, fallback=latest["category"]), "fairScore": None, "recommendationScore": None,
        "consensus": YOUTUBE_ONLY_CONSENSUS, "confidence": "低",
        "nPosts": 0, "nComments": 0, "rawComments": 0, "eligibleComments": 0,
        "uniqueEligibleCommenters": 0, "independentThreads": 0, "volumeLevel": "不足",
        "positivePct": None, "neutralPct": None, "negativePct": None,
        "likes": [], "cautions": [], "excerpt": "", "reviewProvisional": False,
        "postUrls": [], "latestDate": latest["video_date"],
    }


def attach_youtube_reviews(
    products: list[dict[str, Any]],
    rows: list[dict[str, str]],
    overrides: dict[str, dict[str, Any]] | None = None,
) -> list[dict[str, Any]]:
    """Give every product its `youtube` list; products only YouTube covers are added.

    A row lands on the product it was matched to (a PTT product, or a product an
    earlier video already added), else on its own brand::name. A YouTube-only
    product takes the same category labels and product_overrides.csv
    corrections as a PTT one.
    """
    by_key = {_id_key(product["id"]): product for product in products}
    grouped: dict[str, tuple[str, list[dict[str, str]]]] = {}  # id key -> (first-seen id, rows)
    for row in rows:
        target = row["product_id"] or f"{row['brand']}::{row['product_name'].strip()}"
        grouped.setdefault(_id_key(target), (target, []))[1].append(row)
    for product in products:
        product["youtube"] = []
    out = list(products)
    for key, (product_id, group) in grouped.items():
        product = by_key.get(key)
        if product is None:
            product = apply_product_override(youtube_only_product(product_id, group), (overrides or {}).get(product_id))
            if product is None:  # excluded by an override
                continue
            existing = by_key.get(_id_key(product["id"]))  # an override renamed it onto a listed product
            if existing is None:
                by_key[_id_key(product["id"])] = product
                out.append(product)
            else:
                if existing["nPosts"] == 0:  # two YouTube-only groups met: the date filter needs the newest video
                    existing["latestDate"] = max(existing["latestDate"], product["latestDate"])
                product = existing
        reviews = [*product.get("youtube", []), *(public_review(row) for row in group)]
        product["youtube"] = sorted(reviews, key=lambda review: review["date"], reverse=True)
    return out


def valid_youtube(reviews: Any) -> bool:
    return isinstance(reviews, list) and all(
        isinstance(review, dict) and set(review) == YOUTUBE_REVIEW_KEYS
        and all(isinstance(review[key], str) and review[key] for key in ("channel", "summary", "url", "date"))
        and (review["score"] is None or isinstance(review["score"], str))
        and review["url"].startswith("https://www.youtube.com/watch?v=")
        for review in reviews
    )


def assert_unique_product_ids(products: list[dict[str, Any]]) -> None:
    ids = [product["id"] for product in products]
    if len(ids) != len(set(ids)):
        duplicates = sorted(product_id for product_id in set(ids) if ids.count(product_id) > 1)
        raise ValueError(f"duplicate public product ids after merge: {duplicates}")


def clean_volume_label(value: str) -> str:
    match = re.search(r"(充足|中等|不足)", value)
    return match.group(1) if match else "不足"


# The Bayesian fair score only ever occupies roughly 20-80 (its prior pulls
# unopinionated products to 50), so the raw number reads as if nothing is ever
# good. Stretch that band across the full 0-100 scale instead of inflating it:
# the anchors are fixed constants, not the observed min/max, so a product's score
# does not drift when other products are added. Because 20-80 is symmetric about
# 50, the prior's neutral point still lands exactly on 50.
_SCORE_FLOOR = 20.0
_SCORE_CEILING = 80.0


def calibrate_recommendation_score(fair_score: float) -> int:
    """Map a Bayesian fair score onto a stable, user-facing 0-100 scale."""

    score = max(_SCORE_FLOOR, min(_SCORE_CEILING, float(fair_score)))
    span = _SCORE_CEILING - _SCORE_FLOOR
    return round((score - _SCORE_FLOOR) * 100 / span)


def _has_publishable_score(confidence: str, consensus: str) -> bool:
    return confidence != "低" and consensus != "資料不足"


# A score needs this many distinct commenters. n_eff alone let two or three
# people who all liked something publish a 95+.
MIN_SCORED_COMMENTERS = 4


def gate_confidence(confidence: str, commenters: int) -> str:
    """Treat too few distinct commenters as low confidence: no score, no split."""

    return "低" if commenters < MIN_SCORED_COMMENTERS else confidence


def _report_confidence(report: Any) -> str:
    commenters = getattr(report, "n_unique_commenters", None)
    if commenters is None:
        commenters = report.n_comments
    return gate_confidence(report.confidence, commenters)


def calibrate_recommendation_scores(reports: list[Any]) -> dict[str, int]:
    return {
        report.product_key: calibrate_recommendation_score(report.fair_score)
        for report in reports
        if report.fair_score is not None
        and _has_publishable_score(_report_confidence(report), report.consensus)
    }


def display_confidence(report: Any) -> str:
    """Keep public confidence labels from overstating a single discussion thread."""

    confidence = _report_confidence(report)
    if report.n_posts < 2 and confidence == "高":
        return "中"
    return confidence


def to_product(report: Any, recommendation_score: int | None = None) -> dict[str, Any]:
    distribution = None
    if _has_publishable_score(_report_confidence(report), report.consensus):
        aggregate_weights = (
            getattr(report, "positive_weight", 0.0),
            getattr(report, "neutral_weight", 0.0),
            getattr(report, "negative_weight", 0.0),
        )
        distribution = _percentages(aggregate_weights) or consensus_distribution(report)
    if distribution is None:
        positive_pct = neutral_pct = negative_pct = None
    else:
        positive_pct, neutral_pct, negative_pct = distribution

    latest_date = None
    if report.latest_post_date is not None:
        latest_date = report.latest_post_date.date().isoformat()

    fair_score = report.fair_score

    return {
        "id": f"{report.brand}::{report.product_name}",
        "brand": report.brand,
        "productName": report.product_name,
        "price": report.price,
        # Resolved here, not just taken from the report: results.json may predate
        # the category label cache, and a manual override in product_overrides.csv
        # is applied after this and still wins.
        "category": resolve_category(
            report.brand, report.product_name, fallback=report.category or ""
        ),
        "fairScore": round(fair_score) if fair_score is not None else None,
        "recommendationScore": recommendation_score,
        "consensus": report.consensus,
        "confidence": display_confidence(report),
        "nPosts": report.n_posts,
        "nComments": getattr(report, "n_unique_commenters", report.n_comments),
        "rawComments": report.n_comments,
        "eligibleComments": getattr(report, "n_eligible_comments", report.n_comments),
        "uniqueEligibleCommenters": getattr(
            report, "n_unique_commenters", report.n_comments
        ),
        "independentThreads": report.n_posts,
        "volumeLevel": clean_volume_label(volume_label(report)),
        "positivePct": positive_pct,
        "neutralPct": neutral_pct,
        "negativePct": negative_pct,
        "likes": clean_representatives(list(report.rep_positive or [])),
        "cautions": clean_representatives(list(report.rep_negative or [])),
        "excerpt": report.review_excerpt or "",
        "reviewProvisional": bool(getattr(report, "review_provisional", False)),
        "postUrls": list(report.post_urls or []),
        "latestDate": latest_date,
        "_scoreWeight": getattr(report, "score_weight_sum", 0.0),
        "_scoreWeightedSum": getattr(report, "score_weighted_sum", 0.0),
        "_scoreWeightSquareSum": getattr(report, "score_weight_square_sum", 0.0),
        "_scoreMean": getattr(report, "score_mean", 0.0),
        "_scoreStd": getattr(report, "score_std", 0.0),
        "_positiveWeight": getattr(report, "positive_weight", 0.0),
        "_neutralWeight": getattr(report, "neutral_weight", 0.0),
        "_negativeWeight": getattr(report, "negative_weight", 0.0),
    }


def validate_payload(payload: dict[str, Any]) -> None:
    """Fail before publication if the static browser payload has an unexpected shape."""
    if set(payload) != {"generatedAt", "siteBuiltAt", "products"}:
        raise ValueError("public payload must contain generatedAt, siteBuiltAt, and products")
    if not all(isinstance(payload[key], str) and payload[key] for key in ("generatedAt", "siteBuiltAt")):
        raise ValueError("public payload timestamps must be non-empty strings")
    if not isinstance(payload["products"], list):
        raise ValueError("public payload products must be a list")

    required_fields = {
        "id", "brand", "productName", "price", "category", "fairScore", "recommendationScore",
        "consensus", "confidence", "nPosts", "nComments", "rawComments",
        "eligibleComments", "uniqueEligibleCommenters", "independentThreads",
        "volumeLevel", "positivePct",
        "neutralPct", "negativePct", "likes", "cautions", "excerpt", "reviewProvisional", "postUrls", "latestDate",
        "kcal", "nutrition", "image", "vegetarian", "youtube",
    }
    for index, product in enumerate(payload["products"]):
        if not isinstance(product, dict) or set(product) != required_fields:
            raise ValueError(f"public payload product {index} has an invalid shape")
        if not all(isinstance(product[key], str) for key in ("id", "brand", "productName", "category", "consensus", "confidence", "volumeLevel", "excerpt")):
            raise ValueError(f"public payload product {index} has invalid text fields")
        kcal = product["kcal"]
        if kcal is not None and (not isinstance(kcal, int) or isinstance(kcal, bool) or kcal <= 0):
            raise ValueError(f"public payload product {index} has invalid kcal")
        if not valid_nutrition(product["nutrition"]):
            raise ValueError(f"public payload product {index} has invalid nutrition")
        if not valid_image(product["image"]):
            raise ValueError(f"public payload product {index} has invalid image metadata")
        if product["vegetarian"] is not None and not (isinstance(product["vegetarian"], str) and product["vegetarian"]):
            raise ValueError(f"public payload product {index} has an invalid vegetarian label")
        if not valid_youtube(product["youtube"]):
            raise ValueError(f"public payload product {index} has invalid YouTube reviews")
        if not isinstance(product["reviewProvisional"], bool):
            raise ValueError(f"public payload product {index} has invalid excerpt provenance")
        count_fields = (
            "nPosts",
            "nComments",
            "rawComments",
            "eligibleComments",
            "uniqueEligibleCommenters",
            "independentThreads",
        )
        if not all(isinstance(product[key], int) and product[key] >= 0 for key in count_fields):
            raise ValueError(f"public payload product {index} has invalid count fields")
        if not all(isinstance(product[key], list) and all(isinstance(item, str) for item in product[key]) for key in ("likes", "cautions", "postUrls")):
            raise ValueError(f"public payload product {index} has invalid list fields")
        if any(URL_PATTERN.search(item) for key in ("likes", "cautions") for item in product[key]):
            raise ValueError(f"public payload product {index} has a URL in a representative comment")


def valid_nutrition(nutrition: Any) -> bool:
    if nutrition is None:
        return True
    if not isinstance(nutrition, dict) or set(nutrition) != {"servingSize", "packageServings", "servings", "perServing"}:
        return False
    per_serving = nutrition["perServing"]
    keys = {"kcal", *(key for key, _, _ in NUTRIENTS)}
    return (
        isinstance(nutrition["servings"], int) and nutrition["servings"] > 0
        and (nutrition["servingSize"] is None or isinstance(nutrition["servingSize"], str))
        and (nutrition["packageServings"] is None or isinstance(nutrition["packageServings"], float))
        and isinstance(per_serving, dict) and set(per_serving) == keys
        and all(isinstance(value, float) and value >= 0 for value in per_serving.values())
    )


def write_json_atomic(output: Path, payload: dict[str, Any], validate: bool = True) -> None:
    """Flush a complete payload to a sibling temp file, then atomically publish it."""
    if validate:
        validate_payload(payload)
    output.parent.mkdir(parents=True, exist_ok=True)
    temp_path: Path | None = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w", encoding="utf-8", dir=output.parent, prefix=f".{output.name}.", suffix=".tmp", delete=False
        ) as handle:
            temp_path = Path(handle.name)
            json.dump(payload, handle, ensure_ascii=False, indent=2)
            handle.write("\n")
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temp_path, output)
    except Exception:
        if temp_path is not None:
            temp_path.unlink(missing_ok=True)
        raise


def build_new_payload(
    products: list[dict[str, Any]],
    catalog: list[dict[str, str]],
    matches: dict[str, dict[str, str]],
    images_dir: Path = NEW_IMAGES_DIR,
) -> dict[str, Any]:
    """The new-products page: catalogue rows first seen recently, each linked
    to the reviewed product of the same name when exactly one exists. A photo
    we saved (scripts/download_product_images.py) is served instead of the
    chain's own URL."""
    by_name: dict[tuple[str, str], set[str]] = {}
    for product in products:
        by_name.setdefault(catalog_key(product["brand"], product["productName"]), set()).add(product["id"])
    ids = {product["id"] for product in products}
    for product_id, match in matches.items():
        brand = product_id.split("::", 1)[0]
        if match["verdict"] == "same" and product_id in ids:
            by_name.setdefault(catalog_key(brand, match["official_name"]), set()).add(product_id)
    as_of, rows = new_products(catalog)
    items = []
    for row in rows:
        linked = by_name.get(catalog_key(row["brand"], row["official_name"]), set())
        items.append({
            "brand": row["brand"],
            "name": row["official_name"],
            "price": int(row["price"]) if row.get("price") else None,
            "kcal": int(row["kcal"]) if row.get("kcal") else None,
            "image": new_image(row.get("image_url") or None, images_dir),
            "firstSeen": row["first_seen"],
            "productId": next(iter(linked)) if len(linked) == 1 else None,
        })
    return {"asOf": as_of, "windowDays": NEW_WINDOW_DAYS, "items": items}


def new_image(url: str | None, images_dir: Path) -> str | None:
    if url and (images_dir / local_image_name(url)).is_file():
        return f"images/new/{local_image_name(url)}"
    return url


def write_new_json(output: Path, payload: dict[str, Any]) -> None:
    for item in payload["items"]:
        if set(item) != {"brand", "name", "price", "kcal", "image", "firstSeen", "productId"}:
            raise ValueError(f"new.json item has unexpected fields: {sorted(item)}")
    write_json_atomic(output, payload, validate=False)


def main(
    source: Path | None = None,
    output: Path | None = None,
    site_built_at: datetime | None = None,
) -> None:
    source = source or ROOT / "data" / "results.json"
    output = output or Path(__file__).resolve().parent / "public" / "data.json"
    site_built_at = site_built_at or existing_site_built_at(output) or datetime.now(timezone.utc)
    loaded = load_results(source)
    if loaded is None:
        raise FileNotFoundError(source)

    reports, _profiles = loaded
    recommendation_scores = calibrate_recommendation_scores(reports)
    product_overrides = load_product_overrides()
    products = []
    for report in reports:
        product = to_product(report, recommendation_scores.get(report.product_key))
        product["_nEff"] = report.n_eff
        product["_fairScoreRaw"] = report.fair_score
        corrected = apply_product_override(product, product_overrides.get(product["id"]))
        if corrected is not None:
            products.append(corrected)
    products = merge_products(products)
    products = attach_youtube_reviews(products, load_youtube_reviews(ROOT / "data" / "labels" / "youtube_reviews.csv"), product_overrides)
    assert_unique_product_ids(products)
    # After merge and overrides, so the match is on the name the site shows.
    kcal_lookup = load_kcal_lookup()
    nutrition_lookup = load_nutrition_lookup(kcal_lookup)
    images = load_product_images(PRODUCT_IMAGES_PATH)
    vegetarian = load_vegetarian_labels(VEGETARIAN_PATH)
    for product in products:
        product["kcal"] = kcal_lookup.kcal_for(product["brand"], product["productName"])
        product["nutrition"] = nutrition_lookup.nutrition_for(product["brand"], product["productName"])
        product["image"] = images.get(product["id"])
        product["vegetarian"] = vegetarian.get(product["id"])
    assert_no_product_collapse(existing_product_count(output), len(products))
    generated_at, site_built_at_iso = resolve_data_timestamps(source, site_built_at)
    payload = {
        "generatedAt": generated_at,
        "siteBuiltAt": site_built_at_iso,
        "products": products,
    }

    write_json_atomic(output, payload)
    print(f"Wrote {len(payload['products'])} products to {output.relative_to(ROOT)}")
    # Before the catalogue's first run, the calorie cache is the only history.
    catalog = load_catalog()
    new_payload = build_new_payload(products, load_official() if catalog is None else catalog, load_matches())
    new_output = output.with_name("new.json")
    write_new_json(new_output, new_payload)
    print(f"Wrote {len(new_payload['items'])} new products to {new_output.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
