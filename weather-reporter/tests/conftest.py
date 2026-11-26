"""Shared pytest fixtures and mocked Open-Meteo payloads."""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

import httpx
import pytest

from weather_reporter.client import OpenMeteoClient
from weather_reporter.models import (
    CurrentWeather,
    DailyForecast,
    HourlyForecast,
    Location,
    UnitLabels,
    UnitSystem,
    WeatherReport,
)


@pytest.fixture
def sample_geocoding_payload() -> dict[str, Any]:
    return {
        "results": [
            {
                "id": 5391959,
                "name": "San Francisco",
                "latitude": 37.77493,
                "longitude": -122.41942,
                "elevation": 16.0,
                "country_code": "US",
                "country": "United States",
                "admin1": "California",
                "timezone": "America/Los_Angeles",
                "population": 864816,
            },
            {
                "id": 3837675,
                "name": "San Francisco",
                "latitude": -31.42797,
                "longitude": -62.08266,
                "elevation": 115.0,
                "country_code": "AR",
                "country": "Argentina",
                "admin1": "Cordoba",
                "timezone": "America/Argentina/Cordoba",
                "population": 59062,
            },
        ]
    }


@pytest.fixture
def sample_forecast_payload() -> dict[str, Any]:
    return {
        "latitude": 37.7749,
        "longitude": -122.4194,
        "elevation": 16.0,
        "timezone": "America/Los_Angeles",
        "timezone_abbreviation": "PST",
        "utc_offset_seconds": -28800,
        "current": {
            "time": "2026-11-26T12:15",
            "temperature_2m": 15.4,
            "relative_humidity_2m": 68,
            "apparent_temperature": 14.2,
            "is_day": 1,
            "precipitation": 0.0,
            "weather_code": 2,
            "cloud_cover": 45,
            "pressure_msl": 1018.5,
            "wind_speed_10m": 14.8,
            "wind_direction_10m": 290,
            "wind_gusts_10m": 24.1,
        },
        "daily": {
            "time": ["2026-11-26", "2026-11-27", "2026-11-28"],
            "weather_code": [2, 61, 0],
            "temperature_2m_max": [17.5, 14.0, 19.2],
            "temperature_2m_min": [9.8, 8.5, 10.1],
            "apparent_temperature_max": [16.5, 12.8, 18.6],
            "apparent_temperature_min": [8.4, 7.0, 9.2],
            "sunrise": [
                "2026-11-26T07:02",
                "2026-11-27T07:03",
                "2026-11-28T07:04",
            ],
            "sunset": [
                "2026-11-26T16:52",
                "2026-11-27T16:52",
                "2026-11-28T16:51",
            ],
            "uv_index_max": [3.4, 1.9, 4.1],
            "precipitation_sum": [0.0, 6.4, 0.0],
            "precipitation_probability_max": [10, 85, 5],
            "wind_speed_10m_max": [18.5, 25.0, 11.2],
            "wind_direction_10m_dominant": [295, 210, 340],
        },
        "hourly": {
            "time": [
                "2026-11-26T10:00",
                "2026-11-26T11:00",
                "2026-11-26T12:00",
                "2026-11-26T13:00",
                "2026-11-26T14:00",
                "2026-11-26T22:00",
            ],
            "temperature_2m": [13.0, 14.2, 15.4, 16.5, 17.1, 11.3],
            "relative_humidity_2m": [75, 71, 68, 62, 60, 82],
            "apparent_temperature": [12.0, 13.1, 14.2, 15.4, 16.0, 10.1],
            "precipitation_probability": [5, 5, 10, 15, 20, 30],
            "precipitation": [0.0, 0.0, 0.0, 0.2, 0.4, 0.0],
            "weather_code": [1, 2, 2, 3, 61, 0],
            "wind_speed_10m": [11.0, 12.5, 14.8, 16.0, 17.5, 9.2],
            "wind_direction_10m": [280, 285, 290, 295, 300, 315],
            "uv_index": [2.1, 3.0, 3.4, 3.1, 2.2, 0.0],
        },
    }


@pytest.fixture
def sample_location() -> Location:
    return Location(
        name="San Francisco",
        latitude=37.77493,
        longitude=-122.41942,
        country="United States",
        country_code="US",
        admin1="California",
        timezone="America/Los_Angeles",
        elevation=16.0,
        population=864816,
    )


@pytest.fixture
def sample_report(sample_location: Location) -> WeatherReport:
    return WeatherReport(
        location=sample_location,
        units=UnitSystem.METRIC,
        unit_labels=UnitLabels.for_system(UnitSystem.METRIC),
        timezone="America/Los_Angeles",
        timezone_abbreviation="PST",
        utc_offset_seconds=-28800,
        generated_at="2026-11-26T20:15:00+00:00",
        current=CurrentWeather(
            time="2026-11-26T12:15",
            temperature=15.4,
            apparent_temperature=14.2,
            relative_humidity=68,
            is_day=True,
            precipitation=0.0,
            weather_code=2,
            cloud_cover=45,
            pressure_msl=1018.5,
            wind_speed=14.8,
            wind_direction=290,
            wind_gusts=24.1,
        ),
        daily=[
            DailyForecast(
                date="2026-11-26",
                weather_code=2,
                temperature_max=17.5,
                temperature_min=9.8,
                apparent_temperature_max=16.5,
                apparent_temperature_min=8.4,
                sunrise="2026-11-26T07:02",
                sunset="2026-11-26T16:52",
                uv_index_max=3.4,
                precipitation_sum=0.0,
                precipitation_probability_max=10,
                wind_speed_max=18.5,
                wind_direction_dominant=295,
            ),
            DailyForecast(
                date="2026-11-27",
                weather_code=61,
                temperature_max=14.0,
                temperature_min=8.5,
                apparent_temperature_max=12.8,
                apparent_temperature_min=7.0,
                sunrise="2026-11-27T07:03",
                sunset="2026-11-27T16:52",
                uv_index_max=1.9,
                precipitation_sum=6.4,
                precipitation_probability_max=85,
                wind_speed_max=25.0,
                wind_direction_dominant=210,
            ),
        ],
        hourly=[
            HourlyForecast(
                time="2026-11-26T12:00",
                temperature=15.4,
                apparent_temperature=14.2,
                relative_humidity=68,
                precipitation_probability=10,
                precipitation=0.0,
                weather_code=2,
                wind_speed=14.8,
                wind_direction=290,
                uv_index=3.4,
            ),
            HourlyForecast(
                time="2026-11-26T13:00",
                temperature=16.5,
                apparent_temperature=15.4,
                relative_humidity=62,
                precipitation_probability=15,
                precipitation=0.2,
                weather_code=3,
                wind_speed=16.0,
                wind_direction=295,
                uv_index=3.1,
            ),
        ],
    )


def make_mock_client(handler: Callable[[httpx.Request], httpx.Response]) -> OpenMeteoClient:
    """Construct an OpenMeteoClient backed by an httpx.MockTransport."""
    transport = httpx.MockTransport(handler)
    http_client = httpx.Client(transport=transport)
    return OpenMeteoClient(http_client=http_client)
