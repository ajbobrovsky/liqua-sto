(() => {
  "use strict";

  // ---------- Config ----------
  // Tried in order; a mirror that errors or returns a non-JSON page is skipped.
  const OVERPASS_ENDPOINTS = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
  ];
  const SEARCH_RADII_M = [2000, 5000, 15000, 40000];
  const REQUERY_DISTANCE_M = 250; // re-search when the user has moved this far

  // ---------- DOM ----------
  const $ = (id) => document.getElementById(id);
  const needleEl = $("needle");
  const statusEl = $("status");
  const storeNameEl = $("storeName");
  const storeMetaEl = $("storeMeta");
  const headingNoteEl = $("headingNote");
  const startBtn = $("startBtn");
  const refreshBtn = $("refreshBtn");
  const mapsLink = $("mapsLink");
  const nearbyEl = $("nearby");
  const nearbyToggle = $("nearbyToggle");
  const nearbyList = $("nearbyList");

  const NEARBY_COUNT = 5;

  // ---------- State ----------
  let position = null;      // { lat, lon }
  let lastQueryPos = null;  // position used for the last Overpass query
  let stores = [];          // nearest-first list of { name, lat, lon, tags }
  let store = null;         // the selected target (default: stores[0])
  let heading = null;       // device heading in degrees clockwise from north, or null
  let searching = false;
  let geoWatchId = null;

  // ---------- Geometry ----------
  const toRad = (d) => (d * Math.PI) / 180;
  const toDeg = (r) => (r * 180) / Math.PI;

  function distanceM(a, b) {
    const R = 6371000;
    const dLat = toRad(b.lat - a.lat);
    const dLon = toRad(b.lon - a.lon);
    const h =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  }

  function bearingDeg(a, b) {
    const φ1 = toRad(a.lat), φ2 = toRad(b.lat);
    const Δλ = toRad(b.lon - a.lon);
    const y = Math.sin(Δλ) * Math.cos(φ2);
    const x = Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(Δλ);
    return (toDeg(Math.atan2(y, x)) + 360) % 360;
  }

  function formatDistance(m) {
    if (m < 1000) return `${Math.round(m)} m`;
    return `${(m / 1000).toFixed(m < 10000 ? 1 : 0)} km`;
  }

  // ---------- UI ----------
  function setStatus(msg, isError = false) {
    statusEl.textContent = msg;
    statusEl.classList.toggle("error", isError);
  }

  // ---------- Needle animation ----------
  // The bezel is static, so the needle's screen angle is (bearing - heading).
  // Sensor updates are noisy and frequent; tween toward the target along the
  // shortest arc so the needle moves smoothly and never spins the long way round.
  let targetAngle = 0;
  let shownAngle = 0;
  let rafId = null;
  const SMOOTHING = 0.18; // fraction of the remaining arc covered per frame

  function shortestDelta(from, to) {
    return ((to - from + 540) % 360) - 180;
  }

  function animateNeedle() {
    const delta = shortestDelta(shownAngle, targetAngle);
    if (Math.abs(delta) < 0.05) {
      shownAngle = targetAngle;
      rafId = null;
    } else {
      shownAngle = (shownAngle + delta * SMOOTHING + 360) % 360;
      rafId = requestAnimationFrame(animateNeedle);
    }
    needleEl.style.transform = `rotate(${shownAngle}deg)`;
  }

  function setNeedle(angle) {
    targetAngle = (angle + 360) % 360;
    if (rafId === null) rafId = requestAnimationFrame(animateNeedle);
  }

  function render() {
    if (store && position) {
      const brg = bearingDeg(position, store);
      const dist = distanceM(position, store);
      setNeedle(brg - (heading ?? 0));
      needleEl.classList.add("active");

      storeNameEl.textContent = store.name;
      storeNameEl.hidden = false;
      storeMetaEl.textContent = `${formatDistance(dist)} away · bearing ${Math.round(brg)}°`;
      storeMetaEl.hidden = false;

      mapsLink.href = `https://www.google.com/maps/dir/?api=1&destination=${store.lat},${store.lon}`;
      mapsLink.hidden = false;
    } else {
      needleEl.classList.remove("active");
      storeNameEl.hidden = true;
      storeMetaEl.hidden = true;
      mapsLink.hidden = true;
    }

    headingNoteEl.hidden = heading !== null;
    headingNoteEl.textContent =
      "No compass heading available — the needle shows the bearing from north (top of the dial). Face north to orient yourself.";

    renderNearby();
  }

  function renderNearby() {
    if (!position || stores.length === 0) {
      nearbyEl.hidden = true;
      return;
    }
    nearbyEl.hidden = false;
    nearbyList.replaceChildren(
      ...stores.slice(0, NEARBY_COUNT).map((s, i) => {
        const li = document.createElement("li");
        const btn = document.createElement("button");
        btn.type = "button";
        btn.classList.toggle("selected", s === store);
        btn.dataset.index = String(i);

        const name = document.createElement("span");
        name.className = "name";
        name.textContent = s.name;
        const dist = document.createElement("span");
        dist.className = "dist";
        dist.textContent = formatDistance(distanceM(position, s));

        btn.append(name, dist);
        li.append(btn);
        return li;
      })
    );
  }

  function setNearbyOpen(open) {
    nearbyList.hidden = !open;
    nearbyToggle.setAttribute("aria-expanded", String(open));
    nearbyToggle.textContent = open ? "Nearby ▴" : "Nearby ▾";
  }

  // ---------- Overpass ----------
  function buildQuery(lat, lon, radius) {
    return `[out:json][timeout:25];
(
  node["shop"="alcohol"](around:${radius},${lat},${lon});
  way["shop"="alcohol"](around:${radius},${lat},${lon});
);
out center tags;`;
  }

  async function overpass(query) {
    let lastErr;
    for (const url of OVERPASS_ENDPOINTS) {
      try {
        const res = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: "data=" + encodeURIComponent(query),
        });
        if (!res.ok) throw new Error(`Overpass ${res.status}`);
        // Some mirrors return an HTML error page with HTTP 200; treat that as a failure.
        const text = await res.text();
        let data;
        try {
          data = JSON.parse(text);
        } catch {
          throw new Error(`Overpass returned non-JSON from ${url}`);
        }
        if (!Array.isArray(data.elements)) {
          throw new Error(data.remark || data.error || `Overpass bad response from ${url}`);
        }
        return data;
      } catch (e) {
        lastErr = e;
      }
    }
    throw lastErr ?? new Error("Overpass unavailable");
  }

  function elementToStore(el) {
    const lat = el.lat ?? el.center?.lat;
    const lon = el.lon ?? el.center?.lon;
    if (lat == null || lon == null) return null;
    const t = el.tags || {};
    return {
      name: t.name || t.brand || "Unnamed liquor store",
      lat, lon,
      tags: t,
    };
  }

  // Returns stores sorted nearest-first (empty if none within the largest radius).
  async function findNearby(pos) {
    for (const radius of SEARCH_RADII_M) {
      setStatus(`Searching within ${formatDistance(radius)}…`);
      const data = await overpass(buildQuery(pos.lat, pos.lon, radius));
      const found = (data.elements || []).map(elementToStore).filter(Boolean);
      if (found.length) {
        found.sort((a, b) => distanceM(pos, a) - distanceM(pos, b));
        return found;
      }
    }
    return [];
  }

  async function search(force = false) {
    if (!position || searching) return;
    if (!force && lastQueryPos && distanceM(lastQueryPos, position) < REQUERY_DISTANCE_M) return;

    searching = true;
    refreshBtn.disabled = true;
    try {
      const found = await findNearby(position);
      lastQueryPos = { ...position };
      stores = found;
      store = found[0] ?? null;
      setNearbyOpen(false);
      if (store) {
        setStatus("Nearest liquor store:");
      } else {
        setStatus(`No liquor stores found within ${formatDistance(SEARCH_RADII_M.at(-1))}.`, true);
      }
    } catch (e) {
      console.error(e);
      setStatus("Couldn't reach the store database. Check your connection and try Refresh.", true);
    } finally {
      searching = false;
      refreshBtn.disabled = false;
      render();
    }
  }

  // ---------- Geolocation ----------
  function startGeolocation() {
    if (!("geolocation" in navigator)) {
      setStatus("Geolocation isn't supported in this browser.", true);
      return;
    }
    setStatus("Getting your location…");
    if (geoWatchId !== null) navigator.geolocation.clearWatch(geoWatchId);
    geoWatchId = navigator.geolocation.watchPosition(
      (p) => {
        position = { lat: p.coords.latitude, lon: p.coords.longitude };
        render();
        search();
      },
      (err) => {
        const standalone =
          navigator.standalone === true ||
          window.matchMedia("(display-mode: standalone)").matches;
        const msg =
          err.code === err.PERMISSION_DENIED
            ? standalone
              ? "Location permission denied. Open Settings → Privacy & Security → Location Services, find Liqua-Sto (or Safari Websites) and set it to While Using, then tap Refresh."
              : "Location permission denied. Allow location for this site (iOS: tap the 'aA' icon in the address bar → Website Settings → Location → Allow), then tap Refresh."
            : "Couldn't get your location. Make sure Location Services is on, then tap Refresh.";
        setStatus(msg, true);
      },
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 }
    );
  }

  // ---------- Device heading ----------
  function onOrientation(e) {
    let h = null;
    if (typeof e.webkitCompassHeading === "number" && !Number.isNaN(e.webkitCompassHeading)) {
      // iOS Safari: degrees clockwise from magnetic north.
      h = e.webkitCompassHeading;
    } else if (e.absolute === true && typeof e.alpha === "number") {
      // Android / spec-compliant absolute orientation: alpha is counter-clockwise from north.
      h = (360 - e.alpha) % 360;
    }
    if (h !== null) {
      heading = h;
      render();
    }
  }

  async function startHeading() {
    // iOS 13+ needs an explicit permission request from a user gesture.
    if (typeof DeviceOrientationEvent !== "undefined" &&
        typeof DeviceOrientationEvent.requestPermission === "function") {
      try {
        const state = await DeviceOrientationEvent.requestPermission();
        if (state !== "granted") return;
      } catch {
        return;
      }
    }
    if ("ondeviceorientationabsolute" in window) {
      window.addEventListener("deviceorientationabsolute", onOrientation, true);
    } else {
      window.addEventListener("deviceorientation", onOrientation, true);
    }
  }

  // ---------- Wire up ----------
  startBtn.addEventListener("click", async () => {
    startBtn.hidden = true;
    refreshBtn.hidden = false;
    // Location first, synchronously inside the tap: iOS shows one system
    // permission dialog at a time, and in a home-screen app a geolocation
    // request made after the motion prompt can be dropped as "denied".
    startGeolocation();
    await startHeading();
  });

  nearbyToggle.addEventListener("click", () => setNearbyOpen(nearbyList.hidden));

  nearbyList.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-index]");
    if (!btn) return;
    const picked = stores[Number(btn.dataset.index)];
    if (!picked) return;
    store = picked;
    setStatus(picked === stores[0] ? "Nearest liquor store:" : "Selected store:");
    setNearbyOpen(false);
    render();
  });

  // Tap anywhere else to close the dropdown.
  document.addEventListener("click", (e) => {
    if (!nearbyList.hidden && !nearbyEl.contains(e.target)) setNearbyOpen(false);
  });

  refreshBtn.addEventListener("click", () => {
    // No fix yet (permission was denied or GPS failed): retry geolocation.
    if (!position) {
      startGeolocation();
      return;
    }
    search(true);
  });

  render();
})();
