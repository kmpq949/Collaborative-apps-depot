"""Unit tests for Rich terminal, plain-text, and Markdown formatters."""

from __future__ import annotations

from dataclasses import replace
from io import StringIO

from rich.console import Console

from weather_reporter.formatter import (
    _build_temp_bar,
    _format_clock_time,
    _format_day_label,
    _format_hour_label,
    render_location_search,
    render_report_to_markdown,
    render_report_to_text,
    render_weather_report,
)
from weather_reporter.models import Location, UnitLabels, UnitSystem, WeatherReport


def test_render_weather_report_all_sections(sample_report: WeatherReport) -> None:
    buffer = StringIO()
    console = Console(file=buffer, no_color=True, width=120, force_terminal=False)
    render_weather_report(
        sample_report,
        console,
        show_current=True,
        show_daily=True,
        show_hourly=True,
    )
    output = buffer.getvalue()
    assert "San Francisco, California, United States" in output
    assert "Current Conditions" in output
    assert "Partly cloudy" in output
    assert "15.4°C" in output
    assert "2-Day Forecast" in output
    assert "Hourly Forecast (Next 2 Hours)" in output
    assert "Open-Meteo.com" in output


def test_render_weather_report_imperial(sample_report: WeatherReport) -> None:
    imperial_report = replace(
        sample_report,
        units=UnitSystem.IMPERIAL,
        unit_labels=UnitLabels.for_system(UnitSystem.IMPERIAL),
    )
    text = render_report_to_text(imperial_report, show_hourly=False)
    assert "Imperial" in text
    assert "°F" in text
    assert "mph" in text
    assert "inHg" in text
    assert "Hourly Forecast" not in text


def test_render_report_to_markdown(sample_report: WeatherReport) -> None:
    md = render_report_to_markdown(
        sample_report,
        show_current=True,
        show_daily=True,
        show_hourly=True,
    )
    assert md.startswith("# Weather Report: San Francisco, California, United States")
    assert "## Current Conditions" in md
    assert "## 2-Day Forecast" in md
    assert "## Hourly Forecast (Next 2 Hours)" in md
    assert "| Temperature | 15.4°C |" in md
    assert "Open-Meteo" in md


def test_render_location_search(sample_location: Location) -> None:
    buffer = StringIO()
    console = Console(file=buffer, no_color=True, width=120, force_terminal=False)
    render_location_search("San Francisco", [sample_location], console)
    output = buffer.getvalue()
    assert 'Matching Locations for "San Francisco"' in output
    assert "California" in output
    assert "United States (US)" in output
    assert "864,816" in output


def test_formatter_helper_edge_cases() -> None:
    assert _format_day_label("not-a-date") == "not-a-date"
    assert _format_hour_label("not-an-hour") == "not-an-hour"
    assert _format_clock_time(None) == "—"
    assert _format_clock_time("invalid") == "invalid"
    flat_bar = _build_temp_bar(10.0, 10.0, 10.0, 10.0, width=8)
    assert len(flat_bar.plain) == 8
