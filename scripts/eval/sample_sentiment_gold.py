#!/usr/bin/env python3
"""Draw a random sample of Codex-labelled comments for human gold labelling.

Walks the same comment population as ``export_llm_backfill.py`` (the comments the
scorer can reach), keeps the ones whose v2 fingerprint already has a Codex label,
and draws a seeded simple random sample. Simple random, not stratified, so the
agreement measured on it estimates agreement on the whole labelled population.

Writes two files so the labelling page never sees a model's answer:
  <out>/sample.csv   id, fingerprint and the fields the model saw (no labels)
  <out>/codex.csv    fingerprint and the Codex label, for scoring afterwards
"""

from __future__ import annotations

import argparse
import csv
import random
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from cvs_radar.scoring import preprocess_posts  # noqa: E402
from cvs_radar.sentiment import (  # noqa: E402
    FINGERPRINT_LABELS_PATH,
    _normalize_override_text,
    sentiment_fingerprint_v2,
)
from cvs_radar.store import load_posts  # noqa: E402

SAMPLE_FIELDS = ("id", "fingerprint", "brand", "product_name", "post_title", "tag", "comment_text")
MODEL_FIELDS = ("fingerprint", "llm_label", "llm_score", "is_relevant", "model", "prompt_version")


def labelled_population(posts_path: Path, labels: dict[str, dict[str, str]]) -> list[dict[str, str]]:
    rows, seen = [], set()
    for post in preprocess_posts(load_posts(str(posts_path))):
        source_id = post.url or post.id
        for comment in post.comments:
            text = comment.text.strip()
            if not _normalize_override_text(text):
                continue
            product_name = comment.attributed_product or post.source_product_name or post.product_name
            fp = sentiment_fingerprint_v2(
                source_id, comment.tag, text,
                brand=post.brand, product_name=product_name, post_title=post.title,
            )
            label = labels.get(fp)
            if fp in seen or label is None or label["model"] != "codex":
                continue
            seen.add(fp)
            rows.append({"fingerprint": fp, "brand": post.brand, "product_name": product_name,
                         "post_title": post.title, "tag": comment.tag, "comment_text": text})
    return rows


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--posts", type=Path, default=ROOT / "data" / "posts.jsonl")
    ap.add_argument("--out", type=Path, default=ROOT / "artifacts" / "eval")
    ap.add_argument("-n", type=int, default=200)
    ap.add_argument("--seed", type=int, default=20260928)
    args = ap.parse_args()

    with open(ROOT / FINGERPRINT_LABELS_PATH, encoding="utf-8-sig", newline="") as f:
        labels = {r["fingerprint"]: r for r in csv.DictReader(f)}
    population = labelled_population(args.posts, labels)
    sample = random.Random(args.seed).sample(population, args.n)

    args.out.mkdir(parents=True, exist_ok=True)
    with open(args.out / "sample.csv", "w", encoding="utf-8", newline="") as f:
        w = csv.DictWriter(f, SAMPLE_FIELDS)
        w.writeheader()
        for i, row in enumerate(sample, 1):
            w.writerow({"id": f"s{i:03d}", **row})
    with open(args.out / "codex.csv", "w", encoding="utf-8", newline="") as f:
        w = csv.DictWriter(f, MODEL_FIELDS, extrasaction="ignore")
        w.writeheader()
        for row in sample:
            w.writerow(labels[row["fingerprint"]])
    print(f"population={len(population)} sample={len(sample)} seed={args.seed} -> {args.out}")


if __name__ == "__main__":
    main()
