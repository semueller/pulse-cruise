# Pulse Cruise

**Open the app: https://semueller.github.io/pulse-cruise/** (Chrome on Android or desktop)

Heart rate cruise control for exercise bikes with standard Bluetooth control (FTMS). Runs in Chrome; no account, no server, no tracking.

| Steady ride | Pick a program | Intervals |
|:---:|:---:|:---:|
| <img src="docs/steady.png" width="250" alt="Steady ride: live heart rate above a single target in zone 2, with heart rate and effort charts"> | <img src="docs/programs.png" width="250" alt="Program picker: 13 bar shapes, with the range set from zone 1 to zone 3"> | <img src="docs/intervals.png" width="250" alt="Interval ride: heart rate swinging between zone 2 and zone 4 along the dashed plan"> |

Screenshots from the built-in demo with a simulated rider.

- Run locally: `python3 -m http.server 8765 --bind 127.0.0.1`, then open http://localhost:8765 in Chrome.
- On a phone, open the link above, then Chrome menu > Add to Home screen. Hosting your own copy needs HTTPS.
- Tests: `npm test`

`protocol.js` message formats · `controller.js` steady heart rate · `steps.js` program control · `programs.js` training programs · `zones.js` heart rate zones · `ble.js` connections · `app.js` interface · `totals.js` ride summary · `history.js` trend and CSV · `past.js`, `charts.js`, `storage.js` past rides · `simulator.js` demo and test rider

Tested on a Christopeit ET 6: effort control, console level changes and start/stop sync both ways. Its Reset button does nothing while Bluetooth is connected.

## Programs

P1 holds one heart rate. P2 to P13 are the shapes printed on the ET 6 console, with each bar read as a heart rate between your min and max instead of a resistance. Pick the range directly or by zone; zones are worked out from lactate threshold or maximum heart rate and can be edited to match the watch.

Each bar gets one steady effort, chosen so that heart rate should settle near the bar. It changes within a bar only when heart rate is about to leave the range, so heart rate follows the shape loosely. A narrow range leaves few resistance levels to choose from.

A program starts with a warm-up at a fixed effort. Its clock runs once heart rate reaches the first bar. After the last bar comes a cooldown until you stop.

If the bike's cadence reading freezes, its brake may have stopped following too. The app then goes to the easiest level and says so.

## Your data

Rides stay in the browser. Export CSV writes one row per 5 seconds, all rides in one file; Import CSV restores it without overwriting anything.
`pandas.read_csv("pulse-cruise-2026-12-22.csv", parse_dates=["ride_start"])` (times are UTC; rides from before curves were saved have a single row with their totals).

Not a medical device. Keep the page open and visible while riding: if the connection or browser dies, the bike stays at its last setting.
