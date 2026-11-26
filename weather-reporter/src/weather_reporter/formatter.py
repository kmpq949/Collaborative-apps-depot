"""Rich terminal, plain-text, and Markdown formatters for weather reports."""

from __future__ import annotations

from datetime import datetime
from io import StringIO

from rich import box
from rich.console import Console
from rich.panel import Panel
from rich.table import Table
from rich.text import Text

from weather_reporter.codes import (
    describe_weather_code,
    temperature_style,
    uv_index_category,
    wind_direction_to_compass,
)
from weather_reporter.models import (
    CurrentWeather,
    DailyForecast,
    HourlyForecast,
    Location,
    UnitLabels,
    UnitSystem,
    WeatherReport,
)


def _format_day_label(date_str: str) -> str:
    try:
        dt = datetime.strptime(date_str, "%Y-%m-%d")
        return dt.strftime("%a, %b %d")
    except ValueError:
        return date_str


def _format_hour_label(time_str: str) -> str:
    try:
        dt = datetime.fromisoformat(time_str)
        return dt.strftime("%b %d %H:%M")
    except ValueError:
        return time_str


def _format_clock_time(iso_str: str | None) -> str:
    if not iso_str:
        return "—"
    try:
        dt = datetime.fromisoformat(iso_str)
        return dt.strftime("%H:%M")
    except ValueError:
        return iso_str


def _format_coords(lat: float, lon: float, precision: int = 4) -> str:
    ns = "N" if lat >= 0 else "S"
    ew = "E" if lon >= 0 else "W"
    return f"{abs(lat):.{precision}f}°{ns}, {abs(lon):.{precision}f}°{ew}"


def _build_temp_bar(
    day_min: float,
    day_max: float,
    overall_min: float,
    overall_max: float,
    width: int = 12,
) -> Text:
    """Create a compact visual temperature range bar scaled to the multi-day span."""
    span = overall_max - overall_min
    if span <= 0.1:
        return Text("━" * width, style="yellow")

    start = int(round(((day_min - overall_min) / span) * (width - 1)))
    end = int(round(((day_max - overall_min) / span) * (width - 1)))
    start = max(0, min(width - 1, start))
    end = max(start, min(width - 1, end))

    bar = Text()
    for i in range(width):
        if start <= i <= end:
            ratio = i / max(1, width - 1)
            if ratio < 0.33:
                style = "cyan"
            elif ratio < 0.66:
                style = "yellow"
            else:
                style = "dark_orange"
            bar.append("━", style=style)
        else:
            bar.append("─", style="bright_black")
    return bar


def _build_header_panel(report: WeatherReport) -> Panel:
    loc = report.location
    labels = report.unit_labels

    title = Text(f"🌍  {loc.display_name}", style="bold cyan")
    meta_parts = [
        f"Coords: {_format_coords(loc.latitude, loc.longitude)}",
        f"TZ: {report.timezone} ({report.timezone_abbreviation})",
        f"Units: {report.units.value.capitalize()}",
    ]
    if loc.elevation is not None:
        meta_parts.insert(1, f"Elev: {loc.elevation:.0f} {labels.elevation}")

    subtitle_text = Text("  •  ".join(meta_parts), style="dim")
    content = Text.assemble(title, "\n", subtitle_text)
    return Panel(content, box=box.ROUNDED, border_style="cyan", padding=(0, 2))


