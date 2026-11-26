"""Unit tests for typed data models and serialization."""

from __future__ import annotations

from weather_reporter.models import Location, UnitLabels, UnitSystem, WeatherReport


def test_unit_labels_metric_and_imperial() -> None:
    metric = UnitLabels.for_system(UnitSystem.METRIC)
    assert metric.to_dict() == {
        "temperature": "°C",
        "wind_speed": "km/h",
        "precipitation": "mm",
        "pressure": "hPa",
        "elevation": "m",
    }

    imperial = UnitLabels.for_system(UnitSystem.IMPERIAL)
    assert imperial.to_dict() == {
        "temperature": "°F",
        "wind_speed": "mph",
        "precipitation": "in",
        "pressure": "inHg",
        "elevation": "ft",
    }


def test_location_display_name_deduplicates_and_handles_missing() -> None:
    full = Location(
        name="San Francisco",
        latitude=37.77,
        longitude=-122.42,
        admin1="California",
        country="United States",
    )
    assert full.display_name == "San Francisco, California, United States"

    same_admin = Location(
        name="Berlin",
        latitude=52.52,
        longitude=13.40,
        admin1="Berlin",
        country="Germany",
    )
    assert same_admin.display_name == "Berlin, Germany"

    coords_only = Location(name="35.6762, 139.6503", latitude=35.6762, longitude=139.6503)
    assert coords_only.display_name == "35.6762, 139.6503"


def test_weather_report_to_dict(sample_report: WeatherReport) -> None:
    data = sample_report.to_dict()
    assert data["units"] == "metric"
    assert data["unit_labels"]["temperature"] == "°C"
    assert data["location"]["display_name"] == "San Francisco, California, United States"
    assert data["current"]["condition"] == "Partly cloudy"
    assert data["current"]["wind_compass"] == "WNW"
    assert len(data["daily"]) == 2
    assert data["daily"][1]["condition"] == "Slight rain"
    assert len(data["hourly"]) == 2
    assert data["hourly"][0]["uv_category"] == "Moderate"
