"""Command-line interface for weather-reporter."""

from __future__ import annotations

import sys
from pathlib import Path

import click
from rich.console import Console

from weather_reporter import __version__
from weather_reporter.client import (
    LocationNotFoundError,
    OpenMeteoClient,
    WeatherClientError,
)
from weather_reporter.export import (
    ExportFormat,
    export_report,
    serialize_locations,
    serialize_report,
)
from weather_reporter.formatter import render_location_search, render_weather_report
from weather_reporter.models import Location, UnitSystem


def _create_client(timeout: float) -> OpenMeteoClient:
    """Factory hook to make client construction easy to override in tests."""
    return OpenMeteoClient(timeout=timeout)


@click.command(
    name="weather-reporter",
    context_settings={"help_option_names": ["-h", "--help"]},
)
@click.argument("location", required=False)
@click.option(
    "--lat",
    type=float,
    default=None,
    help="Latitude in decimal degrees (-90 to 90). Requires --lon.",
)
@click.option(
    "--lon",
    type=float,
    default=None,
    help="Longitude in decimal degrees (-180 to 180). Requires --lat.",
)
@click.option(
    "--name",
    "custom_name",
    type=str,
    default=None,
    help="Optional display name when querying by --lat and --lon.",
)
@click.option(
    "-c",
    "--country",
    type=str,
    default=None,
    help="Filter city search by country name or ISO-2 code (e.g., US, GB, Japan).",
)
@click.option(
    "-d",
    "--days",
    type=click.IntRange(1, 16),
    default=5,
    show_default=True,
    help="Number of daily forecast days (1-16).",
)
@click.option(
    "-H",
    "--hourly",
    is_flag=True,
    default=False,
    help="Include hourly forecast table.",
)
@click.option(
    "--hours",
    type=click.IntRange(1, 168),
    default=None,
    help="Number of upcoming hourly entries to include (1-168; implies --hourly).",
)
@click.option(
    "-u",
    "--units",
    type=click.Choice(["metric", "imperial"], case_sensitive=False),
    default="metric",
    show_default=True,
    help="Measurement unit system.",
)
@click.option(
    "-j",
    "--json",
    "as_json",
    is_flag=True,
    default=False,
    help="Output weather report as formatted JSON.",
)
@click.option(
    "-f",
    "--format",
    "output_format",
    type=click.Choice(["rich", "json", "markdown", "text"], case_sensitive=False),
    default=None,
    help="Output format (defaults to rich on terminal, or inferred from --output extension).",
)
@click.option(
    "-o",
    "--output",
    "output_path",
    type=click.Path(dir_okay=False, path_type=Path),
    default=None,
    help="Export report to a file (.json, .md, .txt).",
)
@click.option(
    "--search",
    is_flag=True,
    default=False,
    help="Search and list matching locations without fetching weather data.",
)
@click.option(
    "--limit",
    type=click.IntRange(1, 20),
    default=5,
    show_default=True,
    help="Maximum matching locations to show with --search.",
)
@click.option(
    "--no-current",
    is_flag=True,
    default=False,
    help="Omit current weather conditions section.",
)
@click.option(
    "--no-daily",
    is_flag=True,
    default=False,
    help="Omit multi-day forecast section.",
)
@click.option(
    "--no-color",
    is_flag=True,
    default=False,
    help="Disable ANSI colors in terminal output.",
)
@click.option(
    "--timeout",
    type=click.FloatRange(min=1.0, max=120.0),
    default=15.0,
    show_default=True,
    help="HTTP request timeout in seconds.",
)
@click.version_option(version=__version__, prog_name="weather-reporter")
def main(
    location: str | None,
    lat: float | None,
    lon: float | None,
    custom_name: str | None,
    country: str | None,
    days: int,
    hourly: bool,
    hours: int | None,
    units: str,
    as_json: bool,
    output_format: str | None,
    output_path: Path | None,
    search: bool,
    limit: int,
    no_current: bool,
    no_daily: bool,
    no_color: bool,
    timeout: float,
) -> None:
    """Fetch rich formatted weather reports powered by Open-Meteo.

    \b
    Examples:
      weather-reporter "San Francisco"
      weather-reporter "Tokyo" --days 7 --hourly --hours 12
      weather-reporter "New York" --units imperial --json
      weather-reporter "London" --output forecast.md
      weather-reporter --lat 48.8566 --lon 2.3522 --name "Paris"
      weather-reporter "Springfield" --search --country US
    """
    console = Console(no_color=no_color)
    err_console = Console(stderr=True, no_color=no_color)

    # Validate mutually dependent arguments.
    has_lat = lat is not None
    has_lon = lon is not None
    if has_lat != has_lon:
        raise click.UsageError("Both --lat and --lon must be provided together.")

    if has_lat and has_lon:
        assert lat is not None and lon is not None
        if not (-90.0 <= lat <= 90.0):
            raise click.BadParameter("Latitude must be between -90 and 90.", param_hint="--lat")
        if not (-180.0 <= lon <= 180.0):
            raise click.BadParameter("Longitude must be between -180 and 180.", param_hint="--lon")

    if search:
        if not location:
            raise click.UsageError("--search requires a LOCATION argument.")
    elif not location and not (has_lat and has_lon):
        raise click.UsageError("Provide a LOCATION argument or both --lat and --lon.")

    if as_json and output_format and output_format.lower() != "json":
        raise click.UsageError("--json cannot be combined with a non-json --format.")

    include_hourly = hourly or (hours is not None)
    hourly_count = hours if hours is not None else 24
    unit_system = UnitSystem(units.lower())

    try:
        with _create_client(timeout) as client:
            if search:
                assert location is not None
                matches = client.search_locations(location, count=limit, country=country)
                if not matches:
                    raise LocationNotFoundError(f"No locations found matching '{location}'.")
                if as_json or (output_format and output_format.lower() == "json"):
                    payload = serialize_locations(matches)
                    if output_path:
                        output_path.parent.mkdir(parents=True, exist_ok=True)
                        output_path.write_text(payload, encoding="utf-8")
                        console.print(f"[green]Exported search results to {output_path}[/green]")
                    else:
                        click.echo(payload, nl=False)
                else:
                    render_location_search(location, matches, console)
                return

            if has_lat and has_lon:
                assert lat is not None and lon is not None
                resolved_location = Location(
                    name=custom_name or f"{lat:.4f}, {lon:.4f}",
                    latitude=lat,
                    longitude=lon,
                )
            else:
                assert location is not None
                resolved_location = client.resolve_location(location, country=country)

            report = client.get_weather(
                resolved_location,
                units=unit_system,
                days=days,
                include_hourly=include_hourly,
                hours=hourly_count,
            )
    except WeatherClientError as exc:
        err_console.print(f"[bold red]Error:[/bold red] {exc}")
        sys.exit(1)

    show_current = not no_current
    show_daily = not no_daily

    # File export mode.
    if output_path is not None:
        explicit_export: ExportFormat | None = None
        if as_json:
            explicit_export = ExportFormat.JSON
        elif output_format and output_format.lower() != "rich":
            explicit_export = ExportFormat(output_format.lower())

        try:
            saved_path, used_fmt = export_report(
                report,
                output_path,
                fmt=explicit_export,
                show_current=show_current,
                show_daily=show_daily,
                show_hourly=include_hourly,
            )
        except OSError as exc:
            err_console.print(f"[bold red]Export failed:[/bold red] {exc}")
            sys.exit(1)

        console.print(
            f"[green]✓ Exported {used_fmt.value.upper()} weather report for "
            f"{report.location.display_name} to {saved_path}[/green]"
        )
        return

    # Stdout format selection.
    effective_format = "json" if as_json else (output_format.lower() if output_format else "rich")

    if effective_format == "json":
        click.echo(
            serialize_report(
                report,
                ExportFormat.JSON,
                show_current=show_current,
                show_daily=show_daily,
                show_hourly=include_hourly,
            ),
            nl=False,
        )
    elif effective_format == "markdown":
        click.echo(
            serialize_report(
                report,
                ExportFormat.MARKDOWN,
                show_current=show_current,
                show_daily=show_daily,
                show_hourly=include_hourly,
            ),
            nl=False,
        )
    elif effective_format == "text":
        click.echo(
            serialize_report(
                report,
                ExportFormat.TEXT,
                show_current=show_current,
                show_daily=show_daily,
                show_hourly=include_hourly,
            ),
            nl=False,
        )
    else:
        render_weather_report(
            report,
            console,
            show_current=show_current,
            show_daily=show_daily,
            show_hourly=include_hourly,
        )
