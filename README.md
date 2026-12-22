# Pulse Cruise

**Open the app: https://semueller.github.io/pulse-cruise/** (Chrome on Android or desktop)

Heart rate cruise control for exercise bikes with standard Bluetooth control (FTMS). Runs in Chrome; no account, no server, no tracking.

- Run locally: `python3 -m http.server 8765 --bind 127.0.0.1`, then open http://localhost:8765 in Chrome.
- On a phone, open the link above, then Chrome menu > Add to Home screen. Hosting your own copy needs HTTPS.
- Tests: `npm test`

`protocol.js` message formats · `controller.js` heart rate control · `ble.js` connections · `app.js` interface · `totals.js` ride summary · `history.js` trend and CSV · `past.js`, `charts.js`, `storage.js` past rides · `simulator.js` demo and test rider

Tested on a Christopeit ET 6: effort control, console level changes and start/stop sync both ways. Its Reset button does nothing while Bluetooth is connected.

## Your data

Rides stay in the browser. Export CSV writes one row per 5 seconds, all rides in one file; Import CSV restores it without overwriting anything.
`pandas.read_csv("pulse-cruise-2026-12-22.csv", parse_dates=["ride_start"])` (times are UTC; rides from before curves were saved have a single row with their totals).

Not a medical device. Keep the page open and visible while riding: if the connection or browser dies, the bike stays at its last setting.
