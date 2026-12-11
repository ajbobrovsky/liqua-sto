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
- Overpass is queried for `shop=alcohol` at 5 km and 40 km in parallel; the 5 km result shows as soon as it lands and the 40 km one replaces it. Each query is hedged across several mirrors (next mirror starts after 1.5 s, each gives up after 12 s), and the first good answer wins. The last result is cached in `localStorage` and shown instantly on the next open if you're within 2 km of it. It re-queries after you move ~250 m.
- The sea shanty in `audio/` starts looping on the Start tap (browsers block autoplay before a gesture); the ♪ button top-left mutes it and remembers the choice.
- Device heading comes from `deviceorientationabsolute` (Android) or `webkitCompassHeading` (iOS). The dial rotates to keep N at true north; the needle sits at the store's bearing. Without a heading, the dial stays fixed with north up.
