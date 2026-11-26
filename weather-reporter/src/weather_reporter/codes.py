"""WMO weather interpretation codes, compass bearings, and styling helpers."""

from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class WeatherCondition:
    """Human-readable representation and styling for a WMO weather code."""

    code: int
    description: str
    icon_day: str
    icon_night: str
    style: str

    def icon(self, is_day: bool = True) -> str:
        """Return day or night icon for this condition."""
        return self.icon_day if is_day else self.icon_night


# Standard WMO Weather interpretation codes (WW) used by Open-Meteo.
WMO_WEATHER_CODES: dict[int, WeatherCondition] = {
    0: WeatherCondition(0, "Clear sky", "☀️", "🌙", "bold yellow"),
    1: WeatherCondition(1, "Mainly clear", "🌤️", "🌙", "yellow"),
    2: WeatherCondition(2, "Partly cloudy", "⛅", "☁️", "bright_white"),
    3: WeatherCondition(3, "Overcast", "☁️", "☁️", "dim white"),
    45: WeatherCondition(45, "Fog", "🌫️", "🌫️", "bright_black"),
    48: WeatherCondition(48, "Depositing rime fog", "🌫️", "🌫️", "bright_black"),
    51: WeatherCondition(51, "Light drizzle", "🌦️", "🌧️", "cyan"),
    53: WeatherCondition(53, "Moderate drizzle", "🌦️", "🌧️", "cyan"),
    55: WeatherCondition(55, "Dense drizzle", "🌧️", "🌧️", "bright_cyan"),
    56: WeatherCondition(56, "Light freezing drizzle", "🌨️", "🌨️", "bright_cyan"),
    57: WeatherCondition(57, "Dense freezing drizzle", "🌨️", "🌨️", "bold cyan"),
    61: WeatherCondition(61, "Slight rain", "🌦️", "🌧️", "blue"),
    63: WeatherCondition(63, "Moderate rain", "🌧️", "🌧️", "bright_blue"),
    65: WeatherCondition(65, "Heavy rain", "🌧️", "🌧️", "bold blue"),
    66: WeatherCondition(66, "Light freezing rain", "🌨️", "🌨️", "bright_cyan"),
    67: WeatherCondition(67, "Heavy freezing rain", "🌨️", "🌨️", "bold cyan"),
    71: WeatherCondition(71, "Slight snow fall", "🌨️", "🌨️", "white"),
    73: WeatherCondition(73, "Moderate snow fall", "❄️", "❄️", "bright_white"),
    75: WeatherCondition(75, "Heavy snow fall", "❄️", "❄️", "bold white"),
    77: WeatherCondition(77, "Snow grains", "❄️", "❄️", "white"),
    80: WeatherCondition(80, "Slight rain showers", "🌦️", "🌧️", "bright_blue"),
    81: WeatherCondition(81, "Moderate rain showers", "🌧️", "🌧️", "bright_blue"),
    82: WeatherCondition(82, "Violent rain showers", "⛈️", "⛈️", "bold blue"),
    85: WeatherCondition(85, "Slight snow showers", "🌨️", "🌨️", "bright_white"),
    86: WeatherCondition(86, "Heavy snow showers", "❄️", "❄️", "bold white"),
    95: WeatherCondition(95, "Thunderstorm", "⛈️", "⛈️", "bold magenta"),
    96: WeatherCondition(96, "Thunderstorm with slight hail", "⛈️", "⛈️", "bold red"),
    99: WeatherCondition(99, "Thunderstorm with heavy hail", "⛈️", "⛈️", "bold red"),
}

_COMPASS_DIRECTIONS: tuple[str, ...] = (
    "N",
    "NNE",
    "NE",
    "ENE",
    "E",
    "ESE",
    "SE",
    "SSE",
    "S",
    "SSW",
    "SW",
    "WSW",
    "W",
    "WNW",
    "NW",
    "NNW",
)


def describe_weather_code(code: int) -> WeatherCondition:
    """Look up a WMO weather code, falling back gracefully if unknown."""
    if code in WMO_WEATHER_CODES:
        return WMO_WEATHER_CODES[code]
    return WeatherCondition(
        code=code,
        description=f"Unknown (WMO {code})",
        icon_day="🌡️",
        icon_night="🌡️",
        style="white",
    )


def wind_direction_to_compass(degrees: float | int | None) -> str:
    """Convert meteorological wind direction in degrees (0-360) to 16-point compass."""
    if degrees is None:
        return "—"
    normalized = float(degrees) % 360.0
    index = int((normalized + 11.25) // 22.5) % 16
    return _COMPASS_DIRECTIONS[index]


def uv_index_category(uv: float | None) -> tuple[str, str]:
    """Return (risk_label, rich_style) for a UV index value."""
    if uv is None:
        return ("—", "dim")
    if uv < 3.0:
        return ("Low", "green")
    if uv < 6.0:
        return ("Moderate", "yellow")
    if uv < 8.0:
        return ("High", "dark_orange")
    if uv < 11.0:
        return ("Very High", "red")
    return ("Extreme", "bold magenta")


def temperature_style(temp: float, is_imperial: bool = False) -> str:
    """Return a Rich style representing the thermal band of a temperature."""
    temp_c = (temp - 32.0) * (5.0 / 9.0) if is_imperial else temp
    if temp_c <= 0.0:
        return "bold bright_cyan"
    if temp_c <= 10.0:
        return "cyan"
    if temp_c <= 18.0:
        return "green"
    if temp_c <= 26.0:
        return "yellow"
    if temp_c <= 33.0:
        return "dark_orange"
    return "bold red"
