"""Unit tests for OpenMeteoClient using httpx.MockTransport."""

from __future__ import annotations

from typing import Any

import httpx
import pytest

from tests.conftest import make_mock_client
from weather_reporter.client import (
    APIRequestError,
    LocationNotFoundError,
    OpenMeteoClient,
)
from weather_reporter.models import Location, UnitSystem


def test_search_locations_basic(sample_geocoding_payload: dict[str, Any]) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        assert "geocoding-api.open-meteo.com" in str(request.url)
        assert request.url.params["name"] == "San Francisco"
        return httpx.Response(200, json=sample_geocoding_payload)

    with make_mock_client(handler) as client:
        results = client.search_locations("San Francisco", count=5)

    assert len(results) == 2
    assert results[0].name == "San Francisco"
    assert results[0].country_code == "US"
    assert results[1].country_code == "AR"


def test_search_locations_country_filter(sample_geocoding_payload: dict[str, Any]) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json=sample_geocoding_payload)

    with make_mock_client(handler) as client:
        ar_by_code = client.search_locations("San Francisco", country="ar")
        us_by_name = client.search_locations("San Francisco", country="united")

    assert len(ar_by_code) == 1
    assert ar_by_code[0].country == "Argentina"
    assert len(us_by_name) == 1
    assert us_by_name[0].country_code == "US"


def test_search_locations_comma_fallback(sample_geocoding_payload: dict[str, Any]) -> None:
    calls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        query_name = request.url.params["name"]
        calls.append(query_name)
        if "," in query_name:
            return httpx.Response(200, json={})
        return httpx.Response(200, json=sample_geocoding_payload)

    with make_mock_client(handler) as client:
        matches = client.search_locations("San Francisco, California")

    assert calls == ["San Francisco, California", "San Francisco"]
    assert len(matches) == 1
    assert matches[0].admin1 == "California"


def test_search_locations_validation() -> None:
    client = make_mock_client(lambda _: httpx.Response(200, json={}))
    with pytest.raises(ValueError, match="empty"):
        client.search_locations("   ")
    with pytest.raises(ValueError, match="between 1 and 100"):
        client.search_locations("Paris", count=0)


def test_resolve_location_not_found() -> None:
    client = make_mock_client(lambda _: httpx.Response(200, json={}))
    with pytest.raises(LocationNotFoundError, match="Atlantis"):
        client.resolve_location("Atlantis", country="US")


def test_get_weather_metric_and_hourly_slicing(
    sample_location: Location,
    sample_forecast_payload: dict[str, Any],
) -> None:
    captured_params: dict[str, str] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        captured_params.update(dict(request.url.params))
        return httpx.Response(200, json=sample_forecast_payload)

    with make_mock_client(handler) as client:
        report = client.get_weather(
            sample_location,
            units=UnitSystem.METRIC,
            days=2,
            include_hourly=True,
            hours=3,
        )

    assert captured_params["temperature_unit"] == "celsius"
    assert captured_params["wind_speed_unit"] == "kmh"
    assert captured_params["precipitation_unit"] == "mm"
    assert "hourly" in captured_params

    assert report.units == UnitSystem.METRIC
    assert report.current is not None
    assert report.current.pressure_msl == 1018.5
    assert report.location.elevation == 16.0
    assert len(report.daily) == 2
    # Current time is 12:15 -> hourly slicing starts at 12:00 and yields 3 entries.
    assert [h.time for h in report.hourly] == [
        "2026-11-26T12:00",
        "2026-11-26T13:00",
        "2026-11-26T14:00",
    ]


