/********************************************************************************
 * sunTimes.js -- March 2025 -- Joe Paradiso (Refactored & Optimized)
 * DETAILS:
 *  Fetches astronomical data (sunrise and sunset) for Dedham, MA from the
 *  sunrisesunset.io API using UNIX timestamps, formats the times to 12-hour
 *  HH:MM display, and updates the dashboard.
 ********************************************************************************/

(function () {
  // Default coordinates for Dedham, MA (overridden dynamically by WebClockSettings)
  const DEFAULT_LAT = 42.228205;
  const DEFAULT_LON = -71.174505;

  function getConfig() {
    const s = window.WebClockSettings ? window.WebClockSettings.get() : null;
    return {
      lat: s && Number.isFinite(s.latitude) ? s.latitude : DEFAULT_LAT,
      lon: s && Number.isFinite(s.longitude) ? s.longitude : DEFAULT_LON,
      use24h: s ? s.clockFormat === "24h" : false
    };
  }

  /********************************************************************************
   * Converts a UNIX timestamp into a 12-hour or 24-hour "HH:MM" padded string
   ********************************************************************************/
  function formatUnixTime(unixTimestamp, use24h) {
    if (!unixTimestamp) return "--:--";
    const date = new Date(unixTimestamp * 1000);
    const hours = use24h ? date.getHours() : (date.getHours() % 12 || 12);
    const hoursStr = String(hours).padStart(2, "0");
    const minutesStr = String(date.getMinutes()).padStart(2, "0");
    return `${hoursStr}:${minutesStr}`;
  }

  /********************************************************************************
   * Fetches sunrise/sunset data and updates the corresponding DOM elements
   ********************************************************************************/
  async function fetchSunTimes() {
    const sunriseEl = document.getElementById("sunrise");
    const sunsetEl = document.getElementById("sunset");
    const cfg = getConfig();
    const apiUrl = `https://api.sunrisesunset.io/json?lat=${cfg.lat}&lng=${cfg.lon}&time_format=unix`;

    try {
      const response = await fetch(apiUrl);
      if (!response.ok) {
        throw new Error(`Sun API returned status ${response.status}`);
      }

      const data = await response.json();
      if (data && data.results) {
        if (sunriseEl) sunriseEl.textContent = formatUnixTime(data.results.sunrise, cfg.use24h);
        if (sunsetEl) sunsetEl.textContent = formatUnixTime(data.results.sunset, cfg.use24h);
      }
    } catch (error) {
      console.error("Error fetching sun times:", error);
      if (sunriseEl && sunriseEl.textContent === "--:--") sunriseEl.textContent = "N/A";
      if (sunsetEl && sunsetEl.textContent === "--:--") sunsetEl.textContent = "N/A";
    }
  }

  // Initialize on DOM ready, then refresh hourly and on settings updates
  function init() {
    fetchSunTimes();
    setInterval(fetchSunTimes, 3600000);
    window.addEventListener("webclock:settings-changed", fetchSunTimes);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();

