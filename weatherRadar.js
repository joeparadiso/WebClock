/********************************************************************************
 * weatherRadar.js -- WebClock Weather Radar, Forecast & NWS Alerts Engine
 * DETAILS:
 *  - Interactive Leaflet + RainViewer animated precipitation radar centered on
 *    Dedham, MA (42.228205, -71.174505).
 *  - Supports Play/Pause, step back/forward, timeline scrubbing, opacity slider,
 *    basemap switching (Dark / Streets / Satellite), and recenter control.
 *  - Fetches detailed current conditions, next 12-hour forecast, and 5-day
 *    forecast from Open-Meteo (no API key required).
 *  - Monitors official National Weather Service (api.weather.gov) active alerts
 *    in the background and surfaces subtle badges on the navbar and main clock
 *    weather widget whenever advisories, watches, or warnings are active.
 ********************************************************************************/

(function () {
  "use strict";

  const DEFAULT_LAT = 42.228205;
  const DEFAULT_LON = -71.174505;
  const DEFAULT_LOCATION_NAME = "Dedham, MA";
  const DEFAULT_ZOOM = 8;

  const RAINVIEWER_API_URL = "https://api.rainviewer.com/public/weather-maps.json";

  function getSettings() {
    const s = window.WebClockSettings ? window.WebClockSettings.get() : null;
    const isMetric = s && s.units === "metric";
    return {
      locationName: (s && s.locationName) || DEFAULT_LOCATION_NAME,
      lat: s && Number.isFinite(s.latitude) ? s.latitude : DEFAULT_LAT,
      lon: s && Number.isFinite(s.longitude) ? s.longitude : DEFAULT_LON,
      isMetric,
      use24h: s ? s.clockFormat === "24h" : false,
      tempUnit: isMetric ? "°C" : "°F",
      windUnit: isMetric ? "km/h" : "mph",
      precipUnit: isMetric ? "mm" : "in"
    };
  }

  function buildOpenMeteoUrl(cfg) {
    const tempParam = cfg.isMetric ? "celsius" : "fahrenheit";
    const windParam = cfg.isMetric ? "kmh" : "mph";
    const precipParam = cfg.isMetric ? "mm" : "inch";
    return (
      `https://api.open-meteo.com/v1/forecast?latitude=${cfg.lat}&longitude=${cfg.lon}` +
      `&current=temperature_2m,relative_humidity_2m,apparent_temperature,precipitation,weather_code,wind_speed_10m,wind_gusts_10m,surface_pressure,is_day` +
      `&hourly=temperature_2m,precipitation_probability,weather_code,is_day` +
      `&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,uv_index_max,wind_speed_10m_max` +
      `&temperature_unit=${tempParam}&wind_speed_unit=${windParam}&precipitation_unit=${precipParam}&timezone=auto&forecast_days=5`
    );
  }

  function buildNwsAlertsUrl(cfg) {
    return `https://api.weather.gov/alerts/active?point=${cfg.lat},${cfg.lon}`;
  }

  const BASEMAPS = {
    dark: {
      url: "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}",
      labelsUrl: "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}",
      attribution: "Tiles &copy; Esri"
    },
    streets: {
      url: "https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}",
      attribution: "Tiles &copy; Esri"
    },
    satellite: {
      url: "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
      labelsUrl: "https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}",
      attribution: "Tiles &copy; Esri"
    }
  };

  // Radar animation & refresh cadence
  const FRAME_DELAY_MS = 550;
  const LATEST_FRAME_PAUSE_MS = 1400;
  const MODAL_REFRESH_MS = 5 * 60 * 1000;
  const ALERTS_POLL_MS = 10 * 60 * 1000;

  // Runtime state
  let isModalOpen = false;
  let map = null;
  let activeBasemapKey = "dark";
  let basemapLayer = null;
  let labelsLayer = null;
  let homeMarker = null;

  let radarFrames = []; // [{ time, path, host, isNowcast, layer }]
  let currentFrameIndex = 0;
  let radarOpacity = 0.75;
  let isPlaying = false;
  let animationTimer = null;
  let modalRefreshTimer = null;

  let lastForecastData = null;
  let activeAlerts = [];

  // DOM references (populated on DOMContentLoaded)
  let els = {};

  /********************************************************************************
   * WMO Weather Code -> Icon & Human Label
   ********************************************************************************/
  function describeWmoCode(code, isDay = 1) {
    const night = isDay === 0;
    const mapCodes = {
      0: { label: "Clear Sky", icon: night ? "🌙" : "☀️" },
      1: { label: "Mainly Clear", icon: night ? "🌙" : "🌤️" },
      2: { label: "Partly Cloudy", icon: night ? "☁️" : "⛅" },
      3: { label: "Overcast", icon: "☁️" },
      45: { label: "Fog", icon: "🌫️" },
      48: { label: "Rime Fog", icon: "🌫️" },
      51: { label: "Light Drizzle", icon: "🌦️" },
      53: { label: "Drizzle", icon: "🌦️" },
      55: { label: "Heavy Drizzle", icon: "🌧️" },
      56: { label: "Freezing Drizzle", icon: "🌧️" },
      57: { label: "Heavy Freezing Drizzle", icon: "🌧️" },
      61: { label: "Light Rain", icon: "🌦️" },
      63: { label: "Rain", icon: "🌧️" },
      65: { label: "Heavy Rain", icon: "🌧️" },
      66: { label: "Freezing Rain", icon: "🌨️" },
      67: { label: "Heavy Freezing Rain", icon: "🌨️" },
      71: { label: "Light Snow", icon: "🌨️" },
      73: { label: "Snow", icon: "❄️" },
      75: { label: "Heavy Snow", icon: "❄️" },
      77: { label: "Snow Grains", icon: "🌨️" },
      80: { label: "Rain Showers", icon: "🌦️" },
      81: { label: "Moderate Showers", icon: "🌧️" },
      82: { label: "Heavy Showers", icon: "⛈️" },
      85: { label: "Snow Showers", icon: "🌨️" },
      86: { label: "Heavy Snow Showers", icon: "❄️" },
      95: { label: "Thunderstorm", icon: "⛈️" },
      96: { label: "T-Storm w/ Hail", icon: "⛈️" },
      99: { label: "Severe T-Storm", icon: "⛈️" }
    };
    return mapCodes[code] || { label: "Cloudy", icon: "☁️" };
  }

  function escapeHtml(str) {
    if (!str) return "";
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  }

  function formatTime12h(date) {
    if (!(date instanceof Date) || isNaN(date)) return "--:--";
    const cfg = getSettings();
    return date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit", hour12: !cfg.use24h });
  }

  function formatHourLabel(isoString) {
    const d = new Date(isoString);
    if (isNaN(d)) return "--";
    const cfg = getSettings();
    if (cfg.use24h) {
      return `${String(d.getHours()).padStart(2, "0")}:00`;
    }
    return d.toLocaleTimeString([], { hour: "numeric", hour12: true });
  }

  function formatDayLabel(isoDate, index) {
    if (index === 0) return "Today";
    const d = new Date(`${isoDate}T12:00:00`);
    if (isNaN(d)) return isoDate;
    return d.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" });
  }

  function formatAlertTime(isoStr) {
    if (!isoStr) return "";
    const d = new Date(isoStr);
    if (isNaN(d)) return "";
    return d.toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" });
  }

  /********************************************************************************
   * Leaflet Map Initialization & Basemap Management
   ********************************************************************************/
  function setMapStatus(message) {
    if (!els.mapStatus) return;
    if (message) {
      els.mapStatus.textContent = message;
      els.mapStatus.style.display = "block";
    } else {
      els.mapStatus.style.display = "none";
    }
  }

  function updateLocationLabels() {
    const cfg = getSettings();
    if (els.modalTitle) {
      els.modalTitle.textContent = `${cfg.locationName} — Weather Radar & Forecast`;
    }
    if (els.recenterBtn) {
      const shortCity = cfg.locationName.split(",")[0].trim() || "Home";
      els.recenterBtn.textContent = `⌖ ${shortCity}`;
      els.recenterBtn.title = `Recenter map on ${cfg.locationName}`;
    }
  }

  function initMapIfNeeded() {
    if (map) return true;
    if (typeof window.L === "undefined") {
      setMapStatus("Map library unavailable (check internet connection).");
      return false;
    }

    const cfg = getSettings();
    map = window.L.map(els.mapContainer, {
      center: [cfg.lat, cfg.lon],
      zoom: DEFAULT_ZOOM,
      minZoom: 4,
      maxZoom: 12,
      zoomControl: true,
      attributionControl: true
    });

    setBasemap(activeBasemapKey);

    const homeIcon = window.L.divIcon({
      className: "radar-home-marker-wrapper",
      html: `<div class="radar-home-marker"><span class="radar-home-pulse"></span><span class="radar-home-dot"></span></div>`,
      iconSize: [22, 22],
      iconAnchor: [11, 11]
    });

    homeMarker = window.L.marker([cfg.lat, cfg.lon], { icon: homeIcon })
      .addTo(map)
      .bindPopup(`<strong>${escapeHtml(cfg.locationName)}</strong><br>Home Station`);

    return true;
  }

  function setBasemap(key) {
    if (!map || !BASEMAPS[key]) return;
    activeBasemapKey = key;

    if (basemapLayer) {
      map.removeLayer(basemapLayer);
      basemapLayer = null;
    }
    if (labelsLayer) {
      map.removeLayer(labelsLayer);
      labelsLayer = null;
    }

    const cfg = BASEMAPS[key];
    basemapLayer = window.L.tileLayer(cfg.url, {
      attribution: cfg.attribution,
      maxZoom: 16
    });
    basemapLayer.addTo(map);
    basemapLayer.bringToBack();

    if (cfg.labelsUrl) {
      labelsLayer = window.L.tileLayer(cfg.labelsUrl, {
        maxZoom: 16,
        zIndex: 15,
        opacity: 0.9,
        pane: "overlayPane"
      });
      labelsLayer.addTo(map);
    }

    els.basemapButtons.forEach(btn => {
      btn.classList.toggle("active", btn.dataset.basemap === key);
    });
  }

  function recenterMap() {
    if (!map) return;
    const cfg = getSettings();
    map.flyTo([cfg.lat, cfg.lon], DEFAULT_ZOOM, { duration: 0.6 });
  }

  /********************************************************************************
   * RainViewer Radar Frames & Playback Engine
   ********************************************************************************/
  function clearRadarLayers() {
    stopAnimation();
    if (map) {
      radarFrames.forEach(f => {
        if (f.layer && map.hasLayer(f.layer)) {
          map.removeLayer(f.layer);
        }
      });
    }
    radarFrames = [];
  }

  async function fetchRadarFrames() {
    if (!initMapIfNeeded()) return;

    setMapStatus("Loading live radar frames...");
    try {
      const res = await fetch(RAINVIEWER_API_URL);
      if (!res.ok) throw new Error(`RainViewer HTTP ${res.status}`);
      const data = await res.json();

      const host = data.host || "https://tilecache.rainviewer.com";
      const past = (data.radar && Array.isArray(data.radar.past)) ? data.radar.past : [];
      const nowcast = (data.radar && Array.isArray(data.radar.nowcast)) ? data.radar.nowcast : [];

      const combined = [
        ...past.map(f => ({ time: f.time, path: f.path, host, isNowcast: false })),
        ...nowcast.map(f => ({ time: f.time, path: f.path, host, isNowcast: true }))
      ];

      if (combined.length === 0) {
        setMapStatus("No radar frames available right now.");
        return;
      }

      clearRadarLayers();

      // Color scheme 6 = NEXRAD Level III, smooth=1, snow=1
      radarFrames = combined.map(frame => {
        const tileUrl = `${frame.host}${frame.path}/256/{z}/{x}/{y}/6/1_1.png`;
        const layer = window.L.tileLayer(tileUrl, {
          tileSize: 256,
          opacity: 0,
          zIndex: 10,
          maxNativeZoom: 7,
          maxZoom: 12,
          attribution: "&copy; RainViewer"
        });
        return { ...frame, layer };
      });

      // Default to the latest observed (past) frame
      const latestPastIndex = Math.max(0, past.length - 1);
      els.timelineSlider.min = "0";
      els.timelineSlider.max = String(radarFrames.length - 1);

      showFrame(latestPastIndex);
      setMapStatus("");

      if (els.statusText) {
        els.statusText.textContent = `LIVE • ${formatTime12h(new Date())}`;
      }

      // Start smooth animation automatically when modal is open
      if (isModalOpen) {
        startAnimation();
      }
    } catch (err) {
      console.error("WeatherRadar: RainViewer fetch failed:", err);
      setMapStatus("Unable to load live radar frames. Click ↻ to retry.");
    }
  }

  function showFrame(index) {
    if (!map || radarFrames.length === 0) return;

    const clamped = ((index % radarFrames.length) + radarFrames.length) % radarFrames.length;
    currentFrameIndex = clamped;

    radarFrames.forEach((frame, idx) => {
      if (idx === clamped) {
        if (!map.hasLayer(frame.layer)) {
          frame.layer.addTo(map);
        }
        frame.layer.setOpacity(radarOpacity);
      } else if (map.hasLayer(frame.layer)) {
        frame.layer.setOpacity(0);
      }
    });

    // Preload next frame silently at opacity 0 for flicker-free animation
    const nextIdx = (clamped + 1) % radarFrames.length;
    const nextFrame = radarFrames[nextIdx];
    if (nextFrame && !map.hasLayer(nextFrame.layer)) {
      nextFrame.layer.setOpacity(0);
      nextFrame.layer.addTo(map);
    }

    const active = radarFrames[clamped];
    if (els.timelineSlider) {
      els.timelineSlider.value = String(clamped);
    }
    if (els.frameTime) {
      els.frameTime.textContent = formatTime12h(new Date(active.time * 1000));
    }
    if (els.frameBadge) {
      const isLastPast = !active.isNowcast && (clamped === radarFrames.length - 1 || radarFrames[clamped + 1].isNowcast);
      if (active.isNowcast) {
        els.frameBadge.textContent = "FORECAST";
        els.frameBadge.className = "radar-frame-badge forecast";
      } else if (isLastPast) {
        els.frameBadge.textContent = "LATEST";
        els.frameBadge.className = "radar-frame-badge latest";
      } else {
        els.frameBadge.textContent = "PAST";
        els.frameBadge.className = "radar-frame-badge past";
      }
    }
  }

  function scheduleNextFrame() {
    if (!isPlaying || radarFrames.length <= 1) return;
    const active = radarFrames[currentFrameIndex];
    const isPauseFrame =
      currentFrameIndex === radarFrames.length - 1 ||
      (!active.isNowcast && radarFrames[currentFrameIndex + 1] && radarFrames[currentFrameIndex + 1].isNowcast);

    const delay = isPauseFrame ? LATEST_FRAME_PAUSE_MS : FRAME_DELAY_MS;
    animationTimer = setTimeout(() => {
      if (!isPlaying) return;
      showFrame(currentFrameIndex + 1);
      scheduleNextFrame();
    }, delay);
  }

  function startAnimation() {
    if (radarFrames.length <= 1) return;
    stopAnimation();
    isPlaying = true;
    if (els.playBtn) {
      els.playBtn.textContent = "⏸";
      els.playBtn.setAttribute("aria-label", "Pause radar animation");
    }
    scheduleNextFrame();
  }

  function stopAnimation() {
    isPlaying = false;
    if (animationTimer) {
      clearTimeout(animationTimer);
      animationTimer = null;
    }
    if (els.playBtn) {
      els.playBtn.textContent = "▶";
      els.playBtn.setAttribute("aria-label", "Play radar animation");
    }
  }

  function toggleAnimation() {
    if (isPlaying) {
      stopAnimation();
    } else {
      startAnimation();
    }
  }

  /********************************************************************************
   * Open-Meteo Forecast (Current + Next 12 Hours + 5-Day)
   ********************************************************************************/
  async function fetchForecast() {
    try {
      const cfg = getSettings();
      const res = await fetch(buildOpenMeteoUrl(cfg));
      if (!res.ok) throw new Error(`Open-Meteo HTTP ${res.status}`);
      const data = await res.json();
      lastForecastData = data;
      renderForecast(data);
    } catch (err) {
      console.error("WeatherRadar: Open-Meteo fetch failed:", err);
      if (els.hourlyStrip) {
        els.hourlyStrip.innerHTML = `<div class="radar-loading-placeholder">Forecast unavailable. Click ↻ to retry.</div>`;
      }
      if (els.dailyList) {
        els.dailyList.innerHTML = `<div class="radar-loading-placeholder">5-day forecast unavailable.</div>`;
      }
    }
  }

  function renderForecast(data) {
    if (!data) return;

    const cfg = getSettings();

    // 1. Current Conditions
    const cur = data.current || {};
    const daily = data.daily || {};
    const curWmo = describeWmoCode(cur.weather_code, cur.is_day);

    if (els.currentIcon) els.currentIcon.textContent = curWmo.icon;
    if (els.currentTemp && typeof cur.temperature_2m === "number") {
      els.currentTemp.textContent = `${Math.round(cur.temperature_2m)}${cfg.tempUnit}`;
    }
    if (els.currentDesc) els.currentDesc.textContent = curWmo.label;
    if (els.metricFeels && typeof cur.apparent_temperature === "number") {
      els.metricFeels.textContent = `${Math.round(cur.apparent_temperature)}${cfg.tempUnit}`;
    }
    if (els.metricHumidity && typeof cur.relative_humidity_2m === "number") {
      els.metricHumidity.textContent = `${Math.round(cur.relative_humidity_2m)}%`;
    }
    if (els.metricWind && typeof cur.wind_speed_10m === "number") {
      const speed = Math.round(cur.wind_speed_10m);
      const gusts = typeof cur.wind_gusts_10m === "number" ? Math.round(cur.wind_gusts_10m) : null;
      els.metricWind.textContent = gusts && gusts > speed + 3
        ? `${speed} / ${gusts} ${cfg.windUnit}`
        : `${speed} ${cfg.windUnit}`;
    }
    if (els.metricPressure && typeof cur.surface_pressure === "number") {
      if (cfg.isMetric) {
        els.metricPressure.textContent = `${Math.round(cur.surface_pressure)} hPa`;
      } else {
        const inHg = (cur.surface_pressure * 0.02953).toFixed(2);
        els.metricPressure.textContent = `${inHg} inHg`;
      }
    }
    if (els.metricUv && Array.isArray(daily.uv_index_max) && typeof daily.uv_index_max[0] === "number") {
      const uv = daily.uv_index_max[0];
      els.metricUv.textContent = `${uv.toFixed(1)} max`;
    }
    if (els.metricPrecip && typeof cur.precipitation === "number") {
      els.metricPrecip.textContent = `${cur.precipitation.toFixed(cfg.isMetric ? 1 : 2)} ${cfg.precipUnit}`;
    }
    if (els.forecastUpdated) {
      els.forecastUpdated.textContent = `Updated ${formatTime12h(new Date())}`;
    }

    // Update home marker popup with live conditions
    if (homeMarker && typeof cur.temperature_2m === "number") {
      homeMarker.setPopupContent(
        `<strong>${escapeHtml(cfg.locationName)}</strong><br>${curWmo.icon} ${Math.round(cur.temperature_2m)}${cfg.tempUnit} &bull; ${escapeHtml(curWmo.label)}`
      );
    }

    // 2. Next 12 Hours
    const hourly = data.hourly;
    if (els.hourlyStrip && hourly && Array.isArray(hourly.time)) {
      const nowMs = Date.now();
      let startIdx = hourly.time.findIndex(t => new Date(t).getTime() >= nowMs - 30 * 60 * 1000);
      if (startIdx < 0) startIdx = 0;

      const items = [];
      for (let i = startIdx; i < Math.min(startIdx + 12, hourly.time.length); i++) {
        const wmo = describeWmoCode(hourly.weather_code[i], hourly.is_day ? hourly.is_day[i] : 1);
        const temp = Math.round(hourly.temperature_2m[i]);
        const pop = hourly.precipitation_probability ? hourly.precipitation_probability[i] : 0;
        const label = i === startIdx ? "Now" : formatHourLabel(hourly.time[i]);

        items.push(`
          <div class="radar-hour-item${i === startIdx ? " is-now" : ""}">
            <span class="radar-hour-time">${escapeHtml(label)}</span>
            <span class="radar-hour-icon" title="${escapeHtml(wmo.label)}">${wmo.icon}</span>
            <span class="radar-hour-temp">${temp}°</span>
            <span class="radar-hour-pop${pop >= 30 ? " has-precip" : ""}">💧${pop}%</span>
          </div>
        `);
      }
      els.hourlyStrip.innerHTML = items.join("");
    }

    // 3. 5-Day Forecast with proportional min-max temperature bar
    if (els.dailyList && daily && Array.isArray(daily.time)) {
      const mins = daily.temperature_2m_min || [];
      const maxs = daily.temperature_2m_max || [];
      const globalMin = Math.min(...mins);
      const globalMax = Math.max(...maxs);
      const span = Math.max(1, globalMax - globalMin);

      const rows = daily.time.map((dayStr, idx) => {
        const wmo = describeWmoCode(daily.weather_code[idx], 1);
        const low = Math.round(mins[idx]);
        const high = Math.round(maxs[idx]);
        const pop = daily.precipitation_probability_max ? daily.precipitation_probability_max[idx] : 0;
        const leftPct = ((mins[idx] - globalMin) / span) * 100;
        const widthPct = Math.max(10, ((maxs[idx] - mins[idx]) / span) * 100);

        return `
          <div class="radar-day-row">
            <div class="radar-day-name">${escapeHtml(formatDayLabel(dayStr, idx))}</div>
            <div class="radar-day-cond" title="${escapeHtml(wmo.label)}">
              <span class="radar-day-icon">${wmo.icon}</span>
              <span class="radar-day-pop${pop >= 30 ? " has-precip" : ""}">${pop > 0 ? `💧${pop}%` : ""}</span>
            </div>
            <div class="radar-day-temps">
              <span class="radar-day-low">${low}°</span>
              <div class="radar-temp-bar-track" aria-hidden="true">
                <div class="radar-temp-bar-fill" style="left: ${leftPct.toFixed(1)}%; width: ${widthPct.toFixed(1)}%;"></div>
              </div>
              <span class="radar-day-high">${high}°</span>
            </div>
          </div>
        `;
      });

      els.dailyList.innerHTML = rows.join("");
    }
  }

  /********************************************************************************
   * National Weather Service (NWS) Live Alerts
   ********************************************************************************/
  function getAlertSeverityClass(severity) {
    const s = (severity || "").toLowerCase();
    if (s === "extreme" || s === "severe") return "severity-severe";
    if (s === "moderate") return "severity-moderate";
    return "severity-minor";
  }

  async function fetchNwsAlerts() {
    try {
      const cfg = getSettings();
      const res = await fetch(buildNwsAlertsUrl(cfg), {
        headers: { Accept: "application/geo+json" }
      });
      if (!res.ok) {
        // Non-US coordinates return 404/400 from NWS; clear any stale alerts cleanly
        activeAlerts = [];
        renderAlertIndicators();
        renderAlertsBanner();
        return;
      }
      const data = await res.json();
      activeAlerts = Array.isArray(data.features) ? data.features : [];
      renderAlertIndicators();
      renderAlertsBanner();
    } catch (err) {
      console.warn("WeatherRadar: NWS alerts check skipped/failed:", err);
    }
  }

  function renderAlertIndicators() {
    const count = activeAlerts.length;
    if (els.navAlertDot) {
      els.navAlertDot.style.display = count > 0 ? "inline-block" : "none";
    }
    if (els.widgetAlertPill) {
      if (count > 0) {
        const topEvent = activeAlerts[0].properties && activeAlerts[0].properties.event
          ? activeAlerts[0].properties.event
          : "Weather Alert";
        const extra = count > 1 ? ` (+${count - 1} more)` : "";
        const sevClass = getAlertSeverityClass(activeAlerts[0].properties && activeAlerts[0].properties.severity);
        els.widgetAlertPill.className = `weather-alert-pill ${sevClass}`;
        els.widgetAlertPill.innerHTML = `<span class="alert-pill-dot" aria-hidden="true"></span><span>⚠ ${escapeHtml(topEvent)}${escapeHtml(extra)}</span>`;
        els.widgetAlertPill.style.display = "inline-flex";
      } else {
        els.widgetAlertPill.style.display = "none";
      }
    }
  }

  function renderAlertsBanner() {
    if (!els.alertsBanner) return;
    if (activeAlerts.length === 0) {
      els.alertsBanner.style.display = "none";
      els.alertsBanner.innerHTML = "";
      return;
    }

    const html = activeAlerts.map((feature, idx) => {
      const p = feature.properties || {};
      const sevClass = getAlertSeverityClass(p.severity);
      const event = p.event || "Weather Advisory";
      const headline = p.headline || "";
      const expires = p.expires ? `Until ${formatAlertTime(p.expires)}` : "";
      const desc = (p.description || "").trim();
      const instruction = (p.instruction || "").trim();

      return `
        <details class="nws-alert-item ${sevClass}"${idx === 0 ? "" : ""}>
          <summary class="nws-alert-summary">
            <span class="nws-alert-badge">⚠ ${escapeHtml(event)}</span>
            <span class="nws-alert-headline">${escapeHtml(headline || expires)}</span>
            ${expires ? `<span class="nws-alert-expires">${escapeHtml(expires)}</span>` : ""}
          </summary>
          <div class="nws-alert-details">
            ${desc ? `<p class="nws-alert-desc">${escapeHtml(desc)}</p>` : ""}
            ${instruction ? `<p class="nws-alert-instruction"><strong>Recommended Action:</strong> ${escapeHtml(instruction)}</p>` : ""}
          </div>
        </details>
      `;
    }).join("");

    els.alertsBanner.innerHTML = html;
    els.alertsBanner.style.display = "flex";
  }

  /********************************************************************************
   * Modal Lifecycle (Open / Close / Refresh)
   ********************************************************************************/
  function refreshAllData() {
    if (els.refreshBtn) {
      els.refreshBtn.classList.add("is-spinning");
      setTimeout(() => els.refreshBtn.classList.remove("is-spinning"), 700);
    }
    fetchRadarFrames();
    fetchForecast();
    fetchNwsAlerts();
  }

  function openModal() {
    if (!els.overlay) return;
    isModalOpen = true;
    els.overlay.classList.add("modal-open");
    els.overlay.setAttribute("aria-hidden", "false");

    // Initialize Leaflet after the modal becomes visible so container dimensions are accurate
    requestAnimationFrame(() => {
      if (initMapIfNeeded()) {
        map.invalidateSize();
        if (radarFrames.length === 0) {
          fetchRadarFrames();
        } else {
          showFrame(currentFrameIndex);
          startAnimation();
        }
      }
    });

    if (!lastForecastData) {
      fetchForecast();
    } else {
      renderForecast(lastForecastData);
    }
    fetchNwsAlerts();

    if (modalRefreshTimer) clearInterval(modalRefreshTimer);
    modalRefreshTimer = setInterval(() => {
      if (isModalOpen) {
        fetchRadarFrames();
        fetchForecast();
        fetchNwsAlerts();
      }
    }, MODAL_REFRESH_MS);
  }

  function closeModal() {
    if (!els.overlay) return;
    isModalOpen = false;
    stopAnimation();
    els.overlay.classList.remove("modal-open");
    els.overlay.setAttribute("aria-hidden", "true");

    if (modalRefreshTimer) {
      clearInterval(modalRefreshTimer);
      modalRefreshTimer = null;
    }
  }

  /********************************************************************************
   * Initialization & Event Binding
   ********************************************************************************/
  function init() {
    els = {
      openNavBtn: document.getElementById("open-weather-radar-btn"),
      navAlertDot: document.getElementById("nav-radar-alert-dot"),
      weatherWidget: document.getElementById("weather-widget"),
      widgetAlertPill: document.getElementById("weather-alert-pill"),
      overlay: document.getElementById("weather-radar-modal-overlay"),
      modalTitle: document.getElementById("weather-radar-title"),
      closeBtn: document.getElementById("close-weather-radar-modal"),
      refreshBtn: document.getElementById("radar-refresh-btn"),
      statusText: document.getElementById("radar-status-text"),
      alertsBanner: document.getElementById("weather-alerts-banner"),
      mapContainer: document.getElementById("weather-radar-map"),
      mapStatus: document.getElementById("radar-map-status"),
      basemapButtons: Array.from(document.querySelectorAll(".radar-basemap-btn")),
      recenterBtn: document.getElementById("radar-recenter-btn"),
      playBtn: document.getElementById("radar-play-btn"),
      stepBackBtn: document.getElementById("radar-step-back-btn"),
      stepFwdBtn: document.getElementById("radar-step-fwd-btn"),
      timelineSlider: document.getElementById("radar-timeline-slider"),
      frameBadge: document.getElementById("radar-frame-badge"),
      frameTime: document.getElementById("radar-frame-time"),
      opacitySlider: document.getElementById("radar-opacity-slider"),
      currentIcon: document.getElementById("radar-current-icon"),
      currentTemp: document.getElementById("radar-current-temp"),
      currentDesc: document.getElementById("radar-current-desc"),
      metricFeels: document.getElementById("radar-metric-feels"),
      metricHumidity: document.getElementById("radar-metric-humidity"),
      metricWind: document.getElementById("radar-metric-wind"),
      metricPressure: document.getElementById("radar-metric-pressure"),
      metricUv: document.getElementById("radar-metric-uv"),
      metricPrecip: document.getElementById("radar-metric-precip"),
      forecastUpdated: document.getElementById("forecast-updated-time"),
      hourlyStrip: document.getElementById("radar-hourly-strip"),
      dailyList: document.getElementById("radar-daily-list")
    };

    if (!els.overlay) return;

    // Dual entry points: Navbar button & clickable main weather widget
    if (els.openNavBtn) {
      els.openNavBtn.addEventListener("click", openModal);
    }
    if (els.weatherWidget) {
      els.weatherWidget.addEventListener("click", openModal);
      els.weatherWidget.addEventListener("keydown", e => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          openModal();
        }
      });
    }

    // Close controls
    if (els.closeBtn) {
      els.closeBtn.addEventListener("click", closeModal);
    }
    els.overlay.addEventListener("click", e => {
      if (e.target === els.overlay) closeModal();
    });
    document.addEventListener("keydown", e => {
      if (e.key === "Escape" && isModalOpen) {
        closeModal();
      }
    });

    // Header refresh
    if (els.refreshBtn) {
      els.refreshBtn.addEventListener("click", refreshAllData);
    }

    // Map controls
    els.basemapButtons.forEach(btn => {
      btn.addEventListener("click", () => setBasemap(btn.dataset.basemap));
    });
    if (els.recenterBtn) {
      els.recenterBtn.addEventListener("click", recenterMap);
    }

    // Playback controls
    if (els.playBtn) {
      els.playBtn.addEventListener("click", toggleAnimation);
    }
    if (els.stepBackBtn) {
      els.stepBackBtn.addEventListener("click", () => {
        stopAnimation();
        showFrame(currentFrameIndex - 1);
      });
    }
    if (els.stepFwdBtn) {
      els.stepFwdBtn.addEventListener("click", () => {
        stopAnimation();
        showFrame(currentFrameIndex + 1);
      });
    }
    if (els.timelineSlider) {
      els.timelineSlider.addEventListener("input", e => {
        stopAnimation();
        showFrame(parseInt(e.target.value, 10));
      });
    }
    if (els.opacitySlider) {
      els.opacitySlider.addEventListener("input", e => {
        radarOpacity = Math.max(0.2, Math.min(1, parseInt(e.target.value, 10) / 100));
        if (radarFrames[currentFrameIndex] && map && map.hasLayer(radarFrames[currentFrameIndex].layer)) {
          radarFrames[currentFrameIndex].layer.setOpacity(radarOpacity);
        }
      });
    }

    // Sync title/recenter label with saved location & react to live settings updates
    updateLocationLabels();
    window.addEventListener("webclock:settings-changed", () => {
      const cfg = getSettings();
      updateLocationLabels();
      if (homeMarker) {
        homeMarker.setLatLng([cfg.lat, cfg.lon]);
      }
      if (map) {
        map.setView([cfg.lat, cfg.lon], DEFAULT_ZOOM);
      }
      lastForecastData = null;
      fetchNwsAlerts();
      if (isModalOpen) {
        fetchForecast();
        if (radarFrames.length > 0) showFrame(currentFrameIndex);
      }
    });

    // Background NWS alerts polling so alert badges show on the dashboard automatically
    fetchNwsAlerts();
    setInterval(fetchNwsAlerts, ALERTS_POLL_MS);

    // Expose lightweight public API
    window.WeatherRadar = {
      open: openModal,
      close: closeModal,
      refresh: refreshAllData
    };
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
