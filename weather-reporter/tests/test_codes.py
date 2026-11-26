"""Unit tests for WMO weather codes and formatting helper utilities."""

from __future__ import annotations

import pytest

from weather_reporter.codes import (
    describe_weather_code,
    temperature_style,
    uv_index_category,
    wind_direction_to_compass,
)


def test_describe_known_weather_code_day_and_night() -> None:
    clear = describe_weather_code(0)
    assert clear.code == 0
    assert clear.description == "Clear sky"
    assert clear.icon(is_day=True) == "☀️"
    assert clear.icon(is_day=False) == "🌙"


def test_describe_unknown_weather_code_fallback() -> None:
    unknown = describe_weather_code(999)
    assert unknown.code == 999
    assert "999" in unknown.description
    assert unknown.icon(True) == "🌡️"


@pytest.mark.parametrize(
    ("degrees", "expected"),
    [
        (0, "N"),
        (360, "N"),
        (355, "N"),
        (45, "NE"),
        (90, "E"),
        (135, "SE"),
        (180, "S"),
        (225, "SW"),
        (270, "W"),
        (315, "NW"),
        (-90, "W"),
        (None, "—"),
    ],
)
def test_wind_direction_to_compass(degrees: float | None, expected: str) -> None:
    assert wind_direction_to_compass(degrees) == expected


@pytest.mark.parametrize(
    ("uv", "expected_label"),
    [
        (None, "—"),
        (0.0, "Low"),
        (2.9, "Low"),
        (3.0, "Moderate"),
        (5.9, "Moderate"),
        (6.0, "High"),
        (7.9, "High"),
        (8.0, "Very High"),
        (10.9, "Very High"),
        (11.0, "Extreme"),
        (14.5, "Extreme"),
    ],
)
def test_uv_index_category(uv: float | None, expected_label: str) -> None:
    label, style = uv_index_category(uv)
    assert label == expected_label
    assert style


@pytest.mark.parametrize(
    ("temp", "is_imperial", "expected_style"),
    [
        (-5.0, False, "bold bright_cyan"),
        (5.0, False, "cyan"),
        (15.0, False, "green"),
        (23.0, False, "yellow"),
        (30.0, False, "dark_orange"),
        (38.0, False, "bold red"),
        (32.0, True, "bold bright_cyan"),
        (95.0, True, "bold red"),
    ],
)
def test_temperature_style(temp: float, is_imperial: bool, expected_style: str) -> None:
    assert temperature_style(temp, is_imperial=is_imperial) == expected_style
