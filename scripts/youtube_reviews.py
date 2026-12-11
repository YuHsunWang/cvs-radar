"""Daily YouTube step: new taste-test videos -> creators' verdicts in data/labels/youtube_reviews.csv.

For each new video from the channels in config.yaml (YOUTUBE):
  1. list it with the official Data API (key in ~/.config/youtube/env),
  2. use the creator's own Chinese captions when they pass a sanity check;
     otherwise download the audio with yt-dlp and transcribe it locally with faster-whisper,
  3. let Codex extract one row per product, check the rows mechanically,
  4. let a second Codex pass check each row against the transcript,
  5. append the surviving rows; record the video in youtube_videos.csv.

Audio and transcripts stay in ~/.cache/cvs-radar/youtube and never enter the
repo. Any failure leaves the CSVs as they were, and the cron treats this step as
optional, so the PTT publish never waits on YouTube.

Env overrides: MODEL RUNNER YOUTUBE_ENV CACHE MAX_VIDEOS LOOKBACK_DAYS (a one-off backfill)
  WHISPER_DEVICE WHISPER_COMPUTE (default cpu/int8; "cuda" needs the nvidia-cublas/cudnn
  wheels on LD_LIBRARY_PATH)
"""

from __future__ import annotations

import argparse
import csv
import json
import os
import re
import subprocess
import sys
import tempfile
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from cvs_radar.config import YOUTUBE  # noqa: E402
from cvs_radar.youtube_reviews import (  # noqa: E402
    REVIEW_FIELDS, REVIEWS_PATH, VIDEO_FIELDS, VIDEOS_PATH, append_rows, load_videos, review_errors,
)

API = "https://www.googleapis.com/youtube/v3/"
MAX_UPLOAD_PAGES = 100  # At most 5,000 uploads per channel, even for a backfill.
MODEL = os.environ.get("MODEL", "gpt-5.6-luna")
RUNNER = os.environ.get("RUNNER", str(Path.home() / ".claude/skills/codex-direct/scripts/run-codex.mjs"))
CACHE = Path(os.environ.get("CACHE", Path.home() / ".cache/cvs-radar/youtube"))
PROMPTS = ROOT / "scripts" / "prompts"
CVS_TITLE = re.compile(r"超商|便利商店|7-?11|小七|711|全家|萊爾富|OK超商|FamilyMart|7-Eleven", re.I)
FOREIGN_TITLE = re.compile(r"日本|韓國|Lawson|羅森|泰國|香港")
# Titles that never carry a product verdict, measured on the 2026-12 backfill
# (351 videos), so they are skipped before spending a Codex pass:
#   lucky-bag unboxings review the bag, not food (30 empty, 4 with verdicts);
#   food-safety exposés ("真相", "內幕", ...) argue, they do not taste (17 empty, 0 lost);
#   "全家" meaning "the whole family", not FamilyMart (20 empty, 0 lost).
SKIP_TITLE = re.compile(
    r"福袋"
    r"|真相|內幕|黑幕|套路|陰謀|騙|千萬別|代價|化學|食安|為什麼|為何|踩雷|地雷|塌房|致癌"
    r"|全家(?:一起|出動|都|第一次|福|包棟|人|大小)|給全家|全家吃"
)
WHISPER_PROMPT = "以下是繁體中文的超商新品開箱影片，提到7-11、全家、萊爾富的商品、價格和好不好吃。"
# Creator-uploaded tracks only, in preference order. YouTube's automatic tracks
# are no use here: on these channels the "-orig" track is English and the
# Chinese automatic track is a translation of it.
CAPTION_LANGS = ["zh-TW", "zh-Hant", "zh-HK", "zh"]
CJK = re.compile(r"[㐀-鿿]")


def log(message: str) -> None:
    print(f"[youtube] {message}", flush=True)


def api_key() -> str:
    if key := os.environ.get("YOUTUBE_API_KEY"):
        return key
    env = Path(os.environ.get("YOUTUBE_ENV", Path.home() / ".config/youtube/env"))
    for line in env.read_text(encoding="utf-8").splitlines():
        if line.startswith("YOUTUBE_API_KEY="):
            return line.split("=", 1)[1].strip()
    raise SystemExit(f"YOUTUBE_API_KEY not found in {env}")


def api(endpoint: str, key: str, **params: str | int) -> dict:
    url = API + endpoint + "?" + urllib.parse.urlencode({**params, "key": key})
    with urllib.request.urlopen(url, timeout=30) as response:
        return json.load(response)


