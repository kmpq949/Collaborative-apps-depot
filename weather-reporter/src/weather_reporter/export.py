"""Report serialization and file export helpers (JSON, Markdown, plain text)."""

from __future__ import annotations

import json
from enum import Enum
from pathlib import Path
from typing import Any

from weather_reporter.formatter import render_report_to_markdown, render_report_to_text
from weather_reporter.models import Location, WeatherReport


class ExportFormat(str, Enum):
    """Supported non-interactive export formats."""

    JSON = "json"
    MARKDOWN = "markdown"
    TEXT = "text"


_EXTENSION_MAP: dict[str, ExportFormat] = {
    ".json": ExportFormat.JSON,
    ".md": ExportFormat.MARKDOWN,
    ".markdown": ExportFormat.MARKDOWN,
    ".txt": ExportFormat.TEXT,
}


def infer_export_format(
    path: Path,
    explicit: ExportFormat | None = None,
) -> ExportFormat:
    """Resolve export format from an explicit choice or the target file extension."""
    if explicit is not None:
        return explicit
    return _EXTENSION_MAP.get(path.suffix.lower(), ExportFormat.TEXT)


def serialize_report(
    report: WeatherReport,
    fmt: ExportFormat,
    *,
    show_current: bool = True,
    show_daily: bool = True,
    show_hourly: bool = False,
    indent: int = 2,
) -> str:
    """Serialize a WeatherReport into JSON, Markdown, or plain text."""
    if fmt == ExportFormat.JSON:
        payload: dict[str, Any] = report.to_dict()
        if not show_current:
            payload["current"] = None
        if not show_daily:
            payload["daily"] = []
        if not show_hourly:
            payload["hourly"] = []
        return json.dumps(payload, indent=indent, ensure_ascii=False) + "\n"

    if fmt == ExportFormat.MARKDOWN:
        return render_report_to_markdown(
            report,
            show_current=show_current,
            show_daily=show_daily,
            show_hourly=show_hourly,
        )

    return render_report_to_text(
        report,
        show_current=show_current,
        show_daily=show_daily,
        show_hourly=show_hourly,
    )


def serialize_locations(locations: list[Location], *, indent: int = 2) -> str:
    """Serialize geocoding search results to formatted JSON."""
    payload = {"count": len(locations), "results": [loc.to_dict() for loc in locations]}
    return json.dumps(payload, indent=indent, ensure_ascii=False) + "\n"


def export_report(
    report: WeatherReport,
    output_path: Path,
    fmt: ExportFormat | None = None,
    *,
    show_current: bool = True,
    show_daily: bool = True,
    show_hourly: bool = False,
) -> tuple[Path, ExportFormat]:
    """Write a weather report to disk, creating parent directories as needed."""
    resolved_format = infer_export_format(output_path, explicit=fmt)
    content = serialize_report(
        report,
        resolved_format,
        show_current=show_current,
        show_daily=show_daily,
        show_hourly=show_hourly,
    )
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(content, encoding="utf-8")
    return output_path, resolved_format
