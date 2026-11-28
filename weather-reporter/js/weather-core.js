/**
 * Core weather formatting, unit conversion, Open-Meteo parsing, and export module.
 * Works both in browsers (classic <script defer>, offline file:// compatible)
 * and in Node.js unit tests (CommonJS export).
 */
(function (root) {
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

  function describeCode(code, isDay) {
    const daytime = isDay === undefined ? true : Boolean(isDay);
    const entry = WMO_CODES[code] || [`Unknown (WMO ${code})`, "🌡️", "🌡️"];
    return { code: Number(code), description: entry[0], icon: daytime ? entry[1] : entry[2] };
  }

  function toCompass(deg) {
    if (deg == null || Number.isNaN(Number(deg))) return "—";
    const norm = ((Number(deg) % 360) + 360) % 360;
    return COMPASS[Math.floor((norm + 11.25) / 22.5) % 16];
  }

  function uvInfo(uv) {
    if (uv == null || Number.isNaN(Number(uv))) return { label: "—", cls: "" };
    const val = Number(uv);
    if (val < 3) return { label: "Low", cls: "uv-low" };
    if (val < 6) return { label: "Moderate", cls: "uv-mod" };
    if (val < 8) return { label: "High", cls: "uv-high" };
    if (val < 11) return { label: "Very High", cls: "uv-vhigh" };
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
    return `${Math.abs(Number(lat)).toFixed(4)}°${ns}, ${Math.abs(Number(lon)).toFixed(4)}°${ew}`;
  }

  function formatDayLabel(dateStr) {
    const parts = String(dateStr).split("-").map(Number);
    if (parts.length !== 3 || parts.some(Number.isNaN)) return String(dateStr);
    const dt = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
    return dt.toLocaleDateString("en-US", {
      weekday: "short",
      month: "short",
      day: "numeric",
      timeZone: "UTC",
    });
  }

  function formatHourLabel(isoStr) {
    const [datePart, timePart] = String(isoStr).split("T");
    if (!timePart) return String(isoStr);
    const parts = datePart.split("-").map(Number);
    if (parts.length !== 3 || parts.some(Number.isNaN)) return String(isoStr);
    const dt = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
    const monDay = dt.toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
      timeZone: "UTC",
    });
    return `${monDay} ${timePart.slice(0, 5)}`;
  }

  function formatClock(isoStr) {
    if (!isoStr || !String(isoStr).includes("T")) return "—";
    return String(isoStr).split("T")[1].slice(0, 5);
  }

  function unitLabels(units) {
    if (units === "imperial") {
      return {
        temperature: "°F",
        wind_speed: "mph",
        precipitation: "in",
        pressure: "inHg",
        elevation: "ft",
      };
    }
    return {
      temperature: "°C",
      wind_speed: "km/h",
      precipitation: "mm",
      pressure: "hPa",
      elevation: "m",
    };
  }

  function cToF(c) { return c == null ? null : Math.round(((c * 9) / 5 + 32) * 10) / 10; }
  function kmhToMph(k) { return k == null ? null : Math.round(k * 0.621371 * 10) / 10; }
  function mmToIn(mm) { return mm == null ? null : Math.round(mm * 0.0393701 * 100) / 100; }
  function hpaToInhg(h) { return h == null ? null : Math.round(h * 0.02952998 * 100) / 100; }
  function mToFt(m) { return m == null ? null : Math.round(m * 3.28084 * 10) / 10; }

  function filterGeocodingResults(results, hints) {
    if (!Array.isArray(results)) return [];
    if (!Array.isArray(hints) || !hints.length) return results;
    return results.filter((loc) => {
      const haystacks = [loc.admin1, loc.country, loc.country_code]
        .filter(Boolean)
        .map((s) => String(s).toLowerCase());
      return hints.every((hint) => {
        const needle = String(hint).trim().toLowerCase();
        if (!needle) return true;
        return haystacks.some(
          (field) => field === needle || (needle.length > 2 && field.includes(needle))
        );
      });
    });
  }

  function parseOpenMeteoForecast(data, loc, generatedAt) {
    const current = data.current
      ? {
          time: data.current.time,
          temperature: Number(data.current.temperature_2m),
          apparent_temperature: Number(
            data.current.apparent_temperature != null
              ? data.current.apparent_temperature
              : data.current.temperature_2m
          ),
          relative_humidity: Number(data.current.relative_humidity_2m || 0),
          is_day: Boolean(data.current.is_day == null ? 1 : data.current.is_day),
          precipitation: Number(data.current.precipitation || 0),
          weather_code: Number(data.current.weather_code || 0),
          cloud_cover: Number(data.current.cloud_cover || 0),
          pressure_msl:
            data.current.pressure_msl != null ? Number(data.current.pressure_msl) : null,
          wind_speed: Number(data.current.wind_speed_10m || 0),
          wind_direction: Number(data.current.wind_direction_10m || 0),
          wind_gusts:
            data.current.wind_gusts_10m != null ? Number(data.current.wind_gusts_10m) : null,
        }
      : null;

    const d = data.daily || {};
    const daily = (d.time || []).map((date, idx) => ({
      date,
      weather_code: Number(d.weather_code && d.weather_code[idx] != null ? d.weather_code[idx] : 0),
      temperature_max: Number(d.temperature_2m_max ? d.temperature_2m_max[idx] : 0),
      temperature_min: Number(d.temperature_2m_min ? d.temperature_2m_min[idx] : 0),
      apparent_temperature_max:
        d.apparent_temperature_max && d.apparent_temperature_max[idx] != null
          ? Number(d.apparent_temperature_max[idx])
          : null,
      apparent_temperature_min:
        d.apparent_temperature_min && d.apparent_temperature_min[idx] != null
          ? Number(d.apparent_temperature_min[idx])
          : null,
      sunrise: d.sunrise && d.sunrise[idx] != null ? d.sunrise[idx] : null,
      sunset: d.sunset && d.sunset[idx] != null ? d.sunset[idx] : null,
      uv_index_max:
        d.uv_index_max && d.uv_index_max[idx] != null ? Number(d.uv_index_max[idx]) : null,
      precipitation_sum:
        d.precipitation_sum && d.precipitation_sum[idx] != null
          ? Number(d.precipitation_sum[idx])
          : null,
      precipitation_probability_max:
        d.precipitation_probability_max && d.precipitation_probability_max[idx] != null
          ? Number(d.precipitation_probability_max[idx])
          : null,
      wind_speed_max:
        d.wind_speed_10m_max && d.wind_speed_10m_max[idx] != null
          ? Number(d.wind_speed_10m_max[idx])
          : null,
      wind_direction_dominant:
        d.wind_direction_10m_dominant && d.wind_direction_10m_dominant[idx] != null
          ? Number(d.wind_direction_10m_dominant[idx])
          : null,
    }));

    const h = data.hourly || {};
    const hTimes = h.time || [];
    let startIdx = 0;
    if (current && current.time) {
      const curPrefix = String(current.time).slice(0, 13);
      const found = hTimes.findIndex((ts) => String(ts).slice(0, 13) >= curPrefix);
      if (found >= 0) startIdx = found;
    }

    const hourly = [];
    for (let i = startIdx; i < Math.min(hTimes.length, startIdx + 72); i++) {
      hourly.push({
        time: hTimes[i],
        temperature: Number(h.temperature_2m ? h.temperature_2m[i] : 0),
        apparent_temperature:
          h.apparent_temperature && h.apparent_temperature[i] != null
            ? Number(h.apparent_temperature[i])
            : null,
        relative_humidity:
          h.relative_humidity_2m && h.relative_humidity_2m[i] != null
            ? Number(h.relative_humidity_2m[i])
            : null,
        precipitation_probability:
          h.precipitation_probability && h.precipitation_probability[i] != null
            ? Number(h.precipitation_probability[i])
            : null,
        precipitation:
          h.precipitation && h.precipitation[i] != null ? Number(h.precipitation[i]) : null,
        weather_code: Number(h.weather_code && h.weather_code[i] != null ? h.weather_code[i] : 0),
        wind_speed:
          h.wind_speed_10m && h.wind_speed_10m[i] != null ? Number(h.wind_speed_10m[i]) : null,
        wind_direction:
          h.wind_direction_10m && h.wind_direction_10m[i] != null
            ? Number(h.wind_direction_10m[i])
            : null,
        uv_index: h.uv_index && h.uv_index[i] != null ? Number(h.uv_index[i]) : null,
      });
    }

    const enrichedLocation = Object.assign({}, loc, {
      timezone: data.timezone || loc.timezone || "UTC",
      elevation:
        loc.elevation != null
          ? Number(loc.elevation)
          : data.elevation != null
            ? Number(data.elevation)
            : null,
    });

    return {
      generated_at:
        generatedAt || new Date().toISOString().replace(/\.\d{3}Z$/, "+00:00"),
      timezone: data.timezone || loc.timezone || "UTC",
      timezone_abbreviation: data.timezone_abbreviation || "UTC",
      utc_offset_seconds: Number(data.utc_offset_seconds || 0),
      location: enrichedLocation,
      current,
      daily,
      hourly,
    };
  }

  function buildActiveReport(canonicalMetric, options) {
    if (!canonicalMetric) return null;
    const opts = options || {};
    const units = opts.units === "imperial" ? "imperial" : "metric";
    const days = Math.max(1, Math.min(16, Number(opts.days || 7)));
    const hours = Math.max(1, Math.min(72, Number(opts.hours || 24)));
    const imp = units === "imperial";

    const convT = (v) => (imp ? cToF(v) : v == null ? null : Math.round(v * 10) / 10);
    const convW = (v) => (imp ? kmhToMph(v) : v == null ? null : Math.round(v * 10) / 10);
    const convP = (v) => (imp ? mmToIn(v) : v == null ? null : Math.round(v * 100) / 100);
    const convPr = (v) => (imp ? hpaToInhg(v) : v == null ? null : Math.round(v * 10) / 10);
    const convEl = (v) => (imp ? mToFt(v) : v == null ? null : Math.round(v * 10) / 10);

    const loc = Object.assign({}, canonicalMetric.location, {
      display_name: formatDisplayName(canonicalMetric.location),
      elevation: convEl(canonicalMetric.location.elevation),
    });

    const cur = canonicalMetric.current
      ? {
          time: canonicalMetric.current.time,
          temperature: convT(canonicalMetric.current.temperature),
          apparent_temperature: convT(canonicalMetric.current.apparent_temperature),
          relative_humidity: canonicalMetric.current.relative_humidity,
          is_day: canonicalMetric.current.is_day,
          precipitation: convP(canonicalMetric.current.precipitation),
          weather_code: canonicalMetric.current.weather_code,
          condition: describeCode(
            canonicalMetric.current.weather_code,
            canonicalMetric.current.is_day
          ).description,
          cloud_cover: canonicalMetric.current.cloud_cover,
          pressure_msl: convPr(canonicalMetric.current.pressure_msl),
          wind_speed: convW(canonicalMetric.current.wind_speed),
          wind_direction: canonicalMetric.current.wind_direction,
          wind_compass: toCompass(canonicalMetric.current.wind_direction),
          wind_gusts: convW(canonicalMetric.current.wind_gusts),
        }
      : null;

    const daily = (canonicalMetric.daily || []).slice(0, days).map((d) => {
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

    const hourly = (canonicalMetric.hourly || []).slice(0, hours).map((h) => {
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
      generated_at: canonicalMetric.generated_at,
      units,
      unit_labels: unitLabels(units),
      timezone: canonicalMetric.timezone,
      timezone_abbreviation: canonicalMetric.timezone_abbreviation,
      utc_offset_seconds: canonicalMetric.utc_offset_seconds,
      location: loc,
      current: cur,
      daily,
      hourly,
    };
  }

  function buildFallbackMetricReport(loc, nowDate) {
    const now = nowDate instanceof Date ? nowDate : new Date();
    const seed = Math.abs(Math.round(Number(loc.latitude) * 100 + Number(loc.longitude) * 10));
    const baseTemp = Math.max(
      -2,
      Math.min(31, 26 - Math.abs(Number(loc.latitude)) * 0.32 + ((seed % 7) - 3))
    );
    const pad = (n) => String(n).padStart(2, "0");
    const isoDate = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
    const currentHourStr = `${isoDate(now)}T${pad(now.getUTCHours())}:00`;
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
      const hr = dt.getUTCHours();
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
        uv_index:
          hr >= 8 && hr <= 17
            ? Math.round(Math.sin(((hr - 7) / 11) * Math.PI) * 5.2 * 10) / 10
            : 0,
      });
    }

    return {
      generated_at: now.toISOString().replace(/\.\d{3}Z$/, "+00:00"),
      timezone: loc.timezone || "UTC",
      timezone_abbreviation: "DEMO",
      utc_offset_seconds: 0,
      location: Object.assign({}, loc),
      current: {
        time: currentHourStr,
        temperature: hourly[0].temperature,
        apparent_temperature: hourly[0].apparent_temperature,
        relative_humidity: hourly[0].relative_humidity,
        is_day: now.getUTCHours() >= 6 && now.getUTCHours() < 20,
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

  function csvEscape(val) {
    const str = val == null ? "" : String(val);
    return /[",\n]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
  }

  function toDailyCsv(report) {
    const l = report.unit_labels;
    const headers = [
      "date",
      "condition",
      `temp_min_${l.temperature}`,
      `temp_max_${l.temperature}`,
      "precip_prob_pct",
      `precip_sum_${l.precipitation}`,
      `wind_max_${l.wind_speed}`,
      "wind_compass",
      "uv_index_max",
      "sunrise",
      "sunset",
    ];
    const rows = (report.daily || []).map((d) => [
      d.date,
      d.condition,
      d.temperature_min,
      d.temperature_max,
      d.precipitation_probability_max,
      d.precipitation_sum,
      d.wind_speed_max,
      d.wind_compass,
      d.uv_index_max,
      d.sunrise,
      d.sunset,
    ]);
    return [headers, ...rows].map((row) => row.map(csvEscape).join(",")).join("\n") + "\n";
  }

  function toHourlyCsv(report) {
    const l = report.unit_labels;
    const headers = [
      "time",
      "condition",
      `temp_${l.temperature}`,
      `feels_like_${l.temperature}`,
      "humidity_pct",
      "precip_prob_pct",
      `precip_${l.precipitation}`,
      `wind_${l.wind_speed}`,
      "wind_compass",
      "uv_index",
    ];
    const rows = (report.hourly || []).map((h) => [
      h.time,
      h.condition,
      h.temperature,
      h.apparent_temperature,
      h.relative_humidity,
      h.precipitation_probability,
      h.precipitation,
      h.wind_speed,
      h.wind_compass,
      h.uv_index,
    ]);
    return [headers, ...rows].map((row) => row.map(csvEscape).join(",")).join("\n") + "\n";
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
        `| Pressure | ${c.pressure_msl != null ? c.pressure_msl : "—"} ${l.pressure} |`,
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
        )} | ${d.precipitation_probability_max != null ? d.precipitation_probability_max : "—"}% (${
          d.precipitation_sum != null ? d.precipitation_sum : "—"
        } ${l.precipitation}) | ${d.wind_speed_max != null ? d.wind_speed_max : "—"} ${
          d.wind_compass
        } | ${d.uv_index_max != null ? d.uv_index_max : "—"} | ${formatClock(
          d.sunrise
        )} / ${formatClock(d.sunset)} |`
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
        `  Humidity: ${Math.round(c.relative_humidity)}% | Wind: ${c.wind_speed.toFixed(1)} ${l.wind_speed} ${c.wind_compass} | Pressure: ${
          c.pressure_msl != null ? c.pressure_msl : "—"
        } ${l.pressure}`,
        ""
      );
    }
    out.push(`${report.daily.length}-DAY FORECAST:`);
    report.daily.forEach((d) => {
      out.push(
        `  ${formatDayLabel(d.date).padEnd(13)} ${d.condition.padEnd(22)} ${d.temperature_min.toFixed(1)}..${d.temperature_max.toFixed(
          1
        )}${l.temperature}  Precip ${d.precipitation_probability_max || 0}%  Wind ${d.wind_speed_max || 0} ${d.wind_compass}`
      );
    });
    return out.join("\n") + "\n";
  }

  function exportSessionJson(snapshot) {
    const payload = {
      schema: "weather-reporter-session/v1",
      saved_at: new Date().toISOString().replace(/\.\d{3}Z$/, "+00:00"),
      units: snapshot.units,
      days: snapshot.days,
      hours: snapshot.hours,
      sourceMode: snapshot.sourceMode,
      location: snapshot.location,
      canonicalMetric: snapshot.canonicalMetric,
      report: buildActiveReport(snapshot.canonicalMetric, {
        units: snapshot.units,
        days: snapshot.days,
        hours: snapshot.hours,
      }),
    };
    return JSON.stringify(payload, null, 2) + "\n";
  }

  function parseSessionJson(rawText) {
    const parsed = JSON.parse(rawText);
    if (!parsed || typeof parsed !== "object") {
      throw new Error("Invalid JSON session file.");
    }
    if (parsed.schema === "weather-reporter-session/v1" && parsed.canonicalMetric && parsed.location) {
      return {
        units: parsed.units === "imperial" ? "imperial" : "metric",
        days: Math.max(1, Math.min(16, Number(parsed.days || 7))),
        hours: Math.max(1, Math.min(72, Number(parsed.hours || 24))),
        sourceMode: "session",
        location: parsed.location,
        canonicalMetric: parsed.canonicalMetric,
      };
    }
    // Also accept a plain weather-reporter CLI JSON report export (metric)
    if (parsed.location && Array.isArray(parsed.daily) && parsed.units === "metric") {
      return {
        units: "metric",
        days: Math.max(1, Math.min(16, parsed.daily.length || 7)),
        hours: Math.max(1, Math.min(72, (parsed.hourly || []).length || 24)),
        sourceMode: "session",
        location: parsed.location,
        canonicalMetric: {
          generated_at: parsed.generated_at || new Date().toISOString(),
          timezone: parsed.timezone || "UTC",
          timezone_abbreviation: parsed.timezone_abbreviation || "UTC",
          utc_offset_seconds: Number(parsed.utc_offset_seconds || 0),
          location: parsed.location,
          current: parsed.current || null,
          daily: parsed.daily,
          hourly: parsed.hourly || [],
        },
      };
    }
    throw new Error("Unsupported JSON format. Export a Weather Reporter session or metric JSON report.");
  }

  function safeSlug(name) {
    return String(name || "weather")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "weather";
  }

  const api = {
    GEOCODING_URL,
    FORECAST_URL,
    CURRENT_FIELDS,
    DAILY_FIELDS,
    HOURLY_FIELDS,
    WMO_CODES,
    COMPASS,
    DEFAULT_CITIES,
    describeCode,
    toCompass,
    uvInfo,
    formatDisplayName,
    formatCoords,
    formatDayLabel,
    formatHourLabel,
    formatClock,
    unitLabels,
    cToF,
    kmhToMph,
    mmToIn,
    hpaToInhg,
    mToFt,
    filterGeocodingResults,
    parseOpenMeteoForecast,
    buildActiveReport,
    buildFallbackMetricReport,
    toDailyCsv,
    toHourlyCsv,
    toMarkdown,
    toPlainText,
    exportSessionJson,
    parseSessionJson,
    safeSlug,
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    root.WeatherReporter = root.WeatherReporter || {};
    root.WeatherReporter.core = api;
  }
})(typeof window !== "undefined" ? window : globalThis);