def iso_seconds(duration: str) -> int:
    match = re.fullmatch(r"P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?", duration)
    days, hours, minutes, seconds = (int(part or 0) for part in match.groups()) if match else (0, 0, 0, 0)
    return ((days * 24 + hours) * 60 + minutes) * 60 + seconds


def is_cvs_title(title: str) -> bool:
    return bool(CVS_TITLE.search(title)) and not FOREIGN_TITLE.search(title) and not SKIP_TITLE.search(title)


def new_videos(key: str, seen: set[str], lookback_days: int) -> list[dict]:
    """Taste-test uploads inside the window that the ledger has not recorded, oldest first."""
    since = datetime.now(timezone.utc) - timedelta(days=lookback_days)
    channels = {channel["id"]: channel["name"] for channel in YOUTUBE["channels"]}
    found = []
    info = api("channels", key, part="contentDetails", id=",".join(channels))
    for channel in info["items"]:
        playlist, token = channel["contentDetails"]["relatedPlaylists"]["uploads"], ""
        for _ in range(MAX_UPLOAD_PAGES):
            page = api("playlistItems", key, part="snippet", playlistId=playlist, maxResults=50, **({"pageToken": token} if token else {}))
            older = False
            for item in page["items"]:
                snippet = item["snippet"]
                published = datetime.fromisoformat(snippet["publishedAt"].replace("Z", "+00:00"))
                older = older or published < since
                video_id = snippet["resourceId"]["videoId"]
                if published >= since and video_id not in seen and is_cvs_title(snippet["title"]):
                    found.append({"video_id": video_id, "channel": channels[channel["id"]],
                                  "published": published.date().isoformat(), "title": snippet["title"],
                                  "description": snippet.get("description", "")[:1500]})
            token = page.get("nextPageToken", "")
            if older or not token:
                break
        else:
            log(f"{channels[channel['id']]}: stopped at the {MAX_UPLOAD_PAGES}-page uploads limit")
    if found:
        details = {}
        for start in range(0, len(found), 50):
            batch = ",".join(video["video_id"] for video in found[start:start + 50])
            details.update({item["id"]: item for item in api("videos", key, part="contentDetails", id=batch)["items"]})
        for video in found:
            video["duration"] = iso_seconds(details.get(video["video_id"], {}).get("contentDetails", {}).get("duration", "PT0S"))
        # Shorts carry no real verdicts and two-hour streams would eat the night.
        found = [video for video in found if 120 <= video["duration"] <= 3600]
    return sorted(found, key=lambda video: video["published"])


def vtt_lines(text: str) -> list[str]:
    """WebVTT cues -> `m:ss text` lines (the whisper transcript format), repeats dropped."""
    lines: list[str] = []
    for block in re.split(r"\n\s*\n", text.replace("\r", "")):
        stamp = re.search(r"(?:(\d+):)?(\d{2}):(\d{2})\.\d+\s+-->", block)
        if not stamp:
            continue
        seconds = int(stamp[1] or 0) * 3600 + int(stamp[2]) * 60 + int(stamp[3])
        # Only the payload after the timing line: a numeric line before it is a cue id,
        # one after it is a price or score said on screen.
        payload = block[stamp.end():].split("\n", 1)[1] if "\n" in block[stamp.end():] else ""
        body = " ".join(
            re.sub(r"<[^>]+>", "", line).strip() for line in payload.splitlines() if line.strip()
        ).strip()
        if body and not (lines and lines[-1].split(" ", 1)[1] == body):
            lines.append(f"{seconds // 60}:{seconds % 60:02d} {body}")
    return lines


def caption_problem(lines: list[str], duration: int) -> str | None:
    """Why these captions can't stand in for a transcript, or None if they can."""
    if len(lines) < 20:
        return f"only {len(lines)} lines"
    text = "".join(line.split(" ", 1)[1] for line in lines)
    letters = [c for c in text if c.isalpha()]
    cjk = sum(bool(CJK.match(c)) for c in letters) / max(len(letters), 1)
    if cjk < 0.6:
        return f"only {cjk:.0%} Chinese characters"
    minutes, seconds = lines[-1].split(" ", 1)[0].split(":")
    covered = (int(minutes) * 60 + int(seconds)) / max(duration, 1)
    if covered < 0.6:
        return f"captions stop at {covered:.0%} of the video"
    return None


