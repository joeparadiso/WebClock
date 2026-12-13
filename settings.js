/********************************************************************************
 * settings.js -- WebClock Settings, Navbar Widgets Dropdown, Keyboard Shortcuts
 *                & JSON Backup/Restore Manager
 * DETAILS:
 *  - Centralizes user preferences in localStorage (`webclock_settings_v1`):
 *    location (name, lat, lon), 12h/24h clock format, °F/°C units, main clock
 *    section visibility toggles, and keyboard shortcut toggle.
 *  - Exposes `window.WebClockSettings` and dispatches `webclock:settings-changed`
 *    so clock, weather, sun times, and weather radar update live without reload.
 *  - Manages the grouped `＋ Widgets` navbar dropdown and global keyboard
 *    shortcuts (F, R, M, T, S, A, L, `,`, Esc).
 *  - Provides one-click JSON Backup Export and Import for all WebClock
 *    localStorage state (themes, To-Dos, timers, alarms, positions, settings).
 ********************************************************************************/

(function () {
  "use strict";

  const STORAGE_KEY = "webclock_settings_v1";
  const GEOCODE_API_URL = "https://geocoding-api.open-meteo.com/v1/search";

  const DEFAULT_SETTINGS = Object.freeze({
    locationName: "Dedham, MA",
    latitude: 42.228205,
    longitude: -71.174505,
    clockFormat: "12h",      // "12h" | "24h"
    units: "imperial",       // "imperial" | "metric"
    showTransit: true,
    showWeather: true,
    showSunTimes: true,
    shortcutsEnabled: true
  });

  function loadSettings() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return { ...DEFAULT_SETTINGS };
      const parsed = JSON.parse(raw);
      return {
        ...DEFAULT_SETTINGS,
        ...parsed,
        latitude: Number.isFinite(Number(parsed.latitude)) ? Number(parsed.latitude) : DEFAULT_SETTINGS.latitude,
        longitude: Number.isFinite(Number(parsed.longitude)) ? Number(parsed.longitude) : DEFAULT_SETTINGS.longitude,
        clockFormat: parsed.clockFormat === "24h" ? "24h" : "12h",
        units: parsed.units === "metric" ? "metric" : "imperial"
      };
    } catch (e) {
      console.warn("WebClockSettings: Failed to load settings, using defaults.", e);
      return { ...DEFAULT_SETTINGS };
    }
  }

  let currentSettings = loadSettings();

  function saveSettings(nextSettings) {
    currentSettings = {
      ...DEFAULT_SETTINGS,
      ...currentSettings,
      ...nextSettings
    };
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(currentSettings));
    } catch (e) {
      console.warn("WebClockSettings: Failed to persist settings.", e);
    }
    applyBodyVisibilityClasses();
    window.dispatchEvent(new CustomEvent("webclock:settings-changed", { detail: { ...currentSettings } }));
    return { ...currentSettings };
  }

  function applyBodyVisibilityClasses() {
    if (!document.body) return;
    document.body.classList.toggle("hide-transit-widget", !currentSettings.showTransit);
    document.body.classList.toggle("hide-weather-widget", !currentSettings.showWeather);
    document.body.classList.toggle("hide-sun-times", !currentSettings.showSunTimes);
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

  // Expose API immediately so deferred scripts loaded after settings.js can read it
  window.WebClockSettings = {
    defaults: { ...DEFAULT_SETTINGS },
    get: () => ({ ...currentSettings }),
    update: saveSettings,
    open: () => openSettingsModal(),
    close: () => closeSettingsModal()
  };

  // DOM state
  let els = {};
  let draftClockFormat = currentSettings.clockFormat;
  let draftUnits = currentSettings.units;
  let isSettingsOpen = false;

  /********************************************************************************
   * Settings Modal Lifecycle
   ********************************************************************************/
  function populateSettingsForm() {
    const s = currentSettings;
    draftClockFormat = s.clockFormat;
    draftUnits = s.units;

    if (els.locationName) els.locationName.value = s.locationName;
    if (els.latitude) els.latitude.value = s.latitude;
    if (els.longitude) els.longitude.value = s.longitude;
    if (els.showTransit) els.showTransit.checked = !!s.showTransit;
    if (els.showWeather) els.showWeather.checked = !!s.showWeather;
    if (els.showSunTimes) els.showSunTimes.checked = !!s.showSunTimes;
    if (els.shortcutsEnabled) els.shortcutsEnabled.checked = !!s.shortcutsEnabled;

    syncSegmentedButtons();
    if (els.locationResults) {
      els.locationResults.style.display = "none";
      els.locationResults.innerHTML = "";
    }
    if (els.saveStatus) els.saveStatus.textContent = "";
    if (els.backupStatus) els.backupStatus.style.display = "none";
  }

  function syncSegmentedButtons() {
    els.segButtons.forEach(btn => {
      const setting = btn.dataset.setting;
      const val = btn.dataset.value;
      const activeVal = setting === "clockFormat" ? draftClockFormat : draftUnits;
      btn.classList.toggle("active", val === activeVal);
      btn.setAttribute("aria-pressed", val === activeVal ? "true" : "false");
    });
  }

  function openSettingsModal() {
    if (!els.overlay) return;
    // Close hamburger menu if open
    const navLinks = document.querySelector(".nav-links");
    const mobileMenu = document.getElementById("mobile-menu");
    if (navLinks && navLinks.classList.contains("nav-active")) {
      navLinks.classList.remove("nav-active");
      if (mobileMenu) mobileMenu.setAttribute("aria-expanded", "false");
    }
    closeWidgetsDropdown();

    populateSettingsForm();
    isSettingsOpen = true;
    els.overlay.classList.add("modal-open");
    els.overlay.setAttribute("aria-hidden", "false");
  }

  function closeSettingsModal() {
    if (!els.overlay) return;
    isSettingsOpen = false;
    els.overlay.classList.remove("modal-open");
    els.overlay.setAttribute("aria-hidden", "true");
  }

  function handleSaveSettings() {
    const rawName = (els.locationName ? els.locationName.value : "").trim() || DEFAULT_SETTINGS.locationName;
    const rawLat = parseFloat(els.latitude ? els.latitude.value : DEFAULT_SETTINGS.latitude);
    const rawLon = parseFloat(els.longitude ? els.longitude.value : DEFAULT_SETTINGS.longitude);

    if (!Number.isFinite(rawLat) || rawLat < -90 || rawLat > 90 || !Number.isFinite(rawLon) || rawLon < -180 || rawLon > 180) {
      if (els.saveStatus) {
        els.saveStatus.textContent = "Please enter valid latitude (-90 to 90) and longitude (-180 to 180).";
        els.saveStatus.className = "settings-save-status is-error";
      }
      return;
    }

    saveSettings({
      locationName: rawName,
      latitude: Number(rawLat.toFixed(6)),
      longitude: Number(rawLon.toFixed(6)),
      clockFormat: draftClockFormat,
      units: draftUnits,
      showTransit: els.showTransit ? els.showTransit.checked : true,
      showWeather: els.showWeather ? els.showWeather.checked : true,
      showSunTimes: els.showSunTimes ? els.showSunTimes.checked : true,
      shortcutsEnabled: els.shortcutsEnabled ? els.shortcutsEnabled.checked : true
    });

    if (els.saveStatus) {
      els.saveStatus.textContent = "Settings saved and applied!";
      els.saveStatus.className = "settings-save-status is-success";
    }

    setTimeout(() => {
      if (isSettingsOpen && els.saveStatus) {
        els.saveStatus.textContent = "";
      }
    }, 2200);
  }

  /********************************************************************************
   * Location Geocoding Search (Open-Meteo Geocoding API — Free, No API Key)
   ********************************************************************************/
  async function searchLocation() {
    const query = (els.locationSearch ? els.locationSearch.value : "").trim();
    if (!query || !els.locationResults) return;

    els.locationResults.style.display = "flex";
    els.locationResults.innerHTML = `<div class="settings-search-msg">Searching "${escapeHtml(query)}"...</div>`;

    try {
      const url = `${GEOCODE_API_URL}?name=${encodeURIComponent(query)}&count=5&language=en&format=json`;
      const res = await fetch(url);
      if (!res.ok) throw new Error(`Geocoding HTTP ${res.status}`);
      const data = await res.json();
      const results = Array.isArray(data.results) ? data.results : [];

      if (results.length === 0) {
        els.locationResults.innerHTML = `<div class="settings-search-msg">No matching locations found. Try a city name like "Boston" or "Chicago".</div>`;
        return;
      }

      els.locationResults.innerHTML = results.map((place, idx) => {
        const region = [place.admin1, place.country_code].filter(Boolean).join(", ");
        const displayLabel = region ? `${place.name}, ${region}` : place.name;
        return `
          <button type="button" class="settings-location-result-btn" data-idx="${idx}">
            <span class="loc-result-name">${escapeHtml(displayLabel)}</span>
            <span class="loc-result-coords">${place.latitude.toFixed(4)}, ${place.longitude.toFixed(4)}</span>
          </button>
        `;
      }).join("");

      els.locationResults.querySelectorAll(".settings-location-result-btn").forEach(btn => {
        btn.addEventListener("click", () => {
          const place = results[parseInt(btn.dataset.idx, 10)];
          if (!place) return;
          const shortRegion = place.country_code === "US" && place.admin1
            ? place.admin1
            : (place.country_code || place.admin1 || "");
          const niceName = shortRegion ? `${place.name}, ${shortRegion}` : place.name;
          if (els.locationName) els.locationName.value = niceName;
          if (els.latitude) els.latitude.value = Number(place.latitude.toFixed(6));
          if (els.longitude) els.longitude.value = Number(place.longitude.toFixed(6));
          els.locationResults.style.display = "none";
          if (els.saveStatus) {
            els.saveStatus.textContent = `Selected ${niceName} — click Save Settings to apply.`;
            els.saveStatus.className = "settings-save-status";
          }
        });
      });
    } catch (err) {
      console.error("WebClockSettings: Geocoding search failed:", err);
      els.locationResults.innerHTML = `<div class="settings-search-msg">Location search failed. Check your connection or enter coordinates manually.</div>`;
    }
  }

  /********************************************************************************
   * Backup & Restore (JSON Export / Import of all localStorage data)
   ********************************************************************************/
  function showBackupStatus(msg, isError = false) {
    if (!els.backupStatus) return;
    els.backupStatus.textContent = msg;
    els.backupStatus.className = `settings-backup-status ${isError ? "is-error" : "is-success"}`;
    els.backupStatus.style.display = "block";
  }

  function exportBackupJson() {
    try {
      const data = {};
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key) {
          data[key] = localStorage.getItem(key);
        }
      }

      const payload = {
        app: "WebClock",
        version: 1,
        exportedAt: new Date().toISOString(),
        keyCount: Object.keys(data).length,
        data
      };

      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      const dateStamp = new Date().toISOString().slice(0, 10);
      a.href = url;
      a.download = `webclock-backup-${dateStamp}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);

      showBackupStatus(`Exported ${payload.keyCount} saved settings/widget entries to webclock-backup-${dateStamp}.json.`);
    } catch (err) {
      console.error("WebClockSettings: Export failed:", err);
      showBackupStatus("Failed to export backup JSON.", true);
    }
  }

  function handleImportFile(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = function (e) {
      try {
        const parsed = JSON.parse(e.target.result);
        const dataObj = parsed && typeof parsed.data === "object" && parsed.data !== null
          ? parsed.data
          : null;

        if (!dataObj || Array.isArray(dataObj)) {
          throw new Error("Invalid backup file format (missing data object).");
        }

        const keys = Object.keys(dataObj);
        if (keys.length === 0) {
          throw new Error("Backup file contains no saved entries.");
        }

        keys.forEach(k => {
          if (typeof dataObj[k] === "string") {
            localStorage.setItem(k, dataObj[k]);
          }
        });

        showBackupStatus(`Imported ${keys.length} entries! Reloading WebClock to apply all themes & widgets...`);
        setTimeout(() => {
          window.location.reload();
        }, 1000);
      } catch (err) {
        console.error("WebClockSettings: Import failed:", err);
        showBackupStatus(`Import failed: ${err.message || "Invalid JSON file."}`, true);
      }
    };
    reader.readAsText(file);
  }

  /********************************************************************************
   * Grouped Navbar `＋ Widgets` Dropdown
   ********************************************************************************/
  function toggleWidgetsDropdown(forceState) {
    if (!els.widgetsDropdown || !els.widgetsToggle) return;
    const willOpen = typeof forceState === "boolean"
      ? forceState
      : !els.widgetsDropdown.classList.contains("is-open");

    els.widgetsDropdown.classList.toggle("is-open", willOpen);
    els.widgetsToggle.setAttribute("aria-expanded", willOpen ? "true" : "false");
  }

  function closeWidgetsDropdown() {
    toggleWidgetsDropdown(false);
  }

  /********************************************************************************
   * Global Keyboard Shortcuts
   ********************************************************************************/
  function isTypingInField(target) {
    if (!target) return false;
    const tag = (target.tagName || "").toLowerCase();
    return tag === "input" || tag === "textarea" || tag === "select" || target.isContentEditable;
  }

  function anyBlockingModalOpen() {
    const studioOverlay = document.getElementById("theme-studio-modal-overlay");
    const timerOverlay = document.getElementById("timer-modal-overlay");
    return (
      (studioOverlay && studioOverlay.classList.contains("studio-open")) ||
      (timerOverlay && timerOverlay.classList.contains("modal-open"))
    );
  }

  function handleGlobalKeydown(e) {
    // Always allow Escape to close Settings modal & Widgets dropdown
    if (e.key === "Escape") {
      if (isSettingsOpen) {
        closeSettingsModal();
        return;
      }
      if (els.widgetsDropdown && els.widgetsDropdown.classList.contains("is-open")) {
        closeWidgetsDropdown();
        return;
      }
      const navLinks = document.querySelector(".nav-links");
      const mobileMenu = document.getElementById("mobile-menu");
      if (navLinks && navLinks.classList.contains("nav-active")) {
        navLinks.classList.remove("nav-active");
        if (mobileMenu) mobileMenu.setAttribute("aria-expanded", "false");
      }
      return;
    }

    if (!currentSettings.shortcutsEnabled) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (isTypingInField(e.target)) return;

    const key = e.key.toLowerCase();

    // `,` toggles Settings modal
    if (key === ",") {
      e.preventDefault();
      if (isSettingsOpen) closeSettingsModal();
      else openSettingsModal();
      return;
    }

    if (isSettingsOpen || anyBlockingModalOpen()) return;

    if (key === "f") {
      e.preventDefault();
      const collapseBtn = document.getElementById("clock-collapse-btn");
      if (collapseBtn) collapseBtn.click();
    } else if (key === "r") {
      e.preventDefault();
      const radarOverlay = document.getElementById("weather-radar-modal-overlay");
      if (window.WeatherRadar) {
        if (radarOverlay && radarOverlay.classList.contains("modal-open")) {
          window.WeatherRadar.close();
        } else {
          window.WeatherRadar.open();
        }
      }
    } else if (key === "m") {
      e.preventDefault();
      const trainOverlay = document.getElementById("train-tracker-modal-overlay");
      if (trainOverlay && trainOverlay.classList.contains("modal-open")) {
        const closeTrainBtn = document.getElementById("close-train-tracker-modal");
        if (closeTrainBtn) closeTrainBtn.click();
      } else {
        const inboundRow = document.getElementById("transitInboundRow");
        if (inboundRow) inboundRow.click();
      }
    } else if (key === "t") {
      e.preventDefault();
      const todoContainer = document.getElementById("todo-container");
      if (todoContainer && todoContainer.style.display !== "none") {
        const todoCloseBtn = document.getElementById("todo-close-btn");
        if (todoCloseBtn) todoCloseBtn.click();
      } else {
        const openTodoBtn = document.getElementById("open-todo-btn");
        if (openTodoBtn) openTodoBtn.click();
      }
    } else if (key === "s") {
      e.preventDefault();
      const openStopwatchBtn = document.getElementById("open-stopwatch-btn");
      if (openStopwatchBtn) openStopwatchBtn.click();
    } else if (key === "a") {
      e.preventDefault();
      const openTimerModalBtn = document.getElementById("open-timer-modal");
      if (openTimerModalBtn) openTimerModalBtn.click();
    } else if (key === "l") {
      e.preventDefault();
      const tidyBtn = document.getElementById("tidy-layout-btn");
      if (tidyBtn) tidyBtn.click();
    }
  }

  /********************************************************************************
   * Init
   ********************************************************************************/
  function init() {
    applyBodyVisibilityClasses();

    els = {
      openSettingsBtn: document.getElementById("open-settings-btn"),
      overlay: document.getElementById("settings-modal-overlay"),
      closeBtn: document.getElementById("close-settings-modal"),
      cancelBtn: document.getElementById("settings-cancel-btn"),
      saveBtn: document.getElementById("settings-save-btn"),
      saveStatus: document.getElementById("settings-save-status"),
      resetLocationBtn: document.getElementById("settings-reset-location-btn"),
      locationSearch: document.getElementById("settings-location-search"),
      locationSearchBtn: document.getElementById("settings-location-search-btn"),
      locationResults: document.getElementById("settings-location-results"),
      locationName: document.getElementById("settings-location-name"),
      latitude: document.getElementById("settings-latitude"),
      longitude: document.getElementById("settings-longitude"),
      segButtons: Array.from(document.querySelectorAll(".settings-seg-btn")),
      showTransit: document.getElementById("settings-show-transit"),
      showWeather: document.getElementById("settings-show-weather"),
      showSunTimes: document.getElementById("settings-show-suntimes"),
      shortcutsEnabled: document.getElementById("settings-shortcuts-enabled"),
      exportBtn: document.getElementById("settings-export-json-btn"),
      importBtn: document.getElementById("settings-import-json-btn"),
      importFileInput: document.getElementById("settings-import-file-input"),
      backupStatus: document.getElementById("settings-backup-status"),
      widgetsDropdown: document.getElementById("nav-widgets-dropdown"),
      widgetsToggle: document.getElementById("nav-widgets-toggle"),
      widgetsMenu: document.getElementById("nav-widgets-menu")
    };

    // Settings modal events
    if (els.openSettingsBtn) {
      els.openSettingsBtn.addEventListener("click", openSettingsModal);
    }
    if (els.closeBtn) els.closeBtn.addEventListener("click", closeSettingsModal);
    if (els.cancelBtn) els.cancelBtn.addEventListener("click", closeSettingsModal);
    if (els.saveBtn) els.saveBtn.addEventListener("click", handleSaveSettings);

    if (els.overlay) {
      els.overlay.addEventListener("click", e => {
        if (e.target === els.overlay) closeSettingsModal();
      });
    }

    // Segmented buttons
    els.segButtons.forEach(btn => {
      btn.addEventListener("click", () => {
        if (btn.dataset.setting === "clockFormat") {
          draftClockFormat = btn.dataset.value;
        } else if (btn.dataset.setting === "units") {
          draftUnits = btn.dataset.value;
        }
        syncSegmentedButtons();
      });
    });

    // Location search & reset
    if (els.locationSearchBtn) {
      els.locationSearchBtn.addEventListener("click", searchLocation);
    }
    if (els.locationSearch) {
      els.locationSearch.addEventListener("keydown", e => {
        if (e.key === "Enter") {
          e.preventDefault();
          searchLocation();
        }
      });
    }
    if (els.resetLocationBtn) {
      els.resetLocationBtn.addEventListener("click", () => {
        if (els.locationName) els.locationName.value = DEFAULT_SETTINGS.locationName;
        if (els.latitude) els.latitude.value = DEFAULT_SETTINGS.latitude;
        if (els.longitude) els.longitude.value = DEFAULT_SETTINGS.longitude;
        if (els.locationResults) els.locationResults.style.display = "none";
        if (els.saveStatus) {
          els.saveStatus.textContent = "Reset to Dedham, MA — click Save Settings to apply.";
          els.saveStatus.className = "settings-save-status";
        }
      });
    }

    // JSON Backup & Import
    if (els.exportBtn) {
      els.exportBtn.addEventListener("click", exportBackupJson);
    }
    if (els.importBtn && els.importFileInput) {
      els.importBtn.addEventListener("click", () => {
        els.importFileInput.value = "";
        els.importFileInput.click();
      });
      els.importFileInput.addEventListener("change", e => {
        const file = e.target.files && e.target.files[0];
        if (file) handleImportFile(file);
      });
    }

    // Grouped Navbar `＋ Widgets` dropdown
    if (els.widgetsToggle) {
      els.widgetsToggle.addEventListener("click", e => {
        e.stopPropagation();
        toggleWidgetsDropdown();
      });
    }
    if (els.widgetsMenu) {
      els.widgetsMenu.addEventListener("click", () => {
        closeWidgetsDropdown();
      });
    }
    document.addEventListener("click", e => {
      if (els.widgetsDropdown && !els.widgetsDropdown.contains(e.target)) {
        closeWidgetsDropdown();
      }
    });

    // Global keyboard shortcuts
    document.addEventListener("keydown", handleGlobalKeydown);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
