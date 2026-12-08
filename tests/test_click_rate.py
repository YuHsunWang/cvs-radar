import json

from cvs_radar.click_rate import ClickCount, MIN_VIEWS, click_rate, load_click_counts, parse_report_rows, write_click_counts
from web import build_data


def test_rate_needs_enough_views_to_count():
    # 2 views, 2 clicks must not outrank a product seen 500 times.
    assert click_rate(MIN_VIEWS - 1, MIN_VIEWS - 1) is None
    assert click_rate(MIN_VIEWS, 6) == 0.2


def test_clicks_without_a_counted_view_never_push_the_rate_past_one():
    assert click_rate(40, 55) == 1.0


def test_report_rows_skip_unset_item_ids():
    rows = [("7-11::a", "120", "30"), ("(not set)", "999", "9"), ("", "5", "1")]
    assert parse_report_rows(rows) == [ClickCount("7-11::a", 120, 30)]


def test_counts_round_trip_and_a_missing_file_ranks_nothing(tmp_path):
    path = tmp_path / "clicks.csv"
    assert load_click_counts(path) == {}
    write_click_counts([ClickCount("全家::b", 50, 5), ClickCount("7-11::a", 120, 30)], path)
    assert load_click_counts(path) == {"7-11::a": ClickCount("7-11::a", 120, 30), "全家::b": ClickCount("全家::b", 50, 5)}


def test_public_payload_rejects_a_rate_outside_zero_to_one(tmp_path):
    payload = json.loads((build_data.ROOT / "web/public/data.json").read_text())
    payload["products"] = [dict(payload["products"][0], clickRate=1.5)]
    output = tmp_path / "public.json"
    output.write_text("previous")
    try:
        build_data.write_json_atomic(output, payload)
    except ValueError as error:
        assert "click rate" in str(error)
    else:
        raise AssertionError("a click rate above 1 was published")
    assert output.read_text() == "previous"
