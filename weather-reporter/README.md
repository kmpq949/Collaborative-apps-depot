# weather-reporter

A zero-install **browser weather app** and **Python CLI** powered by the free, no-API-key [Open-Meteo](https://open-meteo.com/) Geocoding and Forecast APIs.

- **Live Shareable Browser App:** https://kmpq949.github.io/Collaborative-apps-depot/weather-reporter/
- **Shared Lab Apps Hub:** https://kmpq949.github.io/Collaborative-apps-depot/

## Browser Version (Zero-Install & Offline Compatible)

The browser version lives directly at `weather-reporter/index.html` using 100% client-side HTML, CSS, and vanilla JavaScript with zero external CDN dependencies and relative asset paths:

- **Shareable Online (GitHub Pages):** Open https://kmpq949.github.io/Collaborative-apps-depot/weather-reporter/ in any modern browser.
- **Offline Lab Workstation (`file://`):** Clone or download this repository and double-click `weather-reporter/index.html` directly—no server, Python, or Node.js required. Click **Load Demo** when offline to explore synthetic forecasts or **Restore Session** to load a colleague's `.json` snapshot.
- **Domino Data Lab:**
  - Shared Hub: Sync/Restart the root `app.sh` App to access Weather Reporter from the Lab Apps Hub.
  - Standalone App: Set `APP_SUBDIR=weather-reporter` with root `app.sh`, or launch `weather-reporter/app.sh` directly (serves on `0.0.0.0:8888`).

### Browser Features

- Live city autocomplete (including `"City, Region"` disambiguation), browser geolocation (`Locate Me`), and direct `Lat / Lon` lookup.
- Instant `°C Metric` ↔ `°F Imperial` switching (`°C/°F`, `km/h`/`mph`, `mm`/`in`, `hPa`/`inHg`, `m`/`ft`).
- Current conditions panel, interactive SVG hourly temperature & precipitation chart (12–72h), and multi-day forecast (3–16 days) with proportional thermal range bars and UV badges.
- **Exports & Sharing:** Download JSON report, Daily/Hourly CSV, Markdown (`.md`), Plain Text (`.txt`), **Print / PDF** report, and **Save / Restore Session (`.json`)**.
- Light/dark theme toggle and saved quick-switch cities (`localStorage`).

---

## Python CLI Version

### Installation

```bash
cd weather-reporter
pip install -e ".[dev]"
```

### Usage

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

# Output structured JSON to stdout or export to .json / .md / .txt
weather-reporter "London" --json --hourly --hours 6
weather-reporter "Paris" --days 7 --hourly --output reports/paris.md
```

---

## Development & Automated Tests

From inside `weather-reporter/`:

```bash
# Browser app syntax & zero-dependency Node unit tests
npm run check
npm test

# Python CLI lint, format check & pytest coverage
ruff check src tests
ruff format --check src tests
pytest --cov=weather_reporter --cov-report=term-missing
```

## License

MIT
