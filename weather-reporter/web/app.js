(() => {
  "use strict";

  const GEOCODING_URL = "https://geocoding-api.open-meteo.com/v1/search";
  const FORECAST_URL = "https://api.open-meteo.com/v1/forecast";

  const CURRENT_FIELDS = [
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
  ].join(",");

  const DAILY_FIELDS = [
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
  ].join(",");

  const HOURLY_FIELDS = [
    "temperature_2m",
    "relative_humidity_2m",
    "apparent_temperature",
    "precipitation_probability",
    "precipitation",
    "weather_code",
    "wind_speed_10m",
    "wind_direction_10m",
    "uv_index",
  ].join(",");

  const WMO_CODES = {
    0: ["Clear sky", "☀️", "🌙"],
    1: ["Mainly clear", "🌤️", "🌙"],
    2: ["Partly cloudy", "⛅", "☁️"],
    3: ["Overcast", "☁️", "☁️"],
    45: ["Fog", "🌫️", "🌫️"],
    48: ["Depositing rime fog", "🌫️", "🌫️"],
    51: ["Light drizzle", "🌦️", "🌧️"],
    53: ["Moderate drizzle", "🌦️", "🌧️"],
    55: ["Dense drizzle", "🌧️", "🌧️"],
    56: ["Light freezing drizzle", "🌨️", "🌨️"],
    57: ["Dense freezing drizzle", "🌨️", "🌨️"],
    61: ["Slight rain", "🌦️", "🌧️"],
    63: ["Moderate rain", "🌧️", "🌧️"],
    65: ["Heavy rain", "🌧️", "🌧️"],
    66: ["Light freezing rain", "🌨️", "🌨️"],
    67: ["Heavy freezing rain", "🌨️", "🌨️"],
    71: ["Slight snow fall", "🌨️", "🌨️"],
    73: ["Moderate snow fall", "❄️", "❄️"],
    75: ["Heavy snow fall", "❄️", "❄️"],
    77: ["Snow grains", "❄️", "❄️"],
    80: ["Slight rain showers", "🌦️", "🌧️"],
    81: ["Moderate rain showers", "🌧️", "🌧️"],
    82: ["Violent rain showers", "⛈️", "⛈️"],
    85: ["Slight snow showers", "🌨️", "🌨️"],
    86: ["Heavy snow showers", "❄️", "❄️"],
    95: ["Thunderstorm", "⛈️", "⛈️"],
    96: ["Thunderstorm with slight hail", "⛈️", "⛈️"],
    99: ["Thunderstorm with heavy hail", "⛈️", "⛈️"],
  };

  const COMPASS = [
    "N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE",
    "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW",
  ];

  const DEFAULT_CITIES = [
    { name: "San Francisco", admin1: "California", country: "United States", country_code: "US", latitude: 37.7749, longitude: -122.4194, elevation: 16, timezone: "America/Los_Angeles" },
    { name: "New York", admin1: "New York", country: "United States", country_code: "US", latitude: 40.7128, longitude: -74.006, elevation: 10, timezone: "America/New_York" },
    { name: "London", admin1: "England", country: "United Kingdom", country_code: "GB", latitude: 51.5072, longitude: -0.1276, elevation: 25, timezone: "Europe/London" },
    { name: "Tokyo", admin1: "Tokyo", country: "Japan", country_code: "JP", latitude: 35.6762, longitude: 139.6503, elevation: 40, timezone: "Asia/Tokyo" },
    { name: "Paris", admin1: "Île-de-France", country: "France", country_code: "FR", latitude: 48.8566, longitude: 2.3522, elevation: 35, timezone: "Europe/Paris" },
    { name: "Sydney", admin1: "New South Wales", country: "Australia", country_code: "AU", latitude: -33.8688, longitude: 151.2093, elevation: 19, timezone: "Australia/Sydney" },
  ];

  const STORAGE_KEYS = {
    CITIES: "weather_reporter_saved_cities_v1",
    UNITS: "weather_reporter_units_v1",
    THEME: "weather_reporter_theme_v1",
  };

  const state = {
    units: localStorage.getItem(STORAGE_KEYS.UNITS) === "imperial" ? "imperial" : "metric",
    days: 7,
    hours: 24,
    location: DEFAULT_CITIES[0],
    savedCities: loadSavedCities(),
    canonicalMetric: null, // Canonical metric report from Open-Meteo (or fallback)
    sourceMode: "live", // "live" | "sample"
    debounceTimer: null,
  };

  const els = {
    unitMetric: document.getElementById("unit-metric"),
    unitImperial: document.getElementById("unit-imperial"),
    themeToggle: document.getElementById("theme-toggle"),
    themeIcon: document.getElementById("theme-icon"),
    searchForm: document.getElementById("search-form"),
    cityInput: document.getElementById("city-input"),
    suggestions: document.getElementById("suggestions-list"),
    geolocateBtn: document.getElementById("geolocate-btn"),
    coordsToggle: document.getElementById("coords-toggle"),
    coordsPanel: document.getElementById("coords-panel"),
    latInput: document.getElementById("lat-input"),
    lonInput: document.getElementById("lon-input"),
    customNameInput: document.getElementById("custom-name-input"),
    quickCities: document.getElementById("quick-cities"),
    statusBadge: document.getElementById("status-badge"),
    errorBanner: document.getElementById("error-banner"),
    locationName: document.getElementById("location-name"),
    locationMeta: document.getElementById("location-meta"),
    pinCityBtn: document.getElementById("pin-city-btn"),
    refreshBtn: document.getElementById("refresh-btn"),
    currentIcon: document.getElementById("current-icon"),
    currentTemp: document.getElementById("current-temp"),
    currentCondition: document.getElementById("current-condition"),
    currentFeels: document.getElementById("current-feels"),
    currentMetrics: document.getElementById("current-metrics"),
    hoursSelect: document.getElementById("hours-select"),
    hourlySubtitle: document.getElementById("hourly-subtitle"),
    hourlyChart: document.getElementById("hourly-chart"),
    hourlyTempHdr: document.getElementById("hourly-temp-hdr"),
    hourlyWindHdr: document.getElementById("hourly-wind-hdr"),
    hourlyTbody: document.getElementById("hourly-tbody"),
    daysSelect: document.getElementById("days-select"),
    dailyTitle: document.getElementById("daily-title"),
    dailyTempHdr: document.getElementById("daily-temp-hdr"),
    dailyWindHdr: document.getElementById("daily-wind-hdr"),
    dailyTbody: document.getElementById("daily-tbody"),
    exportJsonBtn: document.getElementById("export-json-btn"),
    exportMdBtn: document.getElementById("export-md-btn"),
    exportTxtBtn: document.getElementById("export-txt-btn"),
    copyJsonBtn: document.getElementById("copy-json-btn"),
    jsonPreview: document.getElementById("json-preview"),
    generatedAt: document.getElementById("generated-at"),
  };

  function loadSavedCities() {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.CITIES);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch (_) {}
    return [...DEFAULT_CITIES];
  }

  function persistSavedCities() {
    try {
      localStorage.setItem(STORAGE_KEYS.CITIES, JSON.stringify(state.savedCities));
    } catch (_) {}
  }

  function describeCode(code, isDay = true) {
    const entry = WMO_CODES[code] || [`Unknown (WMO ${code})`, "🌡️", "🌡️"];
    return { description: entry[0], icon: isDay ? entry[1] : entry[2] };
  }

  function toCompass(deg) {
    if (deg == null || Number.isNaN(deg)) return "—";
    const norm = ((Number(deg) % 360) + 360) % 360;
    return COMPASS[Math.floor((norm + 11.25) / 22.5) % 16];
  }

  function uvInfo(uv) {
    if (uv == null) return { label: "—", cls: "" };
    if (uv < 3) return { label: "Low", cls: "uv-low" };
    if (uv < 6) return { label: "Moderate", cls: "uv-mod" };
    if (uv < 8) return { label: "High", cls: "uv-high" };
    if (uv < 11) return { label: "Very High", cls: "uv-vhigh" };
    return { label: "Extreme", cls: "uv-ext" };
  }

  function formatDisplayName(loc) {
    const parts = [loc.name];
    if (loc.admin1 && loc.admin1.toLowerCase() !== loc.name.toLowerCase()) {
      parts.push(loc.admin1);
    }
    if (loc.country && !parts.some((p) => p.toLowerCase() === loc.country.toLowerCase())) {
      parts.push(loc.country);
    }
    return parts.join(", ");
  }

  function formatCoords(lat, lon) {
    const ns = lat >= 0 ? "N" : "S";
    const ew = lon >= 0 ? "E" : "W";
    return `${Math.abs(lat).toFixed(4)}°${ns}, ${Math.abs(lon).toFixed(4)}°${ew}`;
  }

  function formatDayLabel(dateStr) {
    const [y, m, d] = dateStr.split("-").map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    return dt.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
  }

  function formatHourLabel(isoStr) {
    const [datePart, timePart] = isoStr.split("T");
    if (!timePart) return isoStr;
    const [y, m, d] = datePart.split("-").map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    const monDay = dt.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
    return `${monDay} ${timePart.slice(0, 5)}`;
  }

  function formatClock(isoStr) {
    if (!isoStr || !isoStr.includes("T")) return "—";
    return isoStr.split("T")[1].slice(0, 5);
  }

  function unitLabels(units) {
    if (units === "imperial") {
      return { temperature: "°F", wind_speed: "mph", precipitation: "in", pressure: "inHg", elevation: "ft" };
    }
    return { temperature: "°C", wind_speed: "km/h", precipitation: "mm", pressure: "hPa", elevation: "m" };
  }

  function cToF(c) { return c == null ? null : Math.round(((c * 9) / 5 + 32) * 10) / 10; }
  function kmhToMph(k) { return k == null ? null : Math.round(k * 0.621371 * 10) / 10; }
  function mmToIn(mm) { return mm == null ? null : Math.round(mm * 0.0393701 * 100) / 100; }
  function hpaToInhg(h) { return h == null ? null : Math.round(h * 0.02952998 * 100) / 100; }
  function mToFt(m) { return m == null ? null : Math.round(m * 3.28084 * 10) / 10; }

  // Convert canonical metric report into active unit system and active day/hour slices
  function buildActiveReport() {
    const src = state.canonicalMetric;
    if (!src) return null;
    const imp = state.units === "imperial";
    const convT = (v) => (imp ? cToF(v) : v == null ? null : Math.round(v * 10) / 10);
    const convW = (v) => (imp ? kmhToMph(v) : v == null ? null : Math.round(v * 10) / 10);
    const convP = (v) => (imp ? mmToIn(v) : v == null ? null : Math.round(v * 100) / 100);
    const convPr = (v) => (imp ? hpaToInhg(v) : v == null ? null : Math.round(v * 10) / 10);
    const convEl = (v) => (imp ? mToFt(v) : v == null ? null : Math.round(v * 10) / 10);

    const loc = {
      ...src.location,
      display_name: formatDisplayName(src.location),
      elevation: convEl(src.location.elevation),
    };

    const cur = src.current
      ? {
          time: src.current.time,
          temperature: convT(src.current.temperature),
          apparent_temperature: convT(src.current.apparent_temperature),
          relative_humidity: src.current.relative_humidity,
          is_day: src.current.is_day,
          precipitation: convP(src.current.precipitation),
          weather_code: src.current.weather_code,
          condition: describeCode(src.current.weather_code, src.current.is_day).description,
          cloud_cover: src.current.cloud_cover,
          pressure_msl: convPr(src.current.pressure_msl),
          wind_speed: convW(src.current.wind_speed),
          wind_direction: src.current.wind_direction,
          wind_compass: toCompass(src.current.wind_direction),
          wind_gusts: convW(src.current.wind_gusts),
        }
      : null;

    const daily = src.daily.slice(0, state.days).map((d) => {
      const uv = uvInfo(d.uv_index_max);
      return {
        date: d.date,
        weather_code: d.weather_code,
        condition: describeCode(d.weather_code, true).description,
        temperature_max: convT(d.temperature_max),
        temperature_min: convT(d.temperature_min),
        apparent_temperature_max: convT(d.apparent_temperature_max),
        apparent_temperature_min: convT(d.apparent_temperature_min),
        sunrise: d.sunrise,
        sunset: d.sunset,
        uv_index_max: d.uv_index_max,
        uv_category: d.uv_index_max != null ? uv.label : null,
        precipitation_sum: convP(d.precipitation_sum),
        precipitation_probability_max: d.precipitation_probability_max,
        wind_speed_max: convW(d.wind_speed_max),
        wind_direction_dominant: d.wind_direction_dominant,
        wind_compass: toCompass(d.wind_direction_dominant),
      };
    });

    const hourly = src.hourly.slice(0, state.hours).map((h) => {
      const uv = uvInfo(h.uv_index);
      return {
        time: h.time,
        temperature: convT(h.temperature),
        apparent_temperature: convT(h.apparent_temperature),
        relative_humidity: h.relative_humidity,
        precipitation_probability: h.precipitation_probability,
        precipitation: convP(h.precipitation),
        weather_code: h.weather_code,
        condition: describeCode(h.weather_code, true).description,
        wind_speed: convW(h.wind_speed),
        wind_direction: h.wind_direction,
        wind_compass: toCompass(h.wind_direction),
        uv_index: h.uv_index,
        uv_category: h.uv_index != null ? uv.label : null,
      };
    });

    return {
      source: "Open-Meteo (https://open-meteo.com/)",
      generated_at: src.generated_at,
      units: state.units,
      unit_labels: unitLabels(state.units),
      timezone: src.timezone,
      timezone_abbreviation: src.timezone_abbreviation,
      utc_offset_seconds: src.utc_offset_seconds,
      location: loc,
      current: cur,
      daily,
      hourly,
    };
  }

  // Deterministic realistic fallback report when offline or Open-Meteo rate-limits
  function buildFallbackMetricReport(loc) {
    const seed = Math.abs(Math.round(loc.latitude * 100 + loc.longitude * 10));
    const baseTemp = Math.max(-2, Math.min(31, 26 - Math.abs(loc.latitude) * 0.32 + ((seed % 7) - 3)));
    const now = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    const isoDate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const currentHourStr = `${isoDate(now)}T${pad(now.getHours())}:00`;
    const sampleCodes = [1, 2, 0, 3, 61, 2, 1, 0, 2, 80, 1, 0, 3, 2, 1, 0];

    const daily = [];
    for (let i = 0; i < 16; i++) {
      const d = new Date(now.getTime() + i * 86400000);
      const code = sampleCodes[(seed + i) % sampleCodes.length];
      const swing = 4.5 + ((seed + i) % 4);
      const tMax = Math.round((baseTemp + swing * 0.6 + Math.sin(i * 0.7) * 2.2) * 10) / 10;
      const tMin = Math.round((tMax - swing - 2.5) * 10) / 10;
      const wet = code >= 51;
      daily.push({
        date: isoDate(d),
        weather_code: code,
        temperature_max: tMax,
        temperature_min: tMin,
        apparent_temperature_max: Math.round((tMax - 0.8) * 10) / 10,
        apparent_temperature_min: Math.round((tMin - 1.1) * 10) / 10,
        sunrise: `${isoDate(d)}T06:54`,
        sunset: `${isoDate(d)}T17:18`,
        uv_index_max: Math.round((wet ? 2.4 : 4.6 + ((seed + i) % 3)) * 10) / 10,
        precipitation_sum: wet ? Math.round((2.4 + ((seed + i) % 5) * 1.1) * 10) / 10 : 0,
        precipitation_probability_max: wet ? 75 : 10 + ((seed + i) % 15),
        wind_speed_max: Math.round((11 + ((seed + i * 3) % 14)) * 10) / 10,
        wind_direction_dominant: (seed * 17 + i * 35) % 360,
      });
    }

    const hourly = [];
    for (let h = 0; h < 72; h++) {
      const dt = new Date(now.getTime() + h * 3600000);
      const hr = dt.getHours();
      const diurnal = Math.sin(((hr - 9) / 24) * Math.PI * 2) * 4.2;
      const temp = Math.round((baseTemp + diurnal) * 10) / 10;
      const code = sampleCodes[(seed + Math.floor(h / 6)) % sampleCodes.length];
      const wet = code >= 51;
      hourly.push({
        time: `${isoDate(dt)}T${pad(hr)}:00`,
        temperature: temp,
        apparent_temperature: Math.round((temp - 0.9) * 10) / 10,
        relative_humidity: Math.min(95, Math.max(35, Math.round(64 - diurnal * 3))),
        precipitation_probability: wet ? 65 : 10 + (h % 15),
        precipitation: wet ? 0.6 : 0,
        weather_code: code,
        wind_speed: Math.round((10 + ((seed + h) % 10)) * 10) / 10,
        wind_direction: (seed * 11 + h * 9) % 360,
        uv_index: hr >= 8 && hr <= 17 ? Math.round(Math.sin(((hr - 7) / 11) * Math.PI) * 5.2 * 10) / 10 : 0,
      });
    }

    return {
      generated_at: new Date().toISOString().replace(/\.\d{3}Z$/, "+00:00"),
      timezone: loc.timezone || "UTC",
      timezone_abbreviation: "LOCAL",
      utc_offset_seconds: 0,
      location: { ...loc },
      current: {
        time: currentHourStr,
        temperature: hourly[0].temperature,
        apparent_temperature: hourly[0].apparent_temperature,
        relative_humidity: hourly[0].relative_humidity,
        is_day: now.getHours() >= 6 && now.getHours() < 20,
        precipitation: hourly[0].precipitation,
        weather_code: hourly[0].weather_code,
        cloud_cover: hourly[0].weather_code === 0 ? 10 : 52,
        pressure_msl: 1016.4,
        wind_speed: hourly[0].wind_speed,
        wind_direction: hourly[0].wind_direction,
        wind_gusts: Math.round((hourly[0].wind_speed + 7.5) * 10) / 10,
      },
      daily,
      hourly,
    };
  }

  async function searchLocationsAPI(query) {
    const cleaned = query.trim();
    if (!cleaned) return [];
    const parts = cleaned.split(",").map((p) => p.trim()).filter(Boolean);
    const city = parts[0];
    const hints = parts.slice(1);

    const fetchGeo = async (name, count) => {
      const url = `${GEOCODING_URL}?name=${encodeURIComponent(name)}&count=${count}&language=en&format=json`;
      const res = await fetch(url);
      if (!res.ok) throw new Error(`Geocoding HTTP ${res.status}`);
      const data = await res.json();
      return data.results || [];
    };

    let results = await fetchGeo(cleaned, hints.length ? 20 : 6);
    if (!results.length && hints.length) {
      results = await fetchGeo(city, 20);
    }

    if (hints.length) {
      results = results.filter((loc) => {
        const haystacks = [loc.admin1, loc.country, loc.country_code]
          .filter(Boolean)
          .map((s) => s.toLowerCase());
        return hints.every((h) => {
          const needle = h.toLowerCase();
          return haystacks.some((f) => f === needle || (needle.length > 2 && f.includes(needle)));
        });
      });
    }

    return results.slice(0, 6).map((item) => ({
      name: item.name,
      latitude: Number(item.latitude),
      longitude: Number(item.longitude),
      country: item.country || null,
      country_code: item.country_code || null,
      admin1: item.admin1 || null,
      timezone: item.timezone || null,
      elevation: item.elevation != null ? Number(item.elevation) : null,
      population: item.population != null ? Number(item.population) : null,
    }));
  }

  async function fetchWeatherForLocation(loc) {
    showError(null);
    els.statusBadge.textContent = "Fetching live data…";

    const params = new URLSearchParams({
      latitude: String(loc.latitude),
      longitude: String(loc.longitude),
      current: CURRENT_FIELDS,
      daily: DAILY_FIELDS,
      hourly: HOURLY_FIELDS,
      timezone: "auto",
      forecast_days: "16",
      temperature_unit: "celsius",
      wind_speed_unit: "kmh",
      precipitation_unit: "mm",
    });

    try {
      const res = await fetch(`${FORECAST_URL}?${params.toString()}`);
      if (!res.ok) {
        let detail = "";
        try {
          const body = await res.json();
          if (body.reason) detail = `: ${body.reason}`;
        } catch (_) {}
        throw new Error(`Open-Meteo HTTP ${res.status}${detail}`);
      }
      const data = await res.json();
      if (data.error) throw new Error(data.reason || "Open-Meteo API error");

      const current = data.current
        ? {
            time: data.current.time,
            temperature: Number(data.current.temperature_2m),
            apparent_temperature: Number(data.current.apparent_temperature ?? data.current.temperature_2m),
            relative_humidity: Number(data.current.relative_humidity_2m ?? 0),
            is_day: Boolean(data.current.is_day ?? 1),
            precipitation: Number(data.current.precipitation ?? 0),
            weather_code: Number(data.current.weather_code ?? 0),
            cloud_cover: Number(data.current.cloud_cover ?? 0),
            pressure_msl: data.current.pressure_msl != null ? Number(data.current.pressure_msl) : null,
            wind_speed: Number(data.current.wind_speed_10m ?? 0),
            wind_direction: Number(data.current.wind_direction_10m ?? 0),
            wind_gusts: data.current.wind_gusts_10m != null ? Number(data.current.wind_gusts_10m) : null,
          }
        : null;

      const d = data.daily || {};
      const daily = (d.time || []).map((date, idx) => ({
        date,
        weather_code: Number(d.weather_code?.[idx] ?? 0),
        temperature_max: Number(d.temperature_2m_max?.[idx] ?? 0),
        temperature_min: Number(d.temperature_2m_min?.[idx] ?? 0),
        apparent_temperature_max: d.apparent_temperature_max?.[idx] ?? null,
        apparent_temperature_min: d.apparent_temperature_min?.[idx] ?? null,
        sunrise: d.sunrise?.[idx] ?? null,
        sunset: d.sunset?.[idx] ?? null,
        uv_index_max: d.uv_index_max?.[idx] ?? null,
        precipitation_sum: d.precipitation_sum?.[idx] ?? null,
        precipitation_probability_max: d.precipitation_probability_max?.[idx] ?? null,
        wind_speed_max: d.wind_speed_10m_max?.[idx] ?? null,
        wind_direction_dominant: d.wind_direction_10m_dominant?.[idx] ?? null,
      }));

      const h = data.hourly || {};
      const hTimes = h.time || [];
      let startIdx = 0;
      if (current?.time) {
        const curPrefix = current.time.slice(0, 13);
        const found = hTimes.findIndex((ts) => ts.slice(0, 13) >= curPrefix);
        if (found >= 0) startIdx = found;
      }
      const hourly = [];
      for (let i = startIdx; i < Math.min(hTimes.length, startIdx + 72); i++) {
        hourly.push({
          time: hTimes[i],
          temperature: Number(h.temperature_2m?.[i] ?? 0),
          apparent_temperature: h.apparent_temperature?.[i] ?? null,
          relative_humidity: h.relative_humidity_2m?.[i] ?? null,
          precipitation_probability: h.precipitation_probability?.[i] ?? null,
          precipitation: h.precipitation?.[i] ?? null,
          weather_code: Number(h.weather_code?.[i] ?? 0),
          wind_speed: h.wind_speed_10m?.[i] ?? null,
          wind_direction: h.wind_direction_10m?.[i] ?? null,
          uv_index: h.uv_index?.[i] ?? null,
        });
      }

      state.location = {
        ...loc,
        timezone: data.timezone || loc.timezone || "UTC",
        elevation: loc.elevation != null ? loc.elevation : data.elevation != null ? Number(data.elevation) : null,
      };
      state.canonicalMetric = {
        generated_at: new Date().toISOString().replace(/\.\d{3}Z$/, "+00:00"),
        timezone: data.timezone || loc.timezone || "UTC",
        timezone_abbreviation: data.timezone_abbreviation || "UTC",
        utc_offset_seconds: Number(data.utc_offset_seconds || 0),
        location: state.location,
        current,
        daily,
        hourly,
      };
      state.sourceMode = "live";
    } catch (err) {
      state.location = loc;
      state.canonicalMetric = buildFallbackMetricReport(loc);
      state.sourceMode = "sample";
      showError(`Live Open-Meteo unavailable (${err.message}). Showing local sample forecast.`);
    }

    renderAll();
  }

  function showError(message) {
    if (!message) {
      els.errorBanner.classList.add("hidden");
      els.errorBanner.textContent = "";
    } else {
      els.errorBanner.classList.remove("hidden");
      els.errorBanner.textContent = message;
    }
  }

  function isCitySaved(loc) {
    return state.savedCities.some(
      (c) => Math.abs(c.latitude - loc.latitude) < 0.02 && Math.abs(c.longitude - loc.longitude) < 0.02
    );
  }

  function renderQuickCities() {
    els.quickCities.innerHTML = "";
    state.savedCities.forEach((city) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "city-chip";
      if (
        state.location &&
        Math.abs(city.latitude - state.location.latitude) < 0.02 &&
        Math.abs(city.longitude - state.location.longitude) < 0.02
      ) {
        btn.classList.add("active");
      }
      btn.textContent = city.name;
      btn.addEventListener("click", () => fetchWeatherForLocation(city));
      els.quickCities.appendChild(btn);
    });

    if (state.location) {
      const saved = isCitySaved(state.location);
      els.pinCityBtn.textContent = saved ? "★ Saved" : "☆ Save";
    }
  }

  function renderHourlyChart(hourly, labels) {
    if (!hourly.length) {
      els.hourlyChart.innerHTML = "";
      return;
    }
    const pts = hourly.slice(0, Math.min(hourly.length, 24));
    const W = 720;
    const H = 175;
    const padL = 42;
    const padR = 18;
    const padT = 24;
    const padB = 34;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    const temps = pts.map((p) => p.temperature);
    const minT = Math.min(...temps);
    const maxT = Math.max(...temps);
    const spanT = Math.max(2, maxT - minT);

    const xOf = (i) => padL + (pts.length === 1 ? plotW / 2 : (i / (pts.length - 1)) * plotW);
    const yOf = (t) => padT + plotH - ((t - (minT - 0.5)) / (spanT + 1)) * plotH;

    const linePoints = pts.map((p, i) => `${xOf(i).toFixed(1)},${yOf(p.temperature).toFixed(1)}`).join(" ");
    const areaPath = `M ${xOf(0).toFixed(1)},${(padT + plotH).toFixed(1)} L ${pts
      .map((p, i) => `${xOf(i).toFixed(1)},${yOf(p.temperature).toFixed(1)}`)
      .join(" L ")} L ${xOf(pts.length - 1).toFixed(1)},${(padT + plotH).toFixed(1)} Z`;

    const barWidth = Math.max(4, Math.min(14, plotW / pts.length - 4));
    const barsSvg = pts
      .map((p, i) => {
        const prob = p.precipitation_probability ?? 0;
        if (prob <= 0) return "";
        const bh = (prob / 100) * (plotH * 0.45);
        return `<rect x="${(xOf(i) - barWidth / 2).toFixed(1)}" y="${(padT + plotH - bh).toFixed(1)}" width="${barWidth.toFixed(
          1
        )}" height="${bh.toFixed(1)}" rx="2" fill="var(--rain)" opacity="0.28"><title>${formatHourLabel(
          p.time
        )}: ${prob}% precip</title></rect>`;
      })
      .join("");

    const step = pts.length <= 12 ? 2 : 3;
    const labelsSvg = pts
      .map((p, i) => {
        if (i % step !== 0 && i !== pts.length - 1) return "";
        const x = xOf(i).toFixed(1);
        const y = yOf(p.temperature);
        return `
          <circle cx="${x}" cy="${y.toFixed(1)}" r="3.5" fill="var(--accent)" />
          <text x="${x}" y="${(y - 9).toFixed(1)}" text-anchor="middle" font-size="11" font-weight="600" fill="var(--text)">${p.temperature.toFixed(
          0
        )}°</text>
          <text x="${x}" y="${H - 10}" text-anchor="middle" font-size="11" fill="var(--text-muted)">${p.time.slice(
          11,
          16
        )}</text>
        `;
      })
      .join("");

    els.hourlyChart.innerHTML = `
      <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Hourly temperature and precipitation probability">
        <defs>
          <linearGradient id="tempAreaGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="var(--accent)" stop-opacity="0.24" />
            <stop offset="100%" stop-color="var(--accent)" stop-opacity="0.01" />
          </linearGradient>
        </defs>
        <line x1="${padL}" y1="${padT}" x2="${W - padR}" y2="${padT}" stroke="var(--border)" stroke-dasharray="3 3" />
        <line x1="${padL}" y1="${padT + plotH}" x2="${W - padR}" y2="${padT + plotH}" stroke="var(--border)" />
        <text x="${padL - 8}" y="${padT + 4}" text-anchor="end" font-size="11" fill="var(--text-muted)">${Math.ceil(
      maxT
    )}${labels.temperature}</text>
        <text x="${padL - 8}" y="${padT + plotH}" text-anchor="end" font-size="11" fill="var(--text-muted)">${Math.floor(
      minT
    )}${labels.temperature}</text>
        ${barsSvg}
        <path d="${areaPath}" fill="url(#tempAreaGrad)" />
        <polyline points="${linePoints}" fill="none" stroke="var(--accent)" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round" />
        ${labelsSvg}
      </svg>
    `;
  }

  function renderAll() {
    const report = buildActiveReport();
    if (!report) return;

    const labels = report.unit_labels;
    const loc = report.location;

    renderQuickCities();

    els.statusBadge.textContent =
      state.sourceMode === "live" ? "● Live Open-Meteo" : "○ Sample fallback";

    els.locationName.textContent = loc.display_name;
    const metaParts = [
      formatCoords(loc.latitude, loc.longitude),
      loc.elevation != null ? `Elev ${Math.round(loc.elevation)} ${labels.elevation}` : null,
      `${report.timezone} (${report.timezone_abbreviation})`,
      report.units === "imperial" ? "Imperial" : "Metric",
    ].filter(Boolean);
    els.locationMeta.textContent = metaParts.join("  ·  ");

    if (report.current) {
      const cur = report.current;
      const cond = describeCode(cur.weather_code, cur.is_day);
      els.currentIcon.textContent = cond.icon;
      els.currentTemp.textContent = `${cur.temperature.toFixed(1)}${labels.temperature}`;
      els.currentCondition.textContent = cond.description;
      els.currentFeels.textContent = `Feels like ${cur.apparent_temperature.toFixed(1)}${labels.temperature}  ·  Observed ${formatHourLabel(
        cur.time
      )}`;

      const pressureVal =
        cur.pressure_msl != null
          ? `${cur.pressure_msl.toFixed(report.units === "imperial" ? 2 : 1)} ${labels.pressure}`
          : "—";
      const gusts = cur.wind_gusts != null ? ` (gusts ${cur.wind_gusts.toFixed(1)})` : "";

      const metrics = [
        ["Humidity", `${Math.round(cur.relative_humidity)}%`],
        ["Wind", `${cur.wind_speed.toFixed(1)} ${labels.wind_speed} ${cur.wind_compass}${gusts}`],
        ["Pressure", pressureVal],
        ["Cloud Cover", `${Math.round(cur.cloud_cover)}%`],
        ["Precipitation", `${cur.precipitation.toFixed(2)} ${labels.precipitation}`],
        ["Cycle", cur.is_day ? "Daytime" : "Nighttime"],
      ];

      els.currentMetrics.innerHTML = metrics
        .map(([k, v]) => `<div class="metric-item"><dt>${k}</dt><dd>${v}</dd></div>`)
        .join("");
    }

    // Hourly section
    els.hourlySubtitle.textContent = `Next ${report.hourly.length} hours · chart shows first ${Math.min(
      report.hourly.length,
      24
    )}h temperature & rain chance`;
    els.hourlyTempHdr.textContent = `Temp (${labels.temperature})`;
    els.hourlyWindHdr.textContent = `Wind (${labels.wind_speed})`;
    renderHourlyChart(report.hourly, labels);

    els.hourlyTbody.innerHTML = report.hourly
      .map((h) => {
        const hrNum = Number(h.time.slice(11, 13));
        const cond = describeCode(h.weather_code, hrNum >= 6 && hrNum < 20);
        const uv = uvInfo(h.uv_index);
        const prob = h.precipitation_probability != null ? `${Math.round(h.precipitation_probability)}%` : "—";
        const pamt = h.precipitation != null ? `${h.precipitation.toFixed(1)}${labels.precipitation}` : "—";
        return `
          <tr>
            <td><strong>${formatHourLabel(h.time)}</strong></td>
            <td><span class="cond-cell"><span>${cond.icon}</span><span>${cond.description}</span></span></td>
            <td class="num"><strong>${h.temperature.toFixed(1)}°</strong></td>
            <td class="num">${h.apparent_temperature != null ? `${h.apparent_temperature.toFixed(1)}°` : "—"}</td>
            <td class="num">${h.relative_humidity != null ? `${Math.round(h.relative_humidity)}%` : "—"}</td>
            <td class="num">${prob} (${pamt})</td>
            <td class="num">${h.wind_speed != null ? `${h.wind_speed.toFixed(1)} ${h.wind_compass}` : "—"}</td>
            <td class="num">${h.uv_index != null ? `<span class="uv-pill ${uv.cls}">${h.uv_index.toFixed(1)}</span>` : "—"}</td>
          </tr>
        `;
      })
      .join("");

    // Multi-day section
    els.dailyTitle.textContent = `${report.daily.length}-Day Forecast`;
    els.dailyTempHdr.textContent = `Low / High (${labels.temperature})`;
    els.dailyWindHdr.textContent = `Wind Max (${labels.wind_speed})`;

    const overallMin = Math.min(...report.daily.map((d) => d.temperature_min));
    const overallMax = Math.max(...report.daily.map((d) => d.temperature_max));
    const span = Math.max(0.5, overallMax - overallMin);

    els.dailyTbody.innerHTML = report.daily
      .map((d) => {
        const cond = describeCode(d.weather_code, true);
        const leftPct = ((d.temperature_min - overallMin) / span) * 100;
        const widthPct = Math.max(8, ((d.temperature_max - d.temperature_min) / span) * 100);
        const uv = uvInfo(d.uv_index_max);
        const prob = d.precipitation_probability_max != null ? `${Math.round(d.precipitation_probability_max)}%` : "—";
        const psum = d.precipitation_sum != null ? `${d.precipitation_sum.toFixed(1)}${labels.precipitation}` : "—";
        return `
          <tr>
            <td><strong>${formatDayLabel(d.date)}</strong></td>
            <td><span class="cond-cell"><span>${cond.icon}</span><span>${cond.description}</span></span></td>
            <td class="num">${d.temperature_min.toFixed(1)}° / <strong>${d.temperature_max.toFixed(1)}°</strong></td>
            <td>
              <div class="range-track" title="${d.temperature_min.toFixed(1)}° to ${d.temperature_max.toFixed(1)}°">
                <div class="range-fill" style="left:${leftPct.toFixed(1)}%;width:${Math.min(100 - leftPct, widthPct).toFixed(1)}%"></div>
              </div>
            </td>
            <td class="num">${prob} (${psum})</td>
            <td class="num">${d.wind_speed_max != null ? `${d.wind_speed_max.toFixed(1)} ${d.wind_compass}` : "—"}</td>
            <td class="num">${
              d.uv_index_max != null
                ? `<span class="uv-pill ${uv.cls}">${d.uv_index_max.toFixed(1)} ${uv.label}</span>`
                : "—"
            }</td>
            <td>${formatClock(d.sunrise)} – ${formatClock(d.sunset)}</td>
          </tr>
        `;
      })
      .join("");

    els.jsonPreview.textContent = JSON.stringify(report, null, 2);
    els.generatedAt.textContent = `Generated ${report.generated_at}`;
  }

  function toMarkdown(report) {
    const l = report.unit_labels;
    const lines = [
      `# Weather Report: ${report.location.display_name}`,
      "",
      `- **Coordinates:** ${formatCoords(report.location.latitude, report.location.longitude)}`,
      `- **Timezone:** ${report.timezone} (${report.timezone_abbreviation})`,
      `- **Units:** ${report.units}`,
      `- **Generated:** ${report.generated_at}`,
      "",
    ];
    if (report.current) {
      const c = report.current;
      lines.push(
        "## Current Conditions",
        "",
        "| Metric | Value |",
        "| --- | --- |",
        `| Observed | ${formatHourLabel(c.time)} |`,
        `| Condition | ${c.condition} |`,
        `| Temperature | ${c.temperature.toFixed(1)}${l.temperature} |`,
        `| Feels Like | ${c.apparent_temperature.toFixed(1)}${l.temperature} |`,
        `| Humidity | ${Math.round(c.relative_humidity)}% |`,
        `| Wind | ${c.wind_speed.toFixed(1)} ${l.wind_speed} ${c.wind_compass} |`,
        `| Pressure | ${c.pressure_msl ?? "—"} ${l.pressure} |`,
        `| Cloud Cover | ${Math.round(c.cloud_cover)}% |`,
        `| Precipitation | ${c.precipitation.toFixed(2)} ${l.precipitation} |`,
        ""
      );
    }
    lines.push(
      `## ${report.daily.length}-Day Forecast`,
      "",
      `| Date | Condition | Low (${l.temperature}) | High (${l.temperature}) | Precip | Wind (${l.wind_speed}) | UV Max | Sun |`,
      "| --- | --- | ---: | ---: | ---: | ---: | ---: | --- |"
    );
    report.daily.forEach((d) => {
      lines.push(
        `| ${formatDayLabel(d.date)} | ${d.condition} | ${d.temperature_min.toFixed(1)} | ${d.temperature_max.toFixed(
          1
        )} | ${d.precipitation_probability_max ?? "—"}% (${d.precipitation_sum ?? "—"} ${l.precipitation}) | ${
          d.wind_speed_max ?? "—"
        } ${d.wind_compass} | ${d.uv_index_max ?? "—"} | ${formatClock(d.sunrise)} / ${formatClock(d.sunset)} |`
      );
    });
    lines.push("", "*Data provided by [Open-Meteo](https://open-meteo.com/).*");
    return lines.join("\n") + "\n";
  }

  function toPlainText(report) {
    const l = report.unit_labels;
    const out = [
      `WEATHER REPORT: ${report.location.display_name}`,
      `Coords: ${formatCoords(report.location.latitude, report.location.longitude)} | TZ: ${report.timezone} | Units: ${report.units}`,
      "=".repeat(72),
    ];
    if (report.current) {
      const c = report.current;
      out.push(
        `CURRENT (${formatHourLabel(c.time)}): ${c.condition}`,
        `  Temp: ${c.temperature.toFixed(1)}${l.temperature} (feels like ${c.apparent_temperature.toFixed(1)}${l.temperature})`,
        `  Humidity: ${Math.round(c.relative_humidity)}% | Wind: ${c.wind_speed.toFixed(1)} ${l.wind_speed} ${c.wind_compass} | Pressure: ${c.pressure_msl ?? "—"} ${l.pressure}`,
        ""
      );
    }
    out.push(`${report.daily.length}-DAY FORECAST:`);
    report.daily.forEach((d) => {
      out.push(
        `  ${formatDayLabel(d.date).padEnd(13)} ${d.condition.padEnd(22)} ${d.temperature_min.toFixed(1)}..${d.temperature_max.toFixed(
          1
        )}${l.temperature}  Precip ${d.precipitation_probability_max ?? 0}%  Wind ${d.wind_speed_max ?? 0} ${d.wind_compass}`
      );
    });
    return out.join("\n") + "\n";
  }

  function downloadFile(content, filename, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  function safeSlug(name) {
    return (name || "weather").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  }

  function renderSuggestions(items) {
    els.suggestions.innerHTML = "";
    if (!items.length) {
      els.suggestions.classList.add("hidden");
      return;
    }
    items.forEach((loc) => {
      const li = document.createElement("li");
      li.className = "suggestion-item";
      li.tabIndex = 0;
      li.innerHTML = `
        <span class="suggestion-main">${formatDisplayName(loc)}</span>
        <span class="suggestion-sub">${formatCoords(loc.latitude, loc.longitude)}</span>
      `;
      const pick = () => {
        els.cityInput.value = formatDisplayName(loc);
        els.suggestions.classList.add("hidden");
        fetchWeatherForLocation(loc);
      };
      li.addEventListener("click", pick);
      li.addEventListener("keydown", (e) => {
        if (e.key === "Enter") pick();
      });
      els.suggestions.appendChild(li);
    });
    els.suggestions.classList.remove("hidden");
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute("data-theme", theme);
    els.themeIcon.textContent = theme === "dark" ? "☀" : "☾";
    try {
      localStorage.setItem(STORAGE_KEYS.THEME, theme);
    } catch (_) {}
  }

  function initTheme() {
    const saved = localStorage.getItem(STORAGE_KEYS.THEME);
    if (saved === "dark" || saved === "light") {
      applyTheme(saved);
    } else {
      const prefersDark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
      applyTheme(prefersDark ? "dark" : "light");
    }
  }

  function syncUnitButtons() {
    els.unitMetric.classList.toggle("active", state.units === "metric");
    els.unitImperial.classList.toggle("active", state.units === "imperial");
  }

  // Event listeners
  [els.unitMetric, els.unitImperial].forEach((btn) => {
    btn.addEventListener("click", () => {
      state.units = btn.dataset.unit;
      try { localStorage.setItem(STORAGE_KEYS.UNITS, state.units); } catch (_) {}
      syncUnitButtons();
      renderAll();
    });
  });

  els.themeToggle.addEventListener("click", () => {
    const current = document.documentElement.getAttribute("data-theme");
    applyTheme(current === "dark" ? "light" : "dark");
  });

  els.cityInput.addEventListener("input", () => {
    clearTimeout(state.debounceTimer);
    const q = els.cityInput.value.trim();
    if (q.length < 2) {
      els.suggestions.classList.add("hidden");
      return;
    }
    state.debounceTimer = setTimeout(async () => {
      try {
        const matches = await searchLocationsAPI(q);
        renderSuggestions(matches);
      } catch (_) {
        const localMatches = state.savedCities.filter((c) =>
          formatDisplayName(c).toLowerCase().includes(q.toLowerCase())
        );
        renderSuggestions(localMatches);
      }
    }, 280);
  });

  document.addEventListener("click", (e) => {
    if (!els.searchForm.contains(e.target)) {
      els.suggestions.classList.add("hidden");
    }
  });

  els.searchForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const q = els.cityInput.value.trim();
    if (!q) return;
    els.suggestions.classList.add("hidden");
    try {
      const matches = await searchLocationsAPI(q);
      if (!matches.length) {
        showError(`No locations found matching "${q}".`);
        return;
      }
      await fetchWeatherForLocation(matches[0]);
    } catch (err) {
      const local = state.savedCities.find((c) => c.name.toLowerCase().includes(q.toLowerCase()));
      if (local) {
        await fetchWeatherForLocation(local);
      } else {
        showError(`Location search failed (${err.message}). Try Lat/Lon or a quick city.`);
      }
    }
  });

  els.geolocateBtn.addEventListener("click", () => {
    if (!navigator.geolocation) {
      showError("Browser geolocation is not supported.");
      return;
    }
    els.statusBadge.textContent = "Locating…";
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        fetchWeatherForLocation({
          name: "My Location",
          latitude: Number(pos.coords.latitude.toFixed(4)),
          longitude: Number(pos.coords.longitude.toFixed(4)),
        });
      },
      (err) => {
        showError(`Geolocation unavailable: ${err.message}`);
        els.statusBadge.textContent = "";
      },
      { timeout: 10000 }
    );
  });

  els.coordsToggle.addEventListener("click", () => {
    const isHidden = els.coordsPanel.classList.toggle("hidden");
    els.coordsToggle.setAttribute("aria-expanded", String(!isHidden));
  });

  els.coordsPanel.addEventListener("submit", (e) => {
    e.preventDefault();
    const lat = Number(els.latInput.value);
    const lon = Number(els.lonInput.value);
    if (Number.isNaN(lat) || Number.isNaN(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
      showError("Enter valid latitude (-90..90) and longitude (-180..180).");
      return;
    }
    const label = els.customNameInput.value.trim() || `${lat.toFixed(4)}, ${lon.toFixed(4)}`;
    fetchWeatherForLocation({ name: label, latitude: lat, longitude: lon });
  });

  els.pinCityBtn.addEventListener("click", () => {
    const loc = state.location;
    if (!loc) return;
    if (isCitySaved(loc)) {
      if (state.savedCities.length > 1) {
        state.savedCities = state.savedCities.filter(
          (c) => !(Math.abs(c.latitude - loc.latitude) < 0.02 && Math.abs(c.longitude - loc.longitude) < 0.02)
        );
      }
    } else {
      state.savedCities = [loc, ...state.savedCities].slice(0, 12);
    }
    persistSavedCities();
    renderQuickCities();
  });

  els.refreshBtn.addEventListener("click", () => {
    if (state.location) fetchWeatherForLocation(state.location);
  });

  els.daysSelect.addEventListener("change", () => {
    state.days = Number(els.daysSelect.value);
    renderAll();
  });

  els.hoursSelect.addEventListener("change", () => {
    state.hours = Number(els.hoursSelect.value);
    renderAll();
  });

  els.exportJsonBtn.addEventListener("click", () => {
    const report = buildActiveReport();
    if (!report) return;
    downloadFile(JSON.stringify(report, null, 2) + "\n", `weather-${safeSlug(report.location.name)}.json`, "application/json");
  });

  els.exportMdBtn.addEventListener("click", () => {
    const report = buildActiveReport();
    if (!report) return;
    downloadFile(toMarkdown(report), `weather-${safeSlug(report.location.name)}.md`, "text/markdown");
  });

  els.exportTxtBtn.addEventListener("click", () => {
    const report = buildActiveReport();
    if (!report) return;
    downloadFile(toPlainText(report), `weather-${safeSlug(report.location.name)}.txt`, "text/plain");
  });

  els.copyJsonBtn.addEventListener("click", async () => {
    const report = buildActiveReport();
    if (!report) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify(report, null, 2));
      const orig = els.copyJsonBtn.textContent;
      els.copyJsonBtn.textContent = "✓ Copied";
      setTimeout(() => { els.copyJsonBtn.textContent = orig; }, 1600);
    } catch (_) {
      showError("Clipboard copy failed; use Download JSON instead.");
    }
  });

  // Boot
  initTheme();
  syncUnitButtons();
  renderQuickCities();
  fetchWeatherForLocation(state.savedCities[0]);
})();
