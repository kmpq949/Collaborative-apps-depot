"""HTTP client for Open-Meteo Geocoding and Forecast APIs."""

from __future__ import annotations

import math
from datetime import datetime, timezone
from typing import Any

import httpx

from weather_reporter.models import (
    CurrentWeather,
    DailyForecast,
    HourlyForecast,
    Location,
    UnitLabels,
    UnitSystem,
    WeatherReport,
)

GEOCODING_API_URL = "https://geocoding-api.open-meteo.com/v1/search"
FORECAST_API_URL = "https://api.open-meteo.com/v1/forecast"

CURRENT_FIELDS = (
    "temperature_2m",
    "relative_humidity_2m",
    "apparent_temperature",
    "is_day",
    "precipitation",
    "weather_code",
    "cloud_cover",
    "pressure_msl",
    "wind_speed_10m",
    "wind_direction_10m",
    "wind_gusts_10m",
)

DAILY_FIELDS = (
    "weather_code",
    "temperature_2m_max",
    "temperature_2m_min",
    "apparent_temperature_max",
    "apparent_temperature_min",
    "sunrise",
    "sunset",
    "uv_index_max",
    "precipitation_sum",
    "precipitation_probability_max",
    "wind_speed_10m_max",
    "wind_direction_10m_dominant",
)

HOURLY_FIELDS = (
    "temperature_2m",
    "relative_humidity_2m",
    "apparent_temperature",
    "precipitation_probability",
    "precipitation",
    "weather_code",
    "wind_speed_10m",
    "wind_direction_10m",
    "uv_index",
)

HPA_TO_INHG = 0.02952998
METERS_TO_FEET = 3.28084


class WeatherClientError(Exception):
    """Base error raised by OpenMeteoClient."""


class LocationNotFoundError(WeatherClientError):
    """Raised when geocoding yields no matching locations."""


class APIRequestError(WeatherClientError):
    """Raised on network errors, non-2xx responses, or invalid API payloads."""


def _safe_index(values: list[Any] | None, index: int) -> Any:
    if values is None or index >= len(values):
        return None
    return values[index]


def _parse_location(item: dict[str, Any]) -> Location:
    return Location(
        name=str(item["name"]),
        latitude=float(item["latitude"]),
        longitude=float(item["longitude"]),
        country=item.get("country"),
        country_code=item.get("country_code"),
        admin1=item.get("admin1"),
        timezone=item.get("timezone"),
        elevation=float(item["elevation"]) if item.get("elevation") is not None else None,
        population=int(item["population"]) if item.get("population") is not None else None,
    )


def _matches_country(location: Location, country_filter: str) -> bool:
    needle = country_filter.strip().lower()
    if not needle:
        return True
    if location.country_code and location.country_code.lower() == needle:
        return True
    return bool(location.country and needle in location.country.lower())


def _matches_hints(location: Location, hints: list[str]) -> bool:
    haystacks = [
        (location.admin1 or "").lower(),
        (location.country or "").lower(),
        (location.country_code or "").lower(),
    ]
    for hint in hints:
        h = hint.strip().lower()
        if not h:
            continue
        if not any(h == field or (len(h) > 2 and h in field) for field in haystacks if field):
            return False
    return True