def test_get_weather_imperial_conversions(
    sample_location: Location,
    sample_forecast_payload: dict[str, Any],
) -> None:
    captured_params: dict[str, str] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        captured_params.update(dict(request.url.params))
        return httpx.Response(200, json=sample_forecast_payload)

    with make_mock_client(handler) as client:
        report = client.get_weather(
            sample_location,
            units=UnitSystem.IMPERIAL,
            days=3,
            include_hourly=False,
        )

    assert captured_params["temperature_unit"] == "fahrenheit"
    assert captured_params["wind_speed_unit"] == "mph"
    assert captured_params["precipitation_unit"] == "inch"
    assert "hourly" not in captured_params

    assert report.units == UnitSystem.IMPERIAL
    assert report.unit_labels.pressure == "inHg"
    assert report.current is not None
    assert report.current.pressure_msl == pytest.approx(30.08, abs=0.01)
    assert report.location.elevation == pytest.approx(52.5, abs=0.1)
    assert report.hourly == []


def test_get_weather_expands_forecast_days_for_long_hourly(
    sample_location: Location,
    sample_forecast_payload: dict[str, Any],
) -> None:
    captured_params: dict[str, str] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        captured_params.update(dict(request.url.params))
        return httpx.Response(200, json=sample_forecast_payload)

    with make_mock_client(handler) as client:
        client.get_weather(sample_location, days=2, include_hourly=True, hours=72)

    assert int(captured_params["forecast_days"]) >= 4


@pytest.mark.parametrize(
    ("kwargs", "match"),
    [
        ({"days": 0}, "Forecast days"),
        ({"days": 17}, "Forecast days"),
        ({"hours": 0}, "Hourly forecast"),
        ({"hours": 200}, "Hourly forecast"),
    ],
)
def test_get_weather_parameter_validation(
    sample_location: Location,
    kwargs: dict[str, Any],
    match: str,
) -> None:
    client = make_mock_client(lambda _: httpx.Response(200, json={}))
    with pytest.raises(ValueError, match=match):
        client.get_weather(sample_location, **kwargs)


def test_get_weather_coordinate_validation() -> None:
    client = make_mock_client(lambda _: httpx.Response(200, json={}))
    with pytest.raises(ValueError, match="Latitude"):
        client.get_weather(Location(name="Bad", latitude=95.0, longitude=0.0))
    with pytest.raises(ValueError, match="Longitude"):
        client.get_weather(Location(name="Bad", latitude=0.0, longitude=185.0))


def test_api_error_handling(sample_location: Location) -> None:
    # HTTP 400 with Open-Meteo reason
    bad_req = make_mock_client(
        lambda _: httpx.Response(400, json={"error": True, "reason": "Invalid latitude"})
    )
    with pytest.raises(APIRequestError, match="Invalid latitude"):
        bad_req.get_weather(sample_location)

    # API-level error on HTTP 200
    api_err = make_mock_client(
        lambda _: httpx.Response(200, json={"error": True, "reason": "Quota exceeded"})
    )
    with pytest.raises(APIRequestError, match="Quota exceeded"):
        api_err.get_weather(sample_location)

    # Invalid JSON
    bad_json = make_mock_client(lambda _: httpx.Response(200, text="not-json"))
    with pytest.raises(APIRequestError, match="invalid JSON"):
        bad_json.get_weather(sample_location)

    # Non-dict JSON
    list_json = make_mock_client(lambda _: httpx.Response(200, json=[1, 2, 3]))
    with pytest.raises(APIRequestError, match="non-object"):
        list_json.get_weather(sample_location)

    # Timeout
    def timeout_handler(_: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("timed out")

    timeout_client = make_mock_client(timeout_handler)
    with pytest.raises(APIRequestError, match="timed out"):
        timeout_client.get_weather(sample_location)

    # Generic network error
    def net_handler(_: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("DNS failure")

    net_client = make_mock_client(net_handler)
    with pytest.raises(APIRequestError, match="Network error"):
        net_client.get_weather(sample_location)


def test_client_owns_default_http_client_and_closes_cleanly() -> None:
    with OpenMeteoClient(timeout=5.0) as client:
        assert client._owns_client is True
    assert client._client.is_closed