def captions(video: dict) -> list[str] | None:
    """The creator's own Chinese captions as transcript lines, or None to fall back to whisper."""
    video_id = video["video_id"]
    with tempfile.TemporaryDirectory() as tmp:
        # --sleep-subtitles: subtitle requests in quick succession get HTTP 429 (yt-dlp #13831).
        try:
            result = subprocess.run(
                ["yt-dlp", "--no-update", "--skip-download", "--write-subs", "--sub-langs", ",".join(CAPTION_LANGS),
                 "--sub-format", "vtt", "--sleep-subtitles", "125", "-o", f"{tmp}/sub",
                 f"https://www.youtube.com/watch?v={video_id}"],
                capture_output=True, text=True, timeout=600,
            )
        except subprocess.TimeoutExpired:
            log(f"{video_id}: caption download timed out, transcribing instead")
            return None
        found = {path.suffixes[-2].lstrip("."): path for path in Path(tmp).glob("sub.*.vtt")}
        if result.returncode:
            log(f"{video_id}: caption download failed, transcribing instead: {result.stderr.strip()[-300:]}")
            return None
        lang = next((lang for lang in CAPTION_LANGS if lang in found), None)
        if lang is None:
            log(f"{video_id}: no creator Chinese captions, transcribing")
            return None
        lines = vtt_lines(found[lang].read_text(encoding="utf-8"))
    if problem := caption_problem(lines, int(video.get("duration") or 0)):
        log(f"{video_id}: {lang} captions rejected ({problem}), transcribing instead")
        return None
    log(f"{video_id}: using creator {lang} captions ({len(lines)} lines)")
    return lines


def transcript(video: dict) -> Path:
    """Cached `m:ss text` transcript: creator captions if usable, else whisper (audio deleted after)."""
    CACHE.mkdir(parents=True, exist_ok=True)
    out = CACHE / f"{video['video_id']}.txt"
    if out.exists() and out.stat().st_size:
        return out
    if lines := captions(video):
        tmp = out.with_suffix(".tmp")
        tmp.write_text("\n".join(lines) + "\n", encoding="utf-8")
        tmp.replace(out)
        return out
    audio = CACHE / f"{video['video_id']}.m4a"
    subprocess.run(
        ["yt-dlp", "--no-update", "-q", "-f", "bestaudio[ext=m4a]/bestaudio", "-o", str(audio),
         f"https://www.youtube.com/watch?v={video['video_id']}"],
        check=True, timeout=900,
    )
    os.environ.setdefault("HF_HUB_OFFLINE", "1")
    from faster_whisper import WhisperModel

    model = WhisperModel(
        "medium",
        device=os.environ.get("WHISPER_DEVICE", "cpu"),
        compute_type=os.environ.get("WHISPER_COMPUTE", "int8"),
    )
    segments, _info = model.transcribe(str(audio), language="zh", vad_filter=True, beam_size=5, initial_prompt=WHISPER_PROMPT)
    lines = [f"{int(s.start) // 60}:{int(s.start) % 60:02d} {s.text.strip()}" for s in segments]
    tmp = out.with_suffix(".tmp")
    tmp.write_text("\n".join(lines) + "\n", encoding="utf-8")
    tmp.replace(out)
    audio.unlink(missing_ok=True)
    return out


def codex(prompt_name: str, video_id: str, work: Path, search: bool = False) -> None:
    prompt = (PROMPTS / prompt_name).read_text(encoding="utf-8").replace("__ID__", video_id)
    prompt_path = work / f"{video_id}.{prompt_name}"
    prompt_path.write_text(prompt, encoding="utf-8")
    subprocess.run(
        ["node", RUNNER, str(prompt_path), "--cwd", str(work), "--model", MODEL, "--allow-non-git",
         "--timeout", "1800000", "--inactivity-timeout", "600000", *(["--search"] if search else [])],
        check=True, stdout=subprocess.DEVNULL, timeout=2000,
    )


def read_json_list(path: Path) -> list:
    data = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(data, list):
        raise ValueError(f"{path.name} is not a JSON array")
    return data


def site_product_ids() -> set[str]:
    data = ROOT / "web" / "public" / "data.json"
    if not data.exists():
        return set()
    return {p["id"] for p in json.loads(data.read_text(encoding="utf-8"))["products"]}


def official_names() -> list[str]:
    """`brand::name` from the stores' own websites (fetch_official_kcal/nutrition.py)."""
    names = set()
    for path in (ROOT / "data/labels/official_kcal.csv", ROOT / "data/labels/official_nutrition.csv"):
        if path.exists():
            with path.open(encoding="utf-8-sig", newline="") as handle:
                names |= {f"{r['brand']}::{r['official_name']}" for r in csv.DictReader(handle) if r.get("official_name")}
    return sorted(names)


