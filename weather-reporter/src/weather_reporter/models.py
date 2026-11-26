"""Typed data models for locations, weather observations, and forecasts."""

from __future__ import annotations

from dataclasses import dataclass, field
from enum import Enum
from typing import Any

from weather_reporter.codes import (
    describe_weather_code,
    uv_index_category,
    wind_direction_to_compass,
)


class UnitSystem(str, Enum):
    """Supported measurement unit systems."""

    METRIC = "metric"
    IMPERIAL = "imperial"


@dataclass(frozen=True)
class UnitLabels:
    """Display labels corresponding to a UnitSystem."""

    temperature: str
    wind_speed: str
    precipitation: str
    pressure: str
    elevation: str

    @classmethod
    def for_system(cls, units: UnitSystem) -> UnitLabels:
        """Create standard unit labels for metric or imperial systems."""
        if units == UnitSystem.IMPERIAL:
            return cls(
                temperature="°F",
                wind_speed="mph",
                precipitation="in",
                pressure="inHg",
                elevation="ft",
            )
        return cls(
            temperature="°C",
            wind_speed="km/h",
            precipitation="mm",
            pressure="hPa",
            elevation="m",
        )

    def to_dict(self) -> dict[str, str]:
        return {
            "temperature": self.temperature,
            "wind_speed": self.wind_speed,
            "precipitation": self.precipitation,
            "pressure": self.pressure,
            "elevation": self.elevation,
        }


@dataclass(frozen=True)
class Location:
    """Geographic location resolved via Open-Meteo geocoding or direct coordinates."""

    name: str
    latitude: float
    longitude: float
    country: str | None = None
    country_code: str | None = None
    admin1: str | None = None
    timezone: str | None = None
    elevation: float | None = None
    population: int | None = None

    @property
    def display_name(self) -> str:
        """Return a clean human-readable location string."""
        parts: list[str] = [self.name]
        if self.admin1 and self.admin1.lower() != self.name.lower():
            parts.append(self.admin1)
        if self.country and self.country.lower() not in {p.lower() for p in parts}:
            parts.append(self.country)
        return ", ".join(parts)

    def to_dict(self) -> dict[str, Any]:
        return {
            "name": self.name,
            "display_name": self.display_name,
            "latitude": self.latitude,
            "longitude": self.longitude,
            "country": self.country,
            "country_code": self.country_code,
            "admin1": self.admin1,
            "timezone": self.timezone,
            "elevation": self.elevation,
            "population": self.population,
        }


@dataclass(frozen=True)
class CurrentWeather:
    """Current weather conditions snapshot."""

    time: str
    temperature: float
    apparent_temperature: float
    relative_humidity: float | int
    is_day: bool
    precipitation: float
    weather_code: int
    cloud_cover: float | int
    pressure_msl: float | None
    wind_speed: float
    wind_direction: float | int
    wind_gusts: float | None

    def to_dict(self) -> dict[str, Any]:
        condition = describe_weather_code(self.weather_code)
        return {
            "time": self.time,
            "temperature": self.temperature,
            "apparent_temperature": self.apparent_temperature,
            "relative_humidity": self.relative_humidity,
            "is_day": self.is_day,
            "precipitation": self.precipitation,
            "weather_code": self.weather_code,
            "condition": condition.description,
            "cloud_cover": self.cloud_cover,
            "pressure_msl": self.pressure_msl,
            "wind_speed": self.wind_speed,
            "wind_direction": self.wind_direction,
            "wind_compass": wind_direction_to_compass(self.wind_direction),
            "wind_gusts": self.wind_gusts,
        }


@dataclass(frozen=True)
class HourlyForecast:
    """Single hourly forecast entry."""

    time: str
    temperature: float
    apparent_temperature: float | None
    relative_humidity: float | int | None
    precipitation_probability: float | int | None
    precipitation: float | None
    weather_code: int
    wind_speed: float | None
    wind_direction: float | int | None
    uv_index: float | None

    def to_dict(self) -> dict[str, Any]:
        condition = describe_weather_code(self.weather_code)
        uv_label, _ = uv_index_category(self.uv_index)
        return {
            "time": self.time,
            "temperature": self.temperature,
            "apparent_temperature": self.apparent_temperature,
            "relative_humidity": self.relative_humidity,
            "precipitation_probability": self.precipitation_probability,
            "precipitation": self.precipitation,
            "weather_code": self.weather_code,
            "condition": condition.description,
            "wind_speed": self.wind_speed,
            "wind_direction": self.wind_direction,
            "wind_compass": wind_direction_to_compass(self.wind_direction),
            "uv_index": self.uv_index,
            "uv_category": uv_label if self.uv_index is not None else None,
        }


@dataclass(frozen=True)
class DailyForecast:
    """Single daily forecast summary."""

    date: str
    weather_code: int
    temperature_max: float
    temperature_min: float
    apparent_temperature_max: float | None
    apparent_temperature_min: float | None
    sunrise: str | None
    sunset: str | None
    uv_index_max: float | None
    precipitation_sum: float | None
    precipitation_probability_max: float | int | None
    wind_speed_max: float | None
    wind_direction_dominant: float | int | None

    def to_dict(self) -> dict[str, Any]:
        condition = describe_weather_code(self.weather_code)
        uv_label, _ = uv_index_category(self.uv_index_max)
        return {
            "date": self.date,
            "weather_code": self.weather_code,
            "condition": condition.description,
            "temperature_max": self.temperature_max,
            "temperature_min": self.temperature_min,
            "apparent_temperature_max": self.apparent_temperature_max,
            "apparent_temperature_min": self.apparent_temperature_min,
            "sunrise": self.sunrise,
            "sunset": self.sunset,
            "uv_index_max": self.uv_index_max,
            "uv_category": uv_label if self.uv_index_max is not None else None,
            "precipitation_sum": self.precipitation_sum,
            "precipitation_probability_max": self.precipitation_probability_max,
            "wind_speed_max": self.wind_speed_max,
            "wind_direction_dominant": self.wind_direction_dominant,
            "wind_compass": wind_direction_to_compass(self.wind_direction_dominant),
        }


@dataclass(frozen=True)
class WeatherReport:
    """Complete weather report returned by OpenMeteoClient."""

    location: Location
    units: UnitSystem
    unit_labels: UnitLabels
    timezone: str
    timezone_abbreviation: str
    utc_offset_seconds: int
    generated_at: str
    current: CurrentWeather | None = None
    daily: list[DailyForecast] = field(default_factory=list)
    hourly: list[HourlyForecast] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return {
            "source": "Open-Meteo (https://open-meteo.com/)",
            "generated_at": self.generated_at,
            "units": self.units.value,
            "unit_labels": self.unit_labels.to_dict(),
            "timezone": self.timezone,
            "timezone_abbreviation": self.timezone_abbreviation,
            "utc_offset_seconds": self.utc_offset_seconds,
            "location": self.location.to_dict(),
            "current": self.current.to_dict() if self.current is not None else None,
            "daily": [day.to_dict() for day in self.daily],
            "hourly": [hour.to_dict() for hour in self.hourly],
        }