class OpenMeteoClient:
    """Client wrapping Open-Meteo's free Geocoding and Forecast endpoints."""

    def __init__(
        self,
        *,
        timeout: float = 15.0,
        geocoding_url: str = GEOCODING_API_URL,
        forecast_url: str = FORECAST_API_URL,
        http_client: httpx.Client | None = None,
    ) -> None:
        self.timeout = timeout
        self.geocoding_url = geocoding_url
        self.forecast_url = forecast_url
        self._owns_client = http_client is None
        self._client = http_client or httpx.Client(
            timeout=timeout,
            headers={"User-Agent": "weather-reporter/0.1.0 (+https://open-meteo.com/)"},
        )

    def __enter__(self) -> OpenMeteoClient:
        return self

    def __exit__(self, *args: object) -> None:
        self.close()

    def close(self) -> None:
        """Close the underlying HTTP client if owned by this instance."""
        if self._owns_client:
            self._client.close()

    def _get_json(self, url: str, params: dict[str, Any]) -> dict[str, Any]:
        try:
            response = self._client.get(url, params=params)
            response.raise_for_status()
        except httpx.TimeoutException as exc:
            raise APIRequestError(f"Request timed out after {self.timeout}s: {url}") from exc
        except httpx.HTTPStatusError as exc:
            detail = ""
            try:
                body = exc.response.json()
                if isinstance(body, dict) and body.get("reason"):
                    detail = f" ({body['reason']})"
            except ValueError:
                pass
            raise APIRequestError(
                f"Open-Meteo API returned HTTP {exc.response.status_code}{detail}"
            ) from exc
        except httpx.HTTPError as exc:
            raise APIRequestError(f"Network error contacting Open-Meteo: {exc}") from exc

        try:
            payload = response.json()
        except ValueError as exc:
            raise APIRequestError("Open-Meteo returned invalid JSON.") from exc

        if not isinstance(payload, dict):
            raise APIRequestError("Unexpected non-object JSON payload from Open-Meteo.")
        if payload.get("error"):
            reason = payload.get("reason", "Unknown API error")
            raise APIRequestError(f"Open-Meteo API error: {reason}")
        return payload

    def search_locations(
        self,
        query: str,
        *,
        count: int = 5,
        language: str = "en",
        country: str | None = None,
    ) -> list[Location]:
        """Search locations by city name with optional country or comma-separated hints."""
        cleaned = query.strip()
        if not cleaned:
            raise ValueError("Location query must not be empty.")
        if count < 1 or count > 100:
            raise ValueError("Search count must be between 1 and 100.")

        parts = [p.strip() for p in cleaned.split(",") if p.strip()]
        city_query = parts[0]
        hints = parts[1:]

        fetch_count = min(max(count * 4, 20) if (country or hints) else count, 100)

        results: list[dict[str, Any]] = []
        if not hints:
            payload = self._get_json(
                self.geocoding_url,
                {"name": cleaned, "count": fetch_count, "language": language, "format": "json"},
            )
            results = payload.get("results") or []
        else:
            # First try exact query; Open-Meteo often requires just the city name, so fall back.
            payload = self._get_json(
                self.geocoding_url,
                {"name": cleaned, "count": fetch_count, "language": language, "format": "json"},
            )
            results = payload.get("results") or []
            if not results:
                payload = self._get_json(
                    self.geocoding_url,
                    {
                        "name": city_query,
                        "count": fetch_count,
                        "language": language,
                        "format": "json",
                    },
                )
                results = payload.get("results") or []

        locations = [_parse_location(item) for item in results]

        if country:
            locations = [loc for loc in locations if _matches_country(loc, country)]
        if hints:
            hint_matches = [loc for loc in locations if _matches_hints(loc, hints)]
            locations = hint_matches

        return locations[:count]

    def resolve_location(self, query: str, *, country: str | None = None) -> Location:
        """Resolve a location query to the top matching Location or raise LocationNotFoundError."""
        matches = self.search_locations(query, count=5, country=country)
        if not matches:
            suffix = f" in country '{country}'" if country else ""
            raise LocationNotFoundError(f"No locations found matching '{query}'{suffix}.")
        return matches[0]

    def get_weather(
        self,
        location: Location,
        *,
        units: UnitSystem = UnitSystem.METRIC,
        days: int = 5,
        include_hourly: bool = False,
        hours: int = 24,
    ) -> WeatherReport:
        """Fetch current conditions, multi-day forecast, and optional hourly forecast."""
        if not (-90.0 <= location.latitude <= 90.0):
            raise ValueError(f"Latitude must be between -90 and 90, got {location.latitude}.")
        if not (-180.0 <= location.longitude <= 180.0):
            raise ValueError(f"Longitude must be between -180 and 180, got {location.longitude}.")
        if not (1 <= days <= 16):
            raise ValueError(f"Forecast days must be between 1 and 16, got {days}.")
        if not (1 <= hours <= 168):
            raise ValueError(f"Hourly forecast length must be between 1 and 168, got {hours}.")

        request_days = days
        if include_hourly:
            # Ensure enough forecast days are fetched to cover upcoming hours after current time.
            request_days = min(16, max(days, math.ceil(hours / 24) + 1))

        params: dict[str, Any] = {
            "latitude": location.latitude,
            "longitude": location.longitude,
            "current": ",".join(CURRENT_FIELDS),
            "daily": ",".join(DAILY_FIELDS),
            "timezone": "auto",
            "forecast_days": request_days,
        }
        if include_hourly:
            params["hourly"] = ",".join(HOURLY_FIELDS)

        if units == UnitSystem.IMPERIAL:
            params["temperature_unit"] = "fahrenheit"
            params["wind_speed_unit"] = "mph"
            params["precipitation_unit"] = "inch"
        else:
            params["temperature_unit"] = "celsius"
            params["wind_speed_unit"] = "kmh"
            params["precipitation_unit"] = "mm"

        payload = self._get_json(self.forecast_url, params)

        tz_name = str(payload.get("timezone") or location.timezone or "UTC")
        tz_abbr = str(payload.get("timezone_abbreviation") or "UTC")
        utc_offset = int(payload.get("utc_offset_seconds") or 0)

        elevation = location.elevation
        if elevation is None and payload.get("elevation") is not None:
            elevation = float(payload["elevation"])
        if elevation is not None and units == UnitSystem.IMPERIAL:
            elevation = round(elevation * METERS_TO_FEET, 1)

        enriched_location = Location(
            name=location.name,
            latitude=location.latitude,
            longitude=location.longitude,
            country=location.country,
            country_code=location.country_code,
            admin1=location.admin1,
            timezone=tz_name,
            elevation=elevation,
            population=location.population,
        )

        current = self._parse_current(payload.get("current"), units=units)
        daily = self._parse_daily(payload.get("daily"), limit=days)
        hourly = (
            self._parse_hourly(
                payload.get("hourly"),
                current_time=current.time if current else None,
                limit=hours,
            )
            if include_hourly
            else []
        )

        return WeatherReport(
            location=enriched_location,
            units=units,
            unit_labels=UnitLabels.for_system(units),
            timezone=tz_name,
            timezone_abbreviation=tz_abbr,
            utc_offset_seconds=utc_offset,
            generated_at=datetime.now(timezone.utc).replace(microsecond=0).isoformat(),
            current=current,
            daily=daily,
            hourly=hourly,
        )

    @staticmethod
    def _parse_current(data: dict[str, Any] | None, *, units: UnitSystem) -> CurrentWeather | None:
        if not data or "temperature_2m" not in data:
            return None
        pressure = data.get("pressure_msl")
        if pressure is not None:
            pressure = (
                round(float(pressure) * HPA_TO_INHG, 2)
                if units == UnitSystem.IMPERIAL
                else round(float(pressure), 1)
            )
        gusts = data.get("wind_gusts_10m")
        return CurrentWeather(
            time=str(data.get("time", "")),
            temperature=float(data["temperature_2m"]),
            apparent_temperature=float(data.get("apparent_temperature", data["temperature_2m"])),
            relative_humidity=data.get("relative_humidity_2m", 0),
            is_day=bool(data.get("is_day", 1)),
            precipitation=float(data.get("precipitation") or 0.0),
            weather_code=int(data.get("weather_code", 0)),
            cloud_cover=data.get("cloud_cover", 0),
            pressure_msl=pressure,
            wind_speed=float(data.get("wind_speed_10m") or 0.0),
            wind_direction=data.get("wind_direction_10m", 0),
            wind_gusts=float(gusts) if gusts is not None else None,
        )

    @staticmethod
    def _parse_daily(data: dict[str, Any] | None, *, limit: int) -> list[DailyForecast]:
        if not data or not data.get("time"):
            return []
        times: list[str] = data["time"]
        forecasts: list[DailyForecast] = []
        for idx, date_str in enumerate(times[:limit]):
            t_max = _safe_index(data.get("temperature_2m_max"), idx)
            t_min = _safe_index(data.get("temperature_2m_min"), idx)
            if t_max is None or t_min is None:
                continue
            code = _safe_index(data.get("weather_code"), idx)
            forecasts.append(
                DailyForecast(
                    date=str(date_str),
                    weather_code=int(code) if code is not None else 0,
                    temperature_max=float(t_max),
                    temperature_min=float(t_min),
                    apparent_temperature_max=_safe_index(data.get("apparent_temperature_max"), idx),
                    apparent_temperature_min=_safe_index(data.get("apparent_temperature_min"), idx),
                    sunrise=_safe_index(data.get("sunrise"), idx),
                    sunset=_safe_index(data.get("sunset"), idx),
                    uv_index_max=_safe_index(data.get("uv_index_max"), idx),
                    precipitation_sum=_safe_index(data.get("precipitation_sum"), idx),
                    precipitation_probability_max=_safe_index(
                        data.get("precipitation_probability_max"), idx
                    ),
                    wind_speed_max=_safe_index(data.get("wind_speed_10m_max"), idx),
                    wind_direction_dominant=_safe_index(
                        data.get("wind_direction_10m_dominant"), idx
                    ),
                )
            )
        return forecasts

    @staticmethod
    def _parse_hourly(
        data: dict[str, Any] | None,
        *,
        current_time: str | None,
        limit: int,
    ) -> list[HourlyForecast]:
        if not data or not data.get("time"):
            return []
        times: list[str] = data["time"]
        start_idx = 0
        if current_time:
            # Match the current local hour or later (e.g., "2026-11-26T12:45" -> "2026-11-26T12").
            current_hour = current_time[:13]
            for i, ts in enumerate(times):
                if str(ts)[:13] >= current_hour:
                    start_idx = i
                    break

        forecasts: list[HourlyForecast] = []
        for idx in range(start_idx, min(len(times), start_idx + limit)):
            temp = _safe_index(data.get("temperature_2m"), idx)
            if temp is None:
                continue
            code = _safe_index(data.get("weather_code"), idx)
            forecasts.append(
                HourlyForecast(
                    time=str(times[idx]),
                    temperature=float(temp),
                    apparent_temperature=_safe_index(data.get("apparent_temperature"), idx),
                    relative_humidity=_safe_index(data.get("relative_humidity_2m"), idx),
                    precipitation_probability=_safe_index(
                        data.get("precipitation_probability"), idx
                    ),
                    precipitation=_safe_index(data.get("precipitation"), idx),
                    weather_code=int(code) if code is not None else 0,
                    wind_speed=_safe_index(data.get("wind_speed_10m"), idx),
                    wind_direction=_safe_index(data.get("wind_direction_10m"), idx),
                    uv_index=_safe_index(data.get("uv_index"), idx),
                )
            )
        return forecasts
