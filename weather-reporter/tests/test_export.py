"""Unit tests for JSON, Markdown, and plain-text export utilities."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from weather_reporter.export import (
    ExportFormat,
    export_report,
    infer_export_format,
    serialize_locations,
    serialize_report,
)
from weather_reporter.models import Location, WeatherReport


@pytest.mark.parametrize(
    ("filename", "explicit", "expected"),
    [
        ("report.json", None, ExportFormat.JSON),
        ("report.JSON", None, ExportFormat.JSON),
        ("report.md", None, ExportFormat.MARKDOWN),
        ("report.markdown", None, ExportFormat.MARKDOWN),
        ("report.txt", None, ExportFormat.TEXT),
        ("report.out", None, ExportFormat.TEXT),
        ("report.txt", ExportFormat.JSON, ExportFormat.JSON),
    ],
)
def test_infer_export_format(
    filename: str,
    explicit: ExportFormat | None,
    expected: ExportFormat,
) -> None:
    assert infer_export_format(Path(filename), explicit=explicit) == expected


def test_serialize_report_json_respects_section_flags(sample_report: WeatherReport) -> None:
    raw = serialize_report(
        sample_report,
        ExportFormat.JSON,
        show_current=False,
        show_daily=True,
        show_hourly=False,
    )
    parsed = json.loads(raw)
    assert parsed["current"] is None
    assert len(parsed["daily"]) == 2
    assert parsed["hourly"] == []


def test_serialize_locations(sample_location: Location) -> None:
    raw = serialize_locations([sample_location])
    parsed = json.loads(raw)
    assert parsed["count"] == 1
    assert parsed["results"][0]["name"] == "San Francisco"


def test_export_report_creates_nested_directories(
    sample_report: WeatherReport,
    tmp_path: Path,
) -> None:
    json_dest = tmp_path / "nested" / "dir" / "weather.json"
    saved_path, fmt = export_report(sample_report, json_dest, show_hourly=True)
    assert saved_path == json_dest
    assert fmt == ExportFormat.JSON
    data = json.loads(json_dest.read_text(encoding="utf-8"))
    assert data["location"]["name"] == "San Francisco"
    assert len(data["hourly"]) == 2

    md_dest = tmp_path / "weather.md"
    _, md_fmt = export_report(sample_report, md_dest)
    assert md_fmt == ExportFormat.MARKDOWN
    assert md_dest.read_text(encoding="utf-8").startswith("# Weather Report:")

    txt_dest = tmp_path / "weather.txt"
    _, txt_fmt = export_report(sample_report, txt_dest)
    assert txt_fmt == ExportFormat.TEXT
    assert "Current Conditions" in txt_dest.read_text(encoding="utf-8")
