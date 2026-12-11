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
  // Two radii are queried in parallel: the small one usually answers fast in
  // towns; the large one covers rural areas and replaces the small result.
  const SEARCH_RADII_M = [5000, 40000];
  const REQUERY_DISTANCE_M = 250; // re-search when the user has moved this far
  const FETCH_TIMEOUT_MS = 12000;  // give up on a mirror after this long
  const HEDGE_DELAY_MS = 1500;     // start the next mirror if the previous hasn't answered yet
  const CACHE_KEY = "liqua-sto:lastResult";
  const CACHE_REUSE_M = 2000;      // show cached stores instantly if we're this close to where they were fetched

  // ---------- DOM ----------
  const $ = (id) => document.getElementById(id);
  const needleEl = $("needle");
  const statusEl = $("status");
  const storeNameEl = $("storeName");
  const storeMetaEl = $("storeMeta");
  const headingNoteEl = $("headingNote");
  const startBtn = $("startBtn");
  const refreshBtn = $("refreshBtn");
  const mapsBtn = $("mapsBtn");
  const mapsDialog = $("mapsDialog");
  const mapsAddress = $("mapsAddress");
  const mapsApple = $("mapsApple");
  const mapsGoogle = $("mapsGoogle");
  const mapsWaze = $("mapsWaze");
  const mapsCancel = $("mapsCancel");
  const nearbyEl = $("nearby");
  const nearbyToggle = $("nearbyToggle");
  const nearbyList = $("nearbyList");
  const music = $("music");
  const musicToggle = $("musicToggle");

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

      mapsBtn.hidden = false;
    } else {
      needleEl.classList.remove("active");
      storeNameEl.hidden = true;
      storeMetaEl.hidden = true;
      mapsBtn.hidden = true;
      if (mapsDialog.open) mapsDialog.close();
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
    return `[out:json][timeout:15];
nwr["shop"="alcohol"](around:${radius},${lat},${lon});
out center tags qt;`;
  }

  // Fetch from one mirror; resolves with parsed JSON or rejects. Aborts on signal/timeout.
  async function fetchMirror(url, query, signal) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
    const onOuterAbort = () => ctrl.abort();
    signal.addEventListener("abort", onOuterAbort, { once: true });
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: "data=" + encodeURIComponent(query),
        signal: ctrl.signal,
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
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", onOuterAbort);
    }
  }

  // Hedged request: start mirrors a short delay apart, take the first good
  // answer and abort the rest. Avoids waiting out a dead or slow mirror.
  function overpass(query) {
    return new Promise((resolve, reject) => {
      const ctrl = new AbortController();
      let pending = 0, started = 0, settled = false, lastErr;
      const timers = [];

      const startNext = () => {
        if (settled || started >= OVERPASS_ENDPOINTS.length) return;
        const url = OVERPASS_ENDPOINTS[started++];
        pending++;
        fetchMirror(url, query, ctrl.signal).then(
          (data) => {
            if (settled) return;
            settled = true;
            timers.forEach(clearTimeout);
            ctrl.abort();
            resolve(data);
          },
          (e) => {
            lastErr = e;
            pending--;
            if (settled) return;
            if (started < OVERPASS_ENDPOINTS.length) startNext();
            else if (pending === 0) {
              settled = true;
              reject(lastErr ?? new Error("Overpass unavailable"));
            }
          }
        );
        if (started < OVERPASS_ENDPOINTS.length) {
          timers.push(setTimeout(startNext, HEDGE_DELAY_MS));
        }
      };
      startNext();
    });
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

  function sortByDistance(pos, list) {
    return list.sort((a, b) => distanceM(pos, a) - distanceM(pos, b));
  }

  function elementsToStores(pos, data) {
    return sortByDistance(pos, (data.elements || []).map(elementToStore).filter(Boolean));
  }

  // ---------- Result cache ----------
  function loadCache() {
    try {
      const c = JSON.parse(localStorage.getItem(CACHE_KEY));
      if (c && c.pos && Array.isArray(c.stores)) return c;
    } catch { /* ignore */ }
    return null;
  }

  function saveCache(pos, list) {
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify({ pos, stores: list, at: Date.now() }));
    } catch { /* storage full or disabled */ }
  }

  // Queries every radius in parallel. Calls onResult(stores) as soon as the
  // smallest radius with hits answers, and again if a larger radius answers
  // later (its result is a superset). Resolves when all queries are done.
  async function findNearby(pos, onResult) {
    setStatus(`Searching within ${formatDistance(SEARCH_RADII_M[0])}…`);
    let bestRadius = -1;
    let any = false;
    const jobs = SEARCH_RADII_M.map(async (radius, i) => {
      try {
        const data = await overpass(buildQuery(pos.lat, pos.lon, radius));
        const found = elementsToStores(pos, data);
        if (found.length && i > bestRadius) {
          bestRadius = i;
          any = true;
          onResult(found);
        } else if (!found.length && i === SEARCH_RADII_M.length - 1 && !any) {
          onResult([]); // largest radius answered and found nothing
        }
        return true;
      } catch (e) {
        console.warn(`radius ${radius} failed`, e);
        return false;
      }
    });
    const ok = await Promise.all(jobs);
    // Only trust "nothing nearby" if the largest radius actually answered.
    if (!any && !ok.at(-1)) throw new Error("Overpass queries failed");
  }

  function applyResult(found, pos) {
    stores = found;
    store = found[0] ?? null;
    setNearbyOpen(false);
    if (store) {
      setStatus("Nearest liquor store:");
      saveCache(pos, found);
    } else {
      setStatus(`No liquor stores found within ${formatDistance(SEARCH_RADII_M.at(-1))}.`, true);
    }
    render();
  }

  async function search(force = false) {
    if (!position || searching) return;
    if (!force && lastQueryPos && distanceM(lastQueryPos, position) < REQUERY_DISTANCE_M) return;

    searching = true;
    refreshBtn.disabled = true;
    const pos = { ...position };

    // Show the last result right away if we're still near where it was fetched.
    const cached = loadCache();
    const haveCached = cached && distanceM(cached.pos, pos) < CACHE_REUSE_M && cached.stores.length;
    if (haveCached) {
      stores = sortByDistance(pos, cached.stores);
      store = stores[0];
      setStatus("Nearest liquor store (updating…):");
      render();
    }

    try {
      let got = false;
      await findNearby(pos, (found) => { got = true; applyResult(found, pos); });
      lastQueryPos = pos;
      if (!got && !haveCached) applyResult([], pos);
    } catch (e) {
      console.error(e);
      if (haveCached) {
        setStatus("Nearest liquor store (offline, from last search):");
      } else {
        setStatus("Couldn't reach the store database. Check your connection and try Refresh.", true);
      }
    } finally {
      searching = false;
      refreshBtn.disabled = false;
      render();
    }
  }

  // ---------- Open in Maps ----------
  // Builds a street address from OSM addr:* tags when the store has them.
  function storeAddress(s) {
    const t = s.tags || {};
    const line1 = [t["addr:housenumber"], t["addr:street"]].filter(Boolean).join(" ");
    const line2 = [t["addr:city"], t["addr:postcode"]].filter(Boolean).join(" ");
    return [line1, line2].filter(Boolean).join(", ");
  }

  // All three accept coordinates, which are exact; the address (when known) is
  // only used as the pin label so the right app can't mis-geocode it.
  function mapsUrls(s) {
    const ll = `${s.lat},${s.lon}`;
    const label = encodeURIComponent(s.name);
    return {
      // Universal link: opens the Apple Maps app on iOS, the web map elsewhere.
      apple: `https://maps.apple.com/?daddr=${ll}&q=${label}`,
      // Universal link: opens the Google Maps app if installed, else the website.
      google: `https://www.google.com/maps/dir/?api=1&destination=${ll}`,
      // Universal link: opens Waze if installed, else its website.
      waze: `https://waze.com/ul?ll=${ll}&navigate=yes`,
    };
  }

  function openMapsChooser() {
    if (!store) return;
    const urls = mapsUrls(store);
    mapsApple.href = urls.apple;
    mapsGoogle.href = urls.google;
    mapsWaze.href = urls.waze;
    const addr = storeAddress(store);
    mapsAddress.textContent = addr ? `${store.name} · ${addr}` : store.name;
    mapsAddress.hidden = false;
    if (typeof mapsDialog.showModal === "function") mapsDialog.showModal();
    else mapsDialog.setAttribute("open", "");
  }

  mapsBtn.addEventListener("click", openMapsChooser);
  mapsCancel.addEventListener("click", () => mapsDialog.close());
  // Close when a choice is tapped (the link itself hands off to the app) or
  // when tapping the backdrop.
  mapsDialog.addEventListener("click", (e) => {
    if (e.target.closest("a") || e.target === mapsDialog) mapsDialog.close();
  });

  // ---------- Geolocation ----------
  function startGeolocation() {
    if (!("geolocation" in navigator)) {
      setStatus("Geolocation isn't supported in this browser.", true);
      return;
    }
    setStatus("Getting your location…");
    if (geoWatchId !== null) navigator.geolocation.clearWatch(geoWatchId);
    // A cached / network fix usually arrives in well under a second; use it to
    // start the search while the GPS warms up. The watch below refines it.
    navigator.geolocation.getCurrentPosition(
      (p) => {
        if (position) return; // the accurate watch already answered
        position = { lat: p.coords.latitude, lon: p.coords.longitude };
        render();
        search();
      },
      () => { /* fall through to the watch's own error handling */ },
      { enableHighAccuracy: false, maximumAge: 600000, timeout: 5000 }
    );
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
  // ---------- Music ----------
  // Browsers only allow audio to start from a user gesture, so playback begins
  // on the Start tap and loops from there. The toggle remembers a mute.
  const MUSIC_KEY = "liqua-sto:musicMuted";
  let musicMuted = localStorage.getItem(MUSIC_KEY) === "1";

  function renderMusic() {
    musicToggle.setAttribute("aria-pressed", String(!musicMuted));
    musicToggle.setAttribute("aria-label", musicMuted ? "Play music" : "Mute music");
    musicToggle.title = musicMuted ? "Play music" : "Mute music";
    musicToggle.classList.toggle("muted", musicMuted);
  }

  function startMusic() {
    musicToggle.hidden = false;
    renderMusic();
    if (musicMuted) return;
    music.play().catch(() => { /* blocked or missing file: the toggle can retry */ });
  }

  musicToggle.addEventListener("click", () => {
    musicMuted = !musicMuted;
    localStorage.setItem(MUSIC_KEY, musicMuted ? "1" : "0");
    renderMusic();
    if (musicMuted) music.pause();
    else music.play().catch(() => {});
  });

  // Pause when the page is hidden so it doesn't keep playing in the background.
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) music.pause();
    else if (!musicMuted && !musicToggle.hidden) music.play().catch(() => {});
  });

  startBtn.addEventListener("click", async () => {
    startBtn.hidden = true;
    refreshBtn.hidden = false;
    startMusic();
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