def _build_current_panel(
    current: CurrentWeather,
    units: UnitSystem,
    labels: UnitLabels,
) -> Panel:
    is_imperial = units == UnitSystem.IMPERIAL
    cond = describe_weather_code(current.weather_code)
    temp_style = temperature_style(current.temperature, is_imperial=is_imperial)
    feels_style = temperature_style(current.apparent_temperature, is_imperial=is_imperial)

    grid = Table.grid(expand=True, padding=(0, 2))
    grid.add_column(justify="left", ratio=2)
    grid.add_column(justify="left", ratio=3)
    grid.add_column(justify="left", ratio=2)

    headline = Text.assemble(
        (f"{cond.icon(current.is_day)}  {cond.description}\n", cond.style),
        (f"{current.temperature:.1f}{labels.temperature}", f"bold {temp_style}"),
        ("  (feels like ", "dim"),
        (f"{current.apparent_temperature:.1f}{labels.temperature}", feels_style),
        (")", "dim"),
    )

    compass = wind_direction_to_compass(current.wind_direction)
    wind_val = f"{current.wind_speed:.1f} {labels.wind_speed} {compass}"
    if current.wind_gusts is not None:
        wind_val += f" (gusts {current.wind_gusts:.1f})"

    col2 = Text.assemble(
        ("Humidity:    ", "bold dim"),
        (f"{current.relative_humidity:.0f}%\n", "bright_white"),
        ("Wind:        ", "bold dim"),
        (f"{wind_val}\n", "bright_white"),
        ("Cloud Cover: ", "bold dim"),
        (f"{current.cloud_cover:.0f}%", "bright_white"),
    )

    pressure_str = (
        f"{current.pressure_msl:.2f} {labels.pressure}"
        if (current.pressure_msl is not None and is_imperial)
        else f"{current.pressure_msl:.1f} {labels.pressure}"
        if current.pressure_msl is not None
        else "—"
    )
    day_label = "Daytime" if current.is_day else "Nighttime"
    col3 = Text.assemble(
        ("Pressure:  ", "bold dim"),
        (f"{pressure_str}\n", "bright_white"),
        ("Precip:    ", "bold dim"),
        (f"{current.precipitation:.2f} {labels.precipitation}\n", "bright_white"),
        ("Cycle:     ", "bold dim"),
        (day_label, "yellow" if current.is_day else "blue"),
    )

    grid.add_row(headline, col2, col3)

    obs_time = _format_hour_label(current.time)
    return Panel(
        grid,
        title="[bold]Current Conditions[/bold]",
        subtitle=f"[dim]Observed {obs_time}[/dim]",
        box=box.ROUNDED,
        border_style="bright_blue",
        padding=(1, 2),
    )


def _build_daily_table(
    daily: list[DailyForecast],
    units: UnitSystem,
    labels: UnitLabels,
) -> Table:
    is_imperial = units == UnitSystem.IMPERIAL
    overall_min = min(d.temperature_min for d in daily)
    overall_max = max(d.temperature_max for d in daily)

    table = Table(
        title=f"[bold]{len(daily)}-Day Forecast[/bold]",
        box=box.ROUNDED,
        border_style="blue",
        header_style="bold cyan",
        expand=True,
    )
    table.add_column("Date", style="bold", no_wrap=True)
    table.add_column("Condition", min_width=14)
    table.add_column(f"Low/High ({labels.temperature})", justify="center", no_wrap=True)
    table.add_column("Range", justify="center", no_wrap=True)
    table.add_column("Precip", justify="right", no_wrap=True)
    table.add_column(f"Wind ({labels.wind_speed})", justify="right", no_wrap=True)
    table.add_column("UV Max", justify="center", no_wrap=True)
    table.add_column("Sun", justify="center", no_wrap=True)

    for day in daily:
        cond = describe_weather_code(day.weather_code)
        low_style = temperature_style(day.temperature_min, is_imperial=is_imperial)
        high_style = temperature_style(day.temperature_max, is_imperial=is_imperial)

        temp_cell = Text.assemble(
            (f"{day.temperature_min:>5.1f}°", low_style),
            ("/", "dim"),
            (f"{day.temperature_max:>5.1f}°", high_style),
        )
        range_bar = _build_temp_bar(
            day.temperature_min, day.temperature_max, overall_min, overall_max, width=8
        )

        prob_str = (
            f"{day.precipitation_probability_max:.0f}%"
            if day.precipitation_probability_max is not None
            else "—"
        )
        sum_str = (
            f"{day.precipitation_sum:.1f}{labels.precipitation}"
            if day.precipitation_sum is not None
            else "—"
        )
        precip_cell = f"{prob_str} ({sum_str})"

        if day.wind_speed_max is not None:
            compass = wind_direction_to_compass(day.wind_direction_dominant)
            wind_cell = f"{day.wind_speed_max:.1f} {compass}"
        else:
            wind_cell = "—"

        uv_label, uv_style = uv_index_category(day.uv_index_max)
        if day.uv_index_max is not None:
            uv_cell = Text(f"{day.uv_index_max:.1f} {uv_label}", style=uv_style)
        else:
            uv_cell = Text("—", style="dim")

        sun_cell = f"{_format_clock_time(day.sunrise)}-{_format_clock_time(day.sunset)}"

        table.add_row(
            _format_day_label(day.date),
            Text(f"{cond.icon(True)}  {cond.description}", style=cond.style),
            temp_cell,
            range_bar,
            precip_cell,
            wind_cell,
            uv_cell,
            sun_cell,
        )

    return table


