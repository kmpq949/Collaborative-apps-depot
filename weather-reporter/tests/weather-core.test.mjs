import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const core = require("../js/weather-core.js");

test("describeCode returns day/night icons and unknown fallback", () => {
  const clearDay = core.describeCode(0, true);
  assert.equal(clearDay.description, "Clear sky");
  assert.equal(clearDay.icon, "☀️");

  const clearNight = core.describeCode(0, false);
  assert.equal(clearNight.icon, "🌙");

  const unknown = core.describeCode(999, true);
  assert.match(unknown.description, /999/);
  assert.equal(unknown.icon, "🌡️");
});

test("toCompass maps 16-point wind bearings and handles wrap-around", () => {
  assert.equal(core.toCompass(0), "N");
  assert.equal(core.toCompass(360), "N");
  assert.equal(core.toCompass(90), "E");
  assert.equal(core.toCompass(225), "SW");
  assert.equal(core.toCompass(-90), "W");
  assert.equal(core.toCompass(null), "—");
});

test("uvInfo categorizes risk bands accurately", () => {
  assert.equal(core.uvInfo(null).label, "—");
  assert.equal(core.uvInfo(2.0).label, "Low");
  assert.equal(core.uvInfo(4.5).label, "Moderate");
  assert.equal(core.uvInfo(7.2).label, "High");
  assert.equal(core.uvInfo(9.5).label, "Very High");
  assert.equal(core.uvInfo(12.0).label, "Extreme");
});

test("unit conversions produce expected imperial values", () => {
  assert.equal(core.cToF(0), 32);
  assert.equal(core.cToF(20), 68);
  assert.equal(core.kmhToMph(100), 62.1);
  assert.equal(core.mmToIn(25.4), 1);
  assert.equal(core.hpaToInhg(1013.25), 29.92);
  assert.equal(core.mToFt(10), 32.8);
});

test("filterGeocodingResults matches region and country hints", () => {
  const candidates = [
    { name: "Portland", admin1: "Oregon", country: "United States", country_code: "US" },
    { name: "Portland", admin1: "Maine", country: "United States", country_code: "US" },
    { name: "Portland", admin1: "Victoria", country: "Australia", country_code: "AU" },
  ];
  const oregon = core.filterGeocodingResults(candidates, ["Oregon"]);
  assert.equal(oregon.length, 1);
  assert.equal(oregon[0].admin1, "Oregon");

  const au = core.filterGeocodingResults(candidates, ["AU"]);
  assert.equal(au.length, 1);
  assert.equal(au[0].country, "Australia");
});

test("parseOpenMeteoForecast and buildActiveReport handle metric and imperial conversion", () => {
  const payload = {
    elevation: 16,
    timezone: "America/Los_Angeles",
    timezone_abbreviation: "PST",
    utc_offset_seconds: -28800,
    current: {
      time: "2026-11-26T12:15",
      temperature_2m: 15.0,
      apparent_temperature: 14.0,
      relative_humidity_2m: 65,
      is_day: 1,
      precipitation: 0.0,
      weather_code: 2,
      cloud_cover: 40,
      pressure_msl: 1018.5,
      wind_speed_10m: 16.0,
      wind_direction_10m: 270,
      wind_gusts_10m: 24.0,
    },
    daily: {
      time: ["2026-11-26", "2026-11-27"],
      weather_code: [2, 61],
      temperature_2m_max: [18.0, 14.0],
      temperature_2m_min: [10.0, 8.0],
      sunrise: ["2026-11-26T07:02", "2026-11-27T07:03"],
      sunset: ["2026-11-26T16:52", "2026-11-27T16:52"],
      uv_index_max: [3.5, 2.0],
      precipitation_sum: [0.0, 5.0],
      precipitation_probability_max: [10, 80],
      wind_speed_10m_max: [20.0, 25.0],
      wind_direction_10m_dominant: [290, 180],
    },
    hourly: {
      time: ["2026-11-26T10:00", "2026-11-26T12:00", "2026-11-26T13:00"],
      temperature_2m: [13.0, 15.0, 16.5],
      apparent_temperature: [12.0, 14.0, 15.5],
      relative_humidity_2m: [70, 65, 60],
      precipitation_probability: [5, 10, 15],
      precipitation: [0.0, 0.0, 0.2],
      weather_code: [1, 2, 3],
      wind_speed_10m: [12.0, 16.0, 18.0],
      wind_direction_10m: [260, 270, 280],
      uv_index: [2.0, 3.5, 3.1],
    },
  };

  const loc = core.DEFAULT_CITIES[0];
  const canonical = core.parseOpenMeteoForecast(payload, loc, "2026-11-26T20:15:00+00:00");
  // Hourly slicing should start at 12:00 (matching current.time 12:15)
  assert.deepEqual(
    canonical.hourly.map((h) => h.time),
    ["2026-11-26T12:00", "2026-11-26T13:00"]
  );

  const imperial = core.buildActiveReport(canonical, { units: "imperial", days: 2, hours: 2 });
  assert.equal(imperial.units, "imperial");
  assert.equal(imperial.unit_labels.temperature, "°F");
  assert.equal(imperial.current.temperature, 59);
  assert.equal(imperial.current.wind_compass, "W");
  assert.equal(imperial.current.pressure_msl, 30.08);
  assert.equal(imperial.daily.length, 2);
  assert.equal(imperial.hourly.length, 2);
});

test("buildFallbackMetricReport generates complete offline synthetic report", () => {
  const fixedDate = new Date("2026-11-27T12:00:00Z");
  const fallback = core.buildFallbackMetricReport(core.DEFAULT_CITIES[3], fixedDate);
  assert.equal(fallback.daily.length, 16);
  assert.equal(fallback.hourly.length, 72);
  assert.equal(fallback.timezone_abbreviation, "DEMO");
  assert.equal(typeof fallback.current.temperature, "number");
});

test("CSV, Markdown, Plain Text, and Session JSON exports round-trip cleanly", () => {
  const fallback = core.buildFallbackMetricReport(
    core.DEFAULT_CITIES[0],
    new Date("2026-11-27T12:00:00Z")
  );
  const report = core.buildActiveReport(fallback, { units: "metric", days: 5, hours: 12 });

  const dailyCsv = core.toDailyCsv(report);
  assert.equal(dailyCsv.trim().split("\n").length, 6);
  assert.match(dailyCsv, /^date,condition,temp_min_°C/);

  const hourlyCsv = core.toHourlyCsv(report);
  assert.equal(hourlyCsv.trim().split("\n").length, 13);

  const md = core.toMarkdown(report);
  assert.match(md, /^# Weather Report: San Francisco, California, United States/);
  assert.match(md, /## 5-Day Forecast/);

  const txt = core.toPlainText(report);
  assert.match(txt, /WEATHER REPORT: San Francisco/);
  assert.match(txt, /5-DAY FORECAST:/);

  const sessionJson = core.exportSessionJson({
    units: "imperial",
    days: 5,
    hours: 12,
    sourceMode: "demo",
    location: core.DEFAULT_CITIES[0],
    canonicalMetric: fallback,
  });
  const restored = core.parseSessionJson(sessionJson);
  assert.equal(restored.units, "imperial");
  assert.equal(restored.days, 5);
  assert.equal(restored.hours, 12);
  assert.equal(restored.location.name, "San Francisco");
  assert.equal(restored.canonicalMetric.daily.length, 16);

  assert.throws(() => core.parseSessionJson('{"foo":"bar"}'), /Unsupported JSON format/);
});
