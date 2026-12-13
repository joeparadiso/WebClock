/********************************************************************************
 * weather.js -- March 2025 -- Joe Paradiso (Refactored & Optimized)
 * DETAILS:
 *  Fetches current weather data from OpenWeatherMap API for Dedham, MA and
 *  updates the weather widget with temperature, feels-like temp, sky conditions,
 *  and wind speed.
 ********************************************************************************/

(function () {
  const API_KEY = "c8308404d372dac83d64419d50deccee";
  const DEFAULT_LAT = 42.228205;
  const DEFAULT_LON = -71.174505;

  function getConfig() {
    const s = window.WebClockSettings ? window.WebClockSettings.get() : null;
    const isMetric = s && s.units === "metric";
    return {
      lat: s && Number.isFinite(s.latitude) ? s.latitude : DEFAULT_LAT,
      lon: s && Number.isFinite(s.longitude) ? s.longitude : DEFAULT_LON,
      units: isMetric ? "metric" : "imperial",
      tempUnit: isMetric ? "°C" : "°F",
      windUnit: isMetric ? "km/h" : "mph",
      isMetric
    };
  }

  /********************************************************************************
   * Determines the current period of the day based on the hour
   ********************************************************************************/
  function getPeriodOfDay() {
    const hour = new Date().getHours();
    if (hour >= 0 && hour < 12) return "Morning";
    if (hour >= 12 && hour < 16) return "Afternoon";
    if (hour >= 16 && hour < 19) return "Evening";
    return "Night";
  }

  /********************************************************************************
   * Fetches weather data and updates the widget elements
   ********************************************************************************/
  async function fetchWeather() {
    const tempEl = document.getElementById("current-temp");
    const feelsEl = document.getElementById("feels-like");
    const highLowEl = document.getElementById("high-low-temp");
    const skyEl = document.getElementById("sky-condition");
    const windEl = document.getElementById("wind-speed");

    const cfg = getConfig();
    const apiUrl = `https://api.openweathermap.org/data/2.5/weather?lat=${cfg.lat}&lon=${cfg.lon}&units=${cfg.units}&appid=${API_KEY}`;

    try {
      const response = await fetch(apiUrl);
      if (!response.ok) {
        throw new Error(`Weather API returned status ${response.status}`);
      }

      const data = await response.json();
      const period = getPeriodOfDay();

      if (tempEl && data.main && typeof data.main.temp !== "undefined") {
        tempEl.innerHTML = `<span class="weather-label">Temperature:</span><br>${Math.round(data.main.temp)}${cfg.tempUnit}`;
      }

      if (feelsEl && data.main && typeof data.main.feels_like !== "undefined") {
        feelsEl.innerHTML = `<span class="weather-label">Feels Like:</span><br>${Math.round(data.main.feels_like)}${cfg.tempUnit}`;
      }

      if (highLowEl && data.main) {
        const high = Math.round(data.main.temp_max);
        const low = Math.round(data.main.temp_min);
        highLowEl.innerHTML = `<span class="weather-label">${period}&nbsp;Temps:</span><br>${high}${cfg.tempUnit}&nbsp;/&nbsp;${low}${cfg.tempUnit}`;
      }

      if (skyEl && data.weather && data.weather[0]) {
        const description = data.weather[0].description;
        const capitalizedDesc = description.charAt(0).toUpperCase() + description.slice(1);
        skyEl.innerHTML = `<span class="weather-label">Conditions:</span><br>${capitalizedDesc}`;
      }

      if (windEl && data.wind && typeof data.wind.speed !== "undefined") {
        // OpenWeatherMap returns mph for imperial and m/s for metric (convert m/s -> km/h)
        const speedVal = cfg.isMetric ? Math.round(data.wind.speed * 3.6) : Math.round(data.wind.speed);
        windEl.innerHTML = `<span class="weather-label">Wind:</span><br>${speedVal}&nbsp;${cfg.windUnit}`;
      }
    } catch (error) {
      console.error("Error fetching weather data:", error);
      if (tempEl) tempEl.innerHTML = `<span class="weather-label">Weather:</span><br>Unavailable`;
    }
  }

  // Initialize weather on DOM ready, then refresh every 60 seconds and on settings change
  function init() {
    fetchWeather();
    setInterval(fetchWeather, 60000);
    window.addEventListener("webclock:settings-changed", fetchWeather);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();