def _build_hourly_table(
    hourly: list[HourlyForecast],
    units: UnitSystem,
    labels: UnitLabels,
) -> Table:
    is_imperial = units == UnitSystem.IMPERIAL
    table = Table(
        title=f"[bold]Hourly Forecast (Next {len(hourly)} Hours)[/bold]",
        box=box.ROUNDED,
        border_style="magenta",
        header_style="bold magenta",
        expand=True,
    )
    table.add_column("Time", style="bold", no_wrap=True)
    table.add_column("Condition", min_width=16)
    table.add_column(f"Temp ({labels.temperature})", justify="right", no_wrap=True)
    table.add_column("Feels", justify="right", no_wrap=True)
    table.add_column("Humid", justify="right", no_wrap=True)
    table.add_column("Precip", justify="right", no_wrap=True)
    table.add_column(f"Wind ({labels.wind_speed})", justify="right", no_wrap=True)
    table.add_column("UV", justify="right", no_wrap=True)

    for entry in hourly:
        cond = describe_weather_code(entry.weather_code)
        t_style = temperature_style(entry.temperature, is_imperial=is_imperial)

        feels_str = (
            f"{entry.apparent_temperature:.1f}°" if entry.apparent_temperature is not None else "—"
        )
        humid_str = (
            f"{entry.relative_humidity:.0f}%" if entry.relative_humidity is not None else "—"
        )
        prob_str = (
            f"{entry.precipitation_probability:.0f}%"
            if entry.precipitation_probability is not None
            else "—"
        )
        amount_str = (
            f"{entry.precipitation:.1f}{labels.precipitation}"
            if entry.precipitation is not None
            else "—"
        )
        precip_cell = f"{prob_str} ({amount_str})"

        if entry.wind_speed is not None:
            compass = wind_direction_to_compass(entry.wind_direction)
            wind_cell = f"{entry.wind_speed:.1f} {compass}"
        else:
            wind_cell = "—"

        _, uv_style = uv_index_category(entry.uv_index)
        uv_cell = (
            Text(f"{entry.uv_index:.1f}", style=uv_style)
            if entry.uv_index is not None
            else Text("—", style="dim")
        )

        # Estimate daytime heuristically for hourly icon (06:00 - 19:59).
        is_day_hour = True
        try:
            hour_num = datetime.fromisoformat(entry.time).hour
            is_day_hour = 6 <= hour_num < 20
        except ValueError:
            pass

        table.add_row(
            _format_hour_label(entry.time),
            Text(f"{cond.icon(is_day_hour)}  {cond.description}", style=cond.style),
            Text(f"{entry.temperature:.1f}°", style=t_style),
            feels_str,
            humid_str,
            precip_cell,
            wind_cell,
            uv_cell,
        )

    return table


