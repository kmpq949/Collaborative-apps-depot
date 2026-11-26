# weather-reporter

A rich Python CLI **and standalone browser** weather reporting tool powered by the free, no-API-key [Open-Meteo](https://open-meteo.com/) Geocoding and Forecast APIs.

## Browser Version (`web/`)

A zero-build, single-page web app lives in [`web/`](./web):

- Open `weather-reporter/web/index.html` directly in your browser, or serve locally:
  ```bash
  cd weather-reporter/web
  python3 -m http.server 8000
  ```
- Includes live city autocomplete, browser geolocation (`Locate Me`), direct `Lat / Lon` lookup, instant Metric/Imperial switching, interactive SVG hourly temperature & rain chart, multi-day forecast with thermal range bars, light/dark theme toggle, saved cities, and one-click JSON/Markdown/Plain Text download.

## Features

- **Rich Terminal Reports**: Color-coded current conditions panel, multi-day forecast table with visual temperature range bars, UV risk badges, sunrise/sunset times, and hourly forecast breakdown.
- **Multi-Day & Hourly Forecasts**: Up to 16 days of daily forecasts (`--days`) and up to 168 upcoming hours (`--hourly` / `--hours`).
- **Metric & Imperial Units**: Seamless switching between metric (`°C`, `km/h`, `mm`, `hPa`, `m`) and imperial (`°F`, `mph`, `in`, `inHg`, `ft`) via `--units`.
- **Flexible Location Lookup**: Search by city name (`"Tokyo"`), `"City, Region"` (`"Portland, Oregon"`), country filter (`--country US`), direct coordinates (`--lat` / `--lon`), or disambiguate candidates with `--search`.
- **JSON & File Export**: Pipe structured JSON directly to stdout (`--json`) or export to `.json`, `.md`, or `.txt` files (`--output`) with automatic format detection.
- **Zero API Keys Required**: Powered entirely by Open-Meteo's open weather API.

## Installation

```bash
cd weather-reporter
pip install -e ".[dev]"
```

Or install without development dependencies:

```bash
pip install .
```

## Usage

```bash
# Default 5-day metric report
weather-reporter "San Francisco"

# Imperial units with 7-day forecast and next 12 hours
weather-reporter "New York" --units imperial --days 7 --hourly --hours 12

# Disambiguate cities by region or country
weather-reporter "Portland, Oregon"
weather-reporter "Springfield" --search --country US

# Query by exact coordinates
weather-reporter --lat 35.6762 --lon 139.6503 --name "Tokyo"

# Output structured JSON to stdout (great for piping to jq)
weather-reporter "London" --json --hourly --hours 6

# Export reports to JSON, Markdown, or plain text files
weather-reporter "Paris" --output reports/paris.json
weather-reporter "Paris" --days 7 --hourly --output reports/paris.md
weather-reporter "Paris" --output reports/paris.txt

# Run as a Python module
python -m weather_reporter "Berlin" --days 3
```

### CLI Options

| Option | Description | Default |
| --- | --- | --- |
| `LOCATION` | City or `"City, Region"` to look up | — |
| `--lat`, `--lon` | Direct decimal coordinates | — |
| `--name` | Display name for coordinate queries | Coordinates |
| `-c, --country` | Filter geocoding by country name or ISO-2 code | — |
| `-d, --days` | Number of daily forecast days (`1-16`) | `5` |
| `-H, --hourly` | Include hourly forecast table | `False` |
| `--hours` | Number of upcoming hourly entries (`1-168`, implies `--hourly`) | `24` |
| `-u, --units` | Unit system: `metric` or `imperial` | `metric` |
| `-j, --json` | Output structured JSON | `False` |
| `-f, --format` | Output format: `rich`, `json`, `markdown`, `text` | `rich` |
| `-o, --output` | Write report to file (infers format from `.json`, `.md`, `.txt`) | — |
| `--search` | List matching locations without fetching weather | `False` |
| `--limit` | Maximum results for `--search` (`1-20`) | `5` |
| `--no-current` | Omit current conditions section | `False` |
| `--no-daily` | Omit multi-day forecast section | `False` |
| `--no-color` | Disable ANSI colors | `False` |
| `--timeout` | HTTP request timeout in seconds | `15.0` |

## Development & Testing

Run linting and tests from inside `weather-reporter/`:

```bash
ruff check src tests
ruff format --check src tests
pytest --cov=weather_reporter --cov-report=term-missing
```

## License

MIT
