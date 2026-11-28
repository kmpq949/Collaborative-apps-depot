/**
 * Browser controller for Weather Reporter (offline file:// & GitHub Pages/Domino ready).
 */
(function (root) {
  "use strict";

  const core = root.WeatherReporter && root.WeatherReporter.core;
  if (!core) {
    throw new Error("WeatherReporter.core must be loaded before app.js");
  }

  const STORAGE_KEYS = {
    CITIES: "weather_reporter_saved_cities_v1",
    UNITS: "weather_reporter_units_v1",
    THEME: "weather_reporter_theme_v1",
  };

  function safeStorageGet(key) {
    try {
      return window.localStorage.getItem(key);
    } catch (_) {
      return null;
    }
  }

  function safeStorageSet(key, val) {
    try {
      window.localStorage.setItem(key, val);
    } catch (_) {}
  }

  function loadSavedCities() {
    try {
      const raw = safeStorageGet(STORAGE_KEYS.CITIES);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch (_) {}
    return core.DEFAULT_CITIES.slice();
  }

  const state = {
    units: safeStorageGet(STORAGE_KEYS.UNITS) === "imperial" ? "imperial" : "metric",
    days: 7,
    hours: 24,
    location: core.DEFAULT_CITIES[0],
    savedCities: loadSavedCities(),
    canonicalMetric: null,
    sourceMode: "live", // "live" | "demo" | "session"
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
    demoBtn: document.getElementById("load-demo-btn"),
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
    printBtn: document.getElementById("print-btn"),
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
    exportSessionBtn: document.getElementById("export-session-btn"),
    importSessionBtn: document.getElementById("import-session-btn"),
    importSessionInput: document.getElementById("import-session-input"),
    exportDailyCsvBtn: document.getElementById("export-daily-csv-btn"),
    exportHourlyCsvBtn: document.getElementById("export-hourly-csv-btn"),
    exportMdBtn: document.getElementById("export-md-btn"),
    exportTxtBtn: document.getElementById("export-txt-btn"),
    copyJsonBtn: document.getElementById("copy-json-btn"),
    jsonPreview: document.getElementById("json-preview"),
    generatedAt: document.getElementById("generated-at"),
  };

  function persistSavedCities() {
    safeStorageSet(STORAGE_KEYS.CITIES, JSON.stringify(state.savedCities));
  }

  function showNotice(message) {
    if (!message) {
      els.errorBanner.classList.add("hidden");
      els.errorBanner.textContent = "";
    } else {
      els.errorBanner.classList.remove("hidden");
      els.errorBanner.textContent = message;
    }
  }

  function getActiveReport() {
    return core.buildActiveReport(state.canonicalMetric, {
      units: state.units,
      days: state.days,
      hours: state.hours,
    });
  }

  async function searchLocationsAPI(query) {
    const cleaned = query.trim();
    if (!cleaned) return [];
    const parts = cleaned.split(",").map((p) => p.trim()).filter(Boolean);
    const city = parts[0];
    const hints = parts.slice(1);

    const fetchGeo = async (name, count) => {
      const url = `${core.GEOCODING_URL}?name=${encodeURIComponent(name)}&count=${count}&language=en&format=json`;
      const res = await fetch(url);
      if (!res.ok) throw new Error(`Geocoding HTTP ${res.status}`);
      const data = await res.json();
      return data.results || [];
    };

    let results = await fetchGeo(cleaned, hints.length ? 20 : 6);
    if (!results.length && hints.length) {
      results = await fetchGeo(city, 20);
    }

    const filtered = core.filterGeocodingResults(results, hints);
    return filtered.slice(0, 6).map((item) => ({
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

  function loadDemoForLocation(loc, noticeText) {
    state.location = loc;
    state.canonicalMetric = core.buildFallbackMetricReport(loc);
    state.sourceMode = "demo";
    showNotice(noticeText || null);
    renderAll();
  }

  async function fetchWeatherForLocation(loc) {
    showNotice(null);
    els.statusBadge.textContent = "Fetching live data…";

    const params = new URLSearchParams({
      latitude: String(loc.latitude),
      longitude: String(loc.longitude),
      current: core.CURRENT_FIELDS,
      daily: core.DAILY_FIELDS,
      hourly: core.HOURLY_FIELDS,
      timezone: "auto",
      forecast_days: "16",
      temperature_unit: "celsius",
      wind_speed_unit: "kmh",
      precipitation_unit: "mm",
    });

    try {
      const res = await fetch(`${core.FORECAST_URL}?${params.toString()}`);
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

      const canonical = core.parseOpenMeteoForecast(data, loc);
      state.location = canonical.location;
      state.canonicalMetric = canonical;
      state.sourceMode = "live";
      renderAll();
    } catch (err) {
      loadDemoForLocation(
        loc,
        `Live Open-Meteo unavailable (${err.message}). Showing offline synthetic demo forecast.`
      );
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
      els.pinCityBtn.textContent = isCitySaved(state.location) ? "★ Saved" : "☆ Save";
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
    const padL = 44;
    const padR = 18;
    const padT = 24;
    const padB = 34;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    const temps = pts.map((p) => p.temperature);
    const minT = Math.min.apply(null, temps);
    const maxT = Math.max.apply(null, temps);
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
        const prob = p.precipitation_probability || 0;
        if (prob <= 0) return "";
        const bh = (prob / 100) * (plotH * 0.45);
        return `<rect x="${(xOf(i) - barWidth / 2).toFixed(1)}" y="${(padT + plotH - bh).toFixed(1)}" width="${barWidth.toFixed(
          1
        )}" height="${bh.toFixed(1)}" rx="2" fill="var(--rain)" opacity="0.28"><title>${core.formatHourLabel(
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
          <text x="${x}" y="${(y - 9).toFixed(1)}" text-anchor="middle" font-size="12" font-weight="600" fill="var(--text)">${p.temperature.toFixed(
          0
        )}°</text>
          <text x="${x}" y="${H - 10}" text-anchor="middle" font-size="12" fill="var(--text-muted)">${p.time.slice(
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
        <text x="${padL - 8}" y="${padT + 4}" text-anchor="end" font-size="12" fill="var(--text-muted)">${Math.ceil(
      maxT
    )}${labels.temperature}</text>
        <text x="${padL - 8}" y="${padT + plotH}" text-anchor="end" font-size="12" fill="var(--text-muted)">${Math.floor(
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
    const report = getActiveReport();
    if (!report) return;

    const labels = report.unit_labels;
    const loc = report.location;

    renderQuickCities();
    syncUnitButtons();
    els.daysSelect.value = String(state.days);
    els.hoursSelect.value = String(state.hours);

    const statusMap = {
      live: "● Live Open-Meteo",
      demo: "○ Offline Demo Data",
      session: "◈ Loaded Session",
    };
    els.statusBadge.textContent = statusMap[state.sourceMode] || "● Ready";

    els.locationName.textContent = loc.display_name;
    const metaParts = [
      core.formatCoords(loc.latitude, loc.longitude),
      loc.elevation != null ? `Elev ${Math.round(loc.elevation)} ${labels.elevation}` : null,
      `${report.timezone} (${report.timezone_abbreviation})`,
      report.units === "imperial" ? "Imperial" : "Metric",
    ].filter(Boolean);
    els.locationMeta.textContent = metaParts.join("  ·  ");

    if (report.current) {
      const cur = report.current;
      const cond = core.describeCode(cur.weather_code, cur.is_day);
      els.currentIcon.textContent = cond.icon;
      els.currentTemp.textContent = `${cur.temperature.toFixed(1)}${labels.temperature}`;
      els.currentCondition.textContent = cond.description;
      els.currentFeels.textContent = `Feels like ${cur.apparent_temperature.toFixed(1)}${labels.temperature}  ·  Observed ${core.formatHourLabel(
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

    els.hourlySubtitle.textContent = `Next ${report.hourly.length} hours · chart displays first ${Math.min(
      report.hourly.length,
      24
    )}h temperature & rain chance`;
    els.hourlyTempHdr.textContent = `Temp (${labels.temperature})`;
    els.hourlyWindHdr.textContent = `Wind (${labels.wind_speed})`;
    renderHourlyChart(report.hourly, labels);

    els.hourlyTbody.innerHTML = report.hourly
      .map((h) => {
        const hrNum = Number(String(h.time).slice(11, 13));
        const cond = core.describeCode(h.weather_code, hrNum >= 6 && hrNum < 20);
        const uv = core.uvInfo(h.uv_index);
        const prob = h.precipitation_probability != null ? `${Math.round(h.precipitation_probability)}%` : "—";
        const pamt = h.precipitation != null ? `${h.precipitation.toFixed(1)}${labels.precipitation}` : "—";
        return `
          <tr>
            <td><strong>${core.formatHourLabel(h.time)}</strong></td>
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

    els.dailyTitle.textContent = `${report.daily.length}-Day Forecast`;
    els.dailyTempHdr.textContent = `Low / High (${labels.temperature})`;
    els.dailyWindHdr.textContent = `Wind Max (${labels.wind_speed})`;

    const overallMin = Math.min.apply(null, report.daily.map((d) => d.temperature_min));
    const overallMax = Math.max.apply(null, report.daily.map((d) => d.temperature_max));
    const span = Math.max(0.5, overallMax - overallMin);

    els.dailyTbody.innerHTML = report.daily
      .map((d) => {
        const cond = core.describeCode(d.weather_code, true);
        const leftPct = ((d.temperature_min - overallMin) / span) * 100;
        const widthPct = Math.max(8, ((d.temperature_max - d.temperature_min) / span) * 100);
        const uv = core.uvInfo(d.uv_index_max);
        const prob = d.precipitation_probability_max != null ? `${Math.round(d.precipitation_probability_max)}%` : "—";
        const psum = d.precipitation_sum != null ? `${d.precipitation_sum.toFixed(1)}${labels.precipitation}` : "—";
        return `
          <tr>
            <td><strong>${core.formatDayLabel(d.date)}</strong></td>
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
            <td>${core.formatClock(d.sunrise)} – ${core.formatClock(d.sunset)}</td>
          </tr>
        `;
      })
      .join("");

    els.jsonPreview.textContent = JSON.stringify(report, null, 2);
    els.generatedAt.textContent = `Generated ${report.generated_at}`;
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
        <span class="suggestion-main">${core.formatDisplayName(loc)}</span>
        <span class="suggestion-sub">${core.formatCoords(loc.latitude, loc.longitude)}</span>
      `;
      const pick = () => {
        els.cityInput.value = core.formatDisplayName(loc);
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
    safeStorageSet(STORAGE_KEYS.THEME, theme);
  }

  function initTheme() {
    const saved = safeStorageGet(STORAGE_KEYS.THEME);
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

  // Event bindings
  [els.unitMetric, els.unitImperial].forEach((btn) => {
    btn.addEventListener("click", () => {
      state.units = btn.dataset.unit;
      safeStorageSet(STORAGE_KEYS.UNITS, state.units);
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
          core.formatDisplayName(c).toLowerCase().includes(q.toLowerCase())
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
        showNotice(`No locations found matching "${q}".`);
        return;
      }
      await fetchWeatherForLocation(matches[0]);
    } catch (err) {
      const local = state.savedCities.find((c) =>
        core.formatDisplayName(c).toLowerCase().includes(q.toLowerCase())
      );
      if (local) {
        loadDemoForLocation(local, `Offline search matched saved city "${local.name}".`);
      } else {
        showNotice(`Location search failed (${err.message}). Try Load Demo, Lat/Lon, or a quick city.`);
      }
    }
  });

  els.geolocateBtn.addEventListener("click", () => {
    if (!navigator.geolocation) {
      showNotice("Browser geolocation is not supported.");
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
        showNotice(`Geolocation unavailable: ${err.message}`);
        els.statusBadge.textContent = "";
      },
      { timeout: 10000 }
    );
  });

  els.coordsToggle.addEventListener("click", () => {
    const isHidden = els.coordsPanel.classList.toggle("hidden");
    els.coordsToggle.setAttribute("aria-expanded", String(!isHidden));
  });

  els.demoBtn.addEventListener("click", () => {
    const nextIdx =
      (core.DEFAULT_CITIES.findIndex((c) => c.name === (state.location && state.location.name)) + 1) %
      core.DEFAULT_CITIES.length;
    const demoCity = core.DEFAULT_CITIES[nextIdx >= 0 ? nextIdx : 0];
    loadDemoForLocation(demoCity, `Loaded offline synthetic demo forecast for ${demoCity.name}.`);
  });

  els.coordsPanel.addEventListener("submit", (e) => {
    e.preventDefault();
    const lat = Number(els.latInput.value);
    const lon = Number(els.lonInput.value);
    if (Number.isNaN(lat) || Number.isNaN(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
      showNotice("Enter valid latitude (-90..90) and longitude (-180..180).");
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
      state.savedCities = [loc].concat(state.savedCities).slice(0, 12);
    }
    persistSavedCities();
    renderQuickCities();
  });

  els.refreshBtn.addEventListener("click", () => {
    if (state.location) fetchWeatherForLocation(state.location);
  });

  els.printBtn.addEventListener("click", () => window.print());

  els.daysSelect.addEventListener("change", () => {
    state.days = Number(els.daysSelect.value);
    renderAll();
  });

  els.hoursSelect.addEventListener("change", () => {
    state.hours = Number(els.hoursSelect.value);
    renderAll();
  });

  els.exportJsonBtn.addEventListener("click", () => {
    const report = getActiveReport();
    if (!report) return;
    downloadFile(
      JSON.stringify(report, null, 2) + "\n",
      `weather-${core.safeSlug(report.location.name)}.json`,
      "application/json"
    );
  });

  els.exportSessionBtn.addEventListener("click", () => {
    if (!state.canonicalMetric) return;
    const json = core.exportSessionJson(state);
    downloadFile(
      json,
      `weather-session-${core.safeSlug(state.location.name)}.json`,
      "application/json"
    );
  });

  els.importSessionBtn.addEventListener("click", () => {
    els.importSessionInput.value = "";
    els.importSessionInput.click();
  });

  els.importSessionInput.addEventListener("change", (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const restored = core.parseSessionJson(String(reader.result || ""));
        state.units = restored.units;
        state.days = restored.days;
        state.hours = restored.hours;
        state.location = restored.location;
        state.canonicalMetric = restored.canonicalMetric;
        state.sourceMode = "session";
        showNotice(`Restored saved session from ${file.name}.`);
        renderAll();
      } catch (err) {
        showNotice(`Could not restore session: ${err.message}`);
      }
    };
    reader.readAsText(file);
  });

  els.exportDailyCsvBtn.addEventListener("click", () => {
    const report = getActiveReport();
    if (!report) return;
    downloadFile(
      core.toDailyCsv(report),
      `weather-daily-${core.safeSlug(report.location.name)}.csv`,
      "text/csv"
    );
  });

  els.exportHourlyCsvBtn.addEventListener("click", () => {
    const report = getActiveReport();
    if (!report) return;
    downloadFile(
      core.toHourlyCsv(report),
      `weather-hourly-${core.safeSlug(report.location.name)}.csv`,
      "text/csv"
    );
  });

  els.exportMdBtn.addEventListener("click", () => {
    const report = getActiveReport();
    if (!report) return;
    downloadFile(
      core.toMarkdown(report),
      `weather-${core.safeSlug(report.location.name)}.md`,
      "text/markdown"
    );
  });

  els.exportTxtBtn.addEventListener("click", () => {
    const report = getActiveReport();
    if (!report) return;
    downloadFile(
      core.toPlainText(report),
      `weather-${core.safeSlug(report.location.name)}.txt`,
      "text/plain"
    );
  });

  els.copyJsonBtn.addEventListener("click", async () => {
    const report = getActiveReport();
    if (!report) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify(report, null, 2));
      const orig = els.copyJsonBtn.textContent;
      els.copyJsonBtn.textContent = "✓ Copied";
      setTimeout(() => {
        els.copyJsonBtn.textContent = orig;
      }, 1600);
    } catch (_) {
      showNotice("Clipboard copy unavailable; use Download JSON instead.");
    }
  });

  // Boot
  initTheme();
  syncUnitButtons();
  renderQuickCities();
  fetchWeatherForLocation(state.savedCities[0]);
})(window);