def render_weather_report(
    report: WeatherReport,
    console: Console,
    *,
    show_current: bool = True,
    show_daily: bool = True,
    show_hourly: bool = False,
) -> None:
    """Render a full formatted weather report to a Rich Console."""
    console.print(_build_header_panel(report))

    if show_current and report.current is not None:
        console.print(_build_current_panel(report.current, report.units, report.unit_labels))

    if show_daily and report.daily:
        console.print(_build_daily_table(report.daily, report.units, report.unit_labels))

    if show_hourly and report.hourly:
        console.print(_build_hourly_table(report.hourly, report.units, report.unit_labels))

    console.print(
        Text(
            f"Data provided by Open-Meteo.com  •  Generated {report.generated_at}",
            style="dim italic",
        )
    )


def render_location_search(query: str, locations: list[Location], console: Console) -> None:
    """Render geocoding search results as a Rich table."""
    table = Table(
        title=f'[bold]Matching Locations for "{query}"[/bold]',
        box=box.ROUNDED,
        border_style="cyan",
        header_style="bold cyan",
        expand=True,
    )
    table.add_column("#", justify="right", style="dim", no_wrap=True)
    table.add_column("Name", style="bold")
    table.add_column("Region")
    table.add_column("Country")
    table.add_column("Coords", no_wrap=True)
    table.add_column("Pop.", justify="right", no_wrap=True)
    table.add_column("Timezone", style="dim")

    for idx, loc in enumerate(locations, start=1):
        country_str = loc.country or "—"
        if loc.country_code:
            country_str = f"{country_str} ({loc.country_code})"
        pop_str = f"{loc.population:,}" if loc.population is not None else "—"
        table.add_row(
            str(idx),
            loc.name,
            loc.admin1 or "—",
            country_str,
            _format_coords(loc.latitude, loc.longitude, precision=2),
            pop_str,
            loc.timezone or "—",
        )

    console.print(table)


def render_report_to_text(
    report: WeatherReport,
    *,
    show_current: bool = True,
    show_daily: bool = True,
    show_hourly: bool = False,
    width: int = 110,
) -> str:
    """Render the weather report to plain text without ANSI escape sequences."""
    buffer = StringIO()
    console = Console(file=buffer, no_color=True, width=width, force_terminal=False)
    render_weather_report(
        report,
        console,
        show_current=show_current,
        show_daily=show_daily,
        show_hourly=show_hourly,
    )
    return buffer.getvalue()


