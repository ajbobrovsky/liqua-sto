# liqua-sto

A web app that shows a compass pointing to the nearest liquor store from your current location.

Plain HTML/CSS/JS, no build step. Store locations come from OpenStreetMap (`shop=alcohol`) via the Overpass API.

## Run locally

Geolocation and the compass only work on `localhost` or over HTTPS.

```sh
python3 -m http.server 8000
# open http://localhost:8000
```

To test on a phone, host it over HTTPS (e.g. GitHub Pages) or tunnel your local server (e.g. `ngrok http 8000`).

## How it works

- `navigator.geolocation.watchPosition` tracks your position.
- Overpass is queried for `shop=alcohol` nodes/ways in expanding radii (2 → 5 → 15 → 40 km); the closest result is chosen. It re-queries after you move ~250 m.
- Device heading comes from `deviceorientationabsolute` (Android) or `webkitCompassHeading` (iOS). The dial rotates to keep N at true north; the needle sits at the store's bearing. Without a heading, the dial stays fixed with north up.