def apply_name_fix(row: dict, verdict: dict, duration: int) -> dict:
    """The verifier's web-checked package name, if it passes the same row checks."""
    name = str(verdict.get("name") or "").strip()
    if not name or name == row["product_name"]:
        return row
    fixed = {**row, "product_name": name}
    if errors := review_errors(fixed, duration):
        log(f"{row['video_id']}: ignored name fix {row['product_name']} -> {name}: {'; '.join(errors)}")
        return row
    log(f"{row['video_id']}: name {row['product_name']} -> {name} ({verdict.get('name_source', 'no source')})")
    return fixed


def review_rows(video: dict, work: Path, known_ids: set[str]) -> list[dict]:
    """Extract, check mechanically, verify against the transcript; return the rows to publish."""
    video_id = video["video_id"]
    (work / f"{video_id}.transcript.txt").write_text(transcript(video).read_text(encoding="utf-8"), encoding="utf-8")
    (work / f"{video_id}.meta.json").write_text(json.dumps(
        {key: video[key] for key in ("channel", "published", "title", "description", "duration")}, ensure_ascii=False, indent=1), encoding="utf-8")
    (work / "candidates.txt").write_text("\n".join(sorted(known_ids)) + "\n", encoding="utf-8")
    (work / "official.txt").write_text("\n".join(official_names()) + "\n", encoding="utf-8")

    codex("youtube-extract.md", video_id, work)
    rows = []
    for item in read_json_list(work / f"{video_id}.extract.json"):
        row = {key: str(item.get(key, "") if item.get(key) is not None else "").strip() for key in REVIEW_FIELDS}
        row.update(video_id=video_id, channel=video["channel"], video_date=video["published"])
        if row["product_id"] not in known_ids:
            row["product_id"] = ""
        if errors := review_errors(row, video["duration"]):
            log(f"{video_id}: dropped {row['product_name'] or '?'}: {'; '.join(errors)}")
            continue
        rows.append(row)
    if not rows:
        return []

    (work / f"{video_id}.extract.json").write_text(json.dumps(rows, ensure_ascii=False, indent=1), encoding="utf-8")
    codex("youtube-verify.md", video_id, work, search=True)
    verdicts = {v.get("index"): v for v in read_json_list(work / f"{video_id}.verify.json") if isinstance(v, dict)}
    kept = []
    for index, row in enumerate(rows):
        verdict = verdicts.get(index, {})
        if verdict.get("keep") is True:
            row = apply_name_fix(row, verdict, video["duration"])
            if not row["product_id"] and f"{row['brand']}::{row['product_name']}" in known_ids:
                row["product_id"] = f"{row['brand']}::{row['product_name']}"  # the fixed name is a listed product
            kept.append(row)
        else:  # a missing verdict counts as a rejection
            log(f"{video_id}: verifier dropped {row['product_name']}: {verdict.get('reason', 'no verdict')}")
    return kept


def main() -> int:
    argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter).parse_args()
    key = api_key()
    reviews_path, videos_path = ROOT / REVIEWS_PATH, ROOT / VIDEOS_PATH
    seen = set(load_videos(videos_path))
    videos = new_videos(key, seen, int(os.environ.get("LOOKBACK_DAYS", YOUTUBE.get("lookback_days", 30))))
    limit = int(os.environ.get("MAX_VIDEOS", YOUTUBE.get("max_videos_per_run", 3)))
    log(f"{len(videos)} new video(s); processing up to {limit}")
    known_ids = site_product_ids()
    added = 0
    for video in videos[:limit]:
        now = datetime.now(timezone.utc).isoformat(timespec="seconds")
        try:
            with tempfile.TemporaryDirectory(prefix="youtube-reviews.") as tmp:
                rows = review_rows(video, Path(tmp), known_ids)
        except Exception as error:  # noqa: BLE001 - one bad video must not stop the rest
            log(f"{video['video_id']}: FAILED {type(error).__name__}: {error}")
            # ponytail: a failed video is not retried; delete its ledger line to retry it.
            append_rows(videos_path, VIDEO_FIELDS, [{**video, "status": "failed", "processed_at": now}])
            continue
        append_rows(reviews_path, REVIEW_FIELDS, rows)
        known_ids |= {row["product_id"] or f"{row['brand']}::{row['product_name']}" for row in rows}  # later videos can match these
        append_rows(videos_path, VIDEO_FIELDS, [{**video, "status": "done" if rows else "empty", "processed_at": now}])
        added += len(rows)
        log(f"{video['video_id']} {video['channel']}: {len(rows)} review(s) — {video['title'][:40]}")
    log(f"DONE. reviews added={added}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
