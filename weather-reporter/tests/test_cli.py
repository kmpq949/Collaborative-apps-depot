"""End-to-end CLI tests using click.testing.CliRunner and mocked Open-Meteo responses."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import httpx
import pytest
from click.testing import CliRunner

from tests.conftest import make_mock_client
from weather_reporter import __version__
from weather_reporter import cli as cli_module


def _patch_client(
    monkeypatch: pytest.MonkeyPatch,
    geocoding_payload: dict[str, Any],
    forecast_payload: dict[str, Any],
    *,
    forecast_status: int = 200,
) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if "geocoding-api" in str(request.url):
            return httpx.Response(200, json=geocoding_payload)
        return httpx.Response(forecast_status, json=forecast_payload)

    monkeypatch.setattr(cli_module, "_create_client", lambda _timeout: make_mock_client(handler))


def test_cli_version() -> None:
    runner = CliRunner()
    result = runner.invoke(cli_module.main, ["--version"])
    assert result.exit_code == 0
    assert __version__ in result.output


def test_cli_default_rich_report(
    monkeypatch: pytest.MonkeyPatch,
    sample_geocoding_payload: dict[str, Any],
    sample_forecast_payload: dict[str, Any],
) -> None:
    _patch_client(monkeypatch, sample_geocoding_payload, sample_forecast_payload)
    runner = CliRunner()
    result = runner.invoke(cli_module.main, ["San Francisco", "--no-color"])
    assert result.exit_code == 0
    assert "San Francisco, California, United States" in result.output
    assert "Current Conditions" in result.output
    assert "3-Day Forecast" in result.output


def test_cli_json_stdout_imperial_hourly(
    monkeypatch: pytest.MonkeyPatch,
    sample_geocoding_payload: dict[str, Any],
    sample_forecast_payload: dict[str, Any],
) -> None:
    _patch_client(monkeypatch, sample_geocoding_payload, sample_forecast_payload)
    runner = CliRunner()
    result = runner.invoke(
        cli_module.main,
        ["San Francisco", "--units", "imperial", "--hours", "3", "--days", "2", "--json"],
    )
    assert result.exit_code == 0
    data = json.loads(result.output)
    assert data["units"] == "imperial"
    assert data["unit_labels"]["temperature"] == "°F"
    assert len(data["daily"]) == 2
    assert len(data["hourly"]) == 3


def test_cli_format_markdown_and_text(
    monkeypatch: pytest.MonkeyPatch,
    sample_geocoding_payload: dict[str, Any],
    sample_forecast_payload: dict[str, Any],
) -> None:
    _patch_client(monkeypatch, sample_geocoding_payload, sample_forecast_payload)
    runner = CliRunner()

    md_res = runner.invoke(
        cli_module.main, ["San Francisco", "--format", "markdown", "--hourly", "--hours", "2"]
    )
    assert md_res.exit_code == 0
    assert "# Weather Report: San Francisco" in md_res.output
    assert "## Hourly Forecast" in md_res.output

    txt_res = runner.invoke(cli_module.main, ["San Francisco", "--format", "text", "--no-daily"])
    assert txt_res.exit_code == 0
    assert "Current Conditions" in txt_res.output
    assert "Day Forecast" not in txt_res.output


def test_cli_coordinates_query(
    monkeypatch: pytest.MonkeyPatch,
    sample_geocoding_payload: dict[str, Any],
    sample_forecast_payload: dict[str, Any],
) -> None:
    _patch_client(monkeypatch, sample_geocoding_payload, sample_forecast_payload)
    runner = CliRunner()
    result = runner.invoke(
        cli_module.main,
        ["--lat", "37.7749", "--lon", "-122.4194", "--name", "Bay Area", "--json"],
    )
    assert result.exit_code == 0
    data = json.loads(result.output)
    assert data["location"]["name"] == "Bay Area"
    assert data["location"]["latitude"] == pytest.approx(37.7749)


def test_cli_output_file_exports(
    monkeypatch: pytest.MonkeyPatch,
    sample_geocoding_payload: dict[str, Any],
    sample_forecast_payload: dict[str, Any],
    tmp_path: Path,
) -> None:
    _patch_client(monkeypatch, sample_geocoding_payload, sample_forecast_payload)
    runner = CliRunner()

    json_file = tmp_path / "sf.json"
    res_json = runner.invoke(
        cli_module.main, ["San Francisco", "--output", str(json_file), "--no-color"]
    )
    assert res_json.exit_code == 0
    assert "Exported JSON" in res_json.output
    assert json.loads(json_file.read_text(encoding="utf-8"))["location"]["name"] == "San Francisco"

    md_file = tmp_path / "sf.md"
    res_md = runner.invoke(
        cli_module.main, ["San Francisco", "--output", str(md_file), "--no-color"]
    )
    assert res_md.exit_code == 0
    assert "Exported MARKDOWN" in res_md.output
    assert "# Weather Report:" in md_file.read_text(encoding="utf-8")


def test_cli_search_mode(
    monkeypatch: pytest.MonkeyPatch,
    sample_geocoding_payload: dict[str, Any],
    sample_forecast_payload: dict[str, Any],
    tmp_path: Path,
) -> None:
    _patch_client(monkeypatch, sample_geocoding_payload, sample_forecast_payload)
    runner = CliRunner(env={"COLUMNS": "120"})

    table_res = runner.invoke(cli_module.main, ["San Francisco", "--search", "--no-color"])
    assert table_res.exit_code == 0
    assert "Argentina" in table_res.output
    assert "United States" in table_res.output

    json_res = runner.invoke(cli_module.main, ["San Francisco", "--search", "--json"])
    assert json_res.exit_code == 0
    payload = json.loads(json_res.output)
    assert payload["count"] == 2

    search_file = tmp_path / "search.json"
    file_res = runner.invoke(
        cli_module.main,
        ["San Francisco", "--search", "--json", "--output", str(search_file), "--no-color"],
    )
    assert file_res.exit_code == 0
    assert json.loads(search_file.read_text(encoding="utf-8"))["count"] == 2


def test_cli_output_format_override_and_os_error(
    monkeypatch: pytest.MonkeyPatch,
    sample_geocoding_payload: dict[str, Any],
    sample_forecast_payload: dict[str, Any],
    tmp_path: Path,
) -> None:
    _patch_client(monkeypatch, sample_geocoding_payload, sample_forecast_payload)
    runner = CliRunner()

    # Override .txt extension with --json
    out_file = tmp_path / "forced.txt"
    res = runner.invoke(
        cli_module.main,
        ["San Francisco", "--json", "--no-current", "--output", str(out_file), "--no-color"],
    )
    assert res.exit_code == 0
    data = json.loads(out_file.read_text(encoding="utf-8"))
    assert data["current"] is None

    # Override .txt extension with --format markdown
    md_override = tmp_path / "forced_md.txt"
    res_md = runner.invoke(
        cli_module.main,
        ["San Francisco", "--format", "markdown", "--output", str(md_override), "--no-color"],
    )
    assert res_md.exit_code == 0
    assert md_override.read_text(encoding="utf-8").startswith("# Weather Report:")

    # Simulate write failure
    def fail_export(*_args: Any, **_kwargs: Any) -> Any:
        raise OSError("disk full")

    monkeypatch.setattr(cli_module, "export_report", fail_export)
    res_err = runner.invoke(
        cli_module.main, ["San Francisco", "--output", str(tmp_path / "fail.json"), "--no-color"]
    )
    assert res_err.exit_code == 1
    assert "Export failed" in res_err.output


def test_cli_location_not_found_and_api_errors(
    monkeypatch: pytest.MonkeyPatch,
    sample_geocoding_payload: dict[str, Any],
    sample_forecast_payload: dict[str, Any],
) -> None:
    runner = CliRunner()

    _patch_client(monkeypatch, {}, sample_forecast_payload)
    res_nf = runner.invoke(cli_module.main, ["NowhereCity", "--no-color"])
    assert res_nf.exit_code == 1
    assert "Error:" in res_nf.output

    res_search_nf = runner.invoke(cli_module.main, ["NowhereCity", "--search", "--no-color"])
    assert res_search_nf.exit_code == 1

    _patch_client(
        monkeypatch,
        sample_geocoding_payload,
        {"error": True, "reason": "Service unavailable"},
        forecast_status=503,
    )
    res_api = runner.invoke(cli_module.main, ["San Francisco", "--no-color"])
    assert res_api.exit_code == 1
    assert "503" in res_api.output


@pytest.mark.parametrize(
    ("args", "expected_msg"),
    [
        ([], "Provide a LOCATION"),
        (["--lat", "37.7"], "Both --lat and --lon"),
        (["--lon", "-122.4"], "Both --lat and --lon"),
        (["--lat", "91", "--lon", "0"], "Latitude must be between -90 and 90"),
        (["--lat", "0", "--lon", "181"], "Longitude must be between -180 and 180"),
        (["--search"], "--search requires a LOCATION"),
        (["Paris", "--json", "--format", "markdown"], "--json cannot be combined"),
    ],
)
def test_cli_usage_validation_errors(args: list[str], expected_msg: str) -> None:
    runner = CliRunner()
    result = runner.invoke(cli_module.main, args)
    assert result.exit_code == 2
    assert expected_msg in result.output
