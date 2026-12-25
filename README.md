# Rooting

**English** · [Ελληνικά](README.el.md)

A route planner I built for my own work as a courier in Heraklion, Crete. It turns the day's delivery list into the fastest order and guides me from stop to stop by voice.

**[Open the live demo](https://antonisladianos.github.io/Rooting-App/demo/)**: no sign-up, no API key, no location permission. All demo data is fictional.

![The demo in a browser](docs/screenshots/desktop.png)

## The problem

A courier gets dozens of stops a day inside the company's app, which has no export. Typing each address into a map takes a long time, and working out a good order by hand is harder still. Addresses are often misspelled or land on the wrong spot, and there is little time to look at a phone while driving.

## What it does

| Best order | Voice navigation | Reads screenshots |
|---|---|---|
| ![Optimized route](docs/screenshots/route.png) | ![Navigation](docs/screenshots/navigation.png) | ![Reading delivery cards](docs/screenshots/reading.png) |

- **Reads the list for you**, from screenshots or a screen recording. It extracts name, address, phone and parcel count, and counts a card seen in two images once.
- **Finds the order** from real driving times, with pickup time windows, "first" and "last" stops, and a chosen end point.
- **Navigates inside the app**, turn by turn in Greek. It says which side of the street the stop is on and goes quiet during phone calls.
- **Tracks the day**: delivered, or failed with a reason, even for one customer out of several at the same address.
- **Remembers corrections**: move a pin once and that address is right next time.

| One of two customers absent | Day report |
|---|---|
| ![Choosing who did not receive](docs/screenshots/two-customers.png) | ![Day report](docs/screenshots/report.png) |

## How it works

Plain HTML, CSS and JavaScript, with no framework, build step or backend. It installs on the iPhone home screen as a PWA.

| File | Role |
|---|---|
| `solver.js` | Route order: exact for a few stops, otherwise iterated local search (2-opt, Or-opt, double-bridge) with time windows |
| `ocr.js` | Turns recognised text into stops, removes duplicates and repairs common misreadings |
| `video.js` | Tracks how the list scrolls in a recording and keeps only the frames needed to cover it |
| `navigate.js` | Turn-by-turn navigation, rerouting and speech |
| `geo.js`, `mapview.js` | Address matching, and one interface over two maps (Leaflet and Google) |
| `app.js`, `sw.js` | Interface and state, app cache and updates |
| `demo.js` | Demo mode, with its own storage and a simulated car |

It works with free services: OpenStreetMap, OSRM, Photon, Nominatim, and Tesseract running on the device. A driver can add their own Google key for better addresses, maps and reading. The app counts usage and asks before going past its monthly limits.

### Privacy

There is no server of mine and no account. Stops, customer details and the optional Google key are stored on the phone. Addresses and coordinates go to the map services above to be found and routed. Screenshots are read on the device, unless the driver turns on Google reading.

### Limits

- The interface is in Greek and tuned for Greek addresses and one delivery-card layout.
- It is built for iPhone. Maps, address search and routing need a connection.
- The free routing and search servers are shared, so they suit a few users, not a fleet.

## Run it

```bash
python3 -m http.server 8000   # then open http://localhost:8000/?demo
```

Tests use fictional data only:

```bash
node tests/run.js             # delivery-card parsing
node tests/e2e.js             # the app in a real browser (needs Playwright)
node docs/screenshots.js      # recreates the images above from the demo
```

## How it was made

I set the requirements, used it on real routes and reported what went wrong. The code was written with [Claude Code](https://claude.com/claude-code).

Map data © OpenStreetMap contributors.