def render_report_to_markdown(
    report: WeatherReport,
    *,
    show_current: bool = True,
    show_daily: bool = True,
    show_hourly: bool = False,
) -> str:
    """Render the weather report as clean GitHub-Flavored Markdown."""
    loc = report.location
    labels = report.unit_labels
    lines: list[str] = [
        f"# Weather Report: {loc.display_name}",
        "",
        f"- **Coordinates:** {_format_coords(loc.latitude, loc.longitude)}",
        f"- **Timezone:** {report.timezone} ({report.timezone_abbreviation})",
        f"- **Units:** {report.units.value.capitalize()}",
    ]
    if loc.elevation is not None:
        lines.append(f"- **Elevation:** {loc.elevation:.0f} {labels.elevation}")
    lines.append(f"- **Generated:** {report.generated_at}")
    lines.append("")

    if show_current and report.current is not None:
        cur = report.current
        cond = describe_weather_code(cur.weather_code)
        compass = wind_direction_to_compass(cur.wind_direction)
        pressure_str = (
            f"{cur.pressure_msl} {labels.pressure}" if cur.pressure_msl is not None else "—"
        )
        gust_str = (
            f" (gusts {cur.wind_gusts:.1f} {labels.wind_speed})"
            if cur.wind_gusts is not None
            else ""
        )
        lines.extend(
            [
                "## Current Conditions",
                "",
                "| Metric | Value |",
                "| --- | --- |",
                f"| Observed | {_format_hour_label(cur.time)} |",
                f"| Condition | {cond.icon(cur.is_day)} {cond.description} |",
                f"| Temperature | {cur.temperature:.1f}{labels.temperature} |",
                f"| Feels Like | {cur.apparent_temperature:.1f}{labels.temperature} |",
                f"| Humidity | {cur.relative_humidity:.0f}% |",
                f"| Wind | {cur.wind_speed:.1f} {labels.wind_speed} {compass}{gust_str} |",
                f"| Pressure | {pressure_str} |",
                f"| Cloud Cover | {cur.cloud_cover:.0f}% |",
                f"| Precipitation | {cur.precipitation:.2f} {labels.precipitation} |",
                "",
            ]
        )

    if show_daily and report.daily:
        lines.extend(
            [
                f"## {len(report.daily)}-Day Forecast",
                "",
                (
                    f"| Date | Condition | Low ({labels.temperature}) | "
                    f"High ({labels.temperature}) | Precip | Wind ({labels.wind_speed}) | "
                    "UV Max | Sunrise / Sunset |"
                ),
                "| --- | --- | ---: | ---: | ---: | ---: | ---: | --- |",
            ]
        )
        for day in report.daily:
            cond = describe_weather_code(day.weather_code)
            prob = (
                f"{day.precipitation_probability_max:.0f}%"
                if day.precipitation_probability_max is not None
                else "—"
            )
            psum = (
                f"{day.precipitation_sum:.1f} {labels.precipitation}"
                if day.precipitation_sum is not None
                else "—"
            )
            wind = (
                f"{day.wind_speed_max:.1f} {wind_direction_to_compass(day.wind_direction_dominant)}"
                if day.wind_speed_max is not None
                else "—"
            )
            uv = f"{day.uv_index_max:.1f}" if day.uv_index_max is not None else "—"
            sun = f"{_format_clock_time(day.sunrise)} / {_format_clock_time(day.sunset)}"
            lines.append(
                f"| {_format_day_label(day.date)} | {cond.icon(True)} {cond.description} | "
                f"{day.temperature_min:.1f} | {day.temperature_max:.1f} | "
                f"{prob} ({psum}) | {wind} | {uv} | {sun} |"
            )
        lines.append("")

    if show_hourly and report.hourly:
        lines.extend(
            [
                f"## Hourly Forecast (Next {len(report.hourly)} Hours)",
                "",
                (
                    f"| Time | Condition | Temp ({labels.temperature}) | Feels | "
                    f"Humidity | Precip | Wind ({labels.wind_speed}) | UV |"
                ),
                "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |",
            ]
        )
        for entry in report.hourly:
            cond = describe_weather_code(entry.weather_code)
            feels = (
                f"{entry.apparent_temperature:.1f}"
                if entry.apparent_temperature is not None
                else "—"
            )
            humid = (
                f"{entry.relative_humidity:.0f}%" if entry.relative_humidity is not None else "—"
            )
            prob = (
                f"{entry.precipitation_probability:.0f}%"
                if entry.precipitation_probability is not None
                else "—"
            )
            pamt = (
                f"{entry.precipitation:.1f} {labels.precipitation}"
                if entry.precipitation is not None
                else "—"
            )
            wind = (
                f"{entry.wind_speed:.1f} {wind_direction_to_compass(entry.wind_direction)}"
                if entry.wind_speed is not None
                else "—"
            )
            uv = f"{entry.uv_index:.1f}" if entry.uv_index is not None else "—"
            lines.append(
                f"| {_format_hour_label(entry.time)} | {cond.description} | "
                f"{entry.temperature:.1f} | {feels} | {humid} | {prob} ({pamt}) | {wind} | {uv} |"
            )
        lines.append("")

    lines.append("*Data provided by [Open-Meteo](https://open-meteo.com/).*")
    return "\n".join(lines) + "\n"
