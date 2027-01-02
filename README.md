# Pulse Cruise

**Open the app: https://semueller.github.io/pulse-cruise/** (Chrome on Android or desktop)

Heart rate cruise control for exercise bikes with standard Bluetooth control (FTMS). Runs in Chrome; no account, no server, no tracking.

<img src="docs/upright.png" width="760" alt="Three phone screens: planning a ride with zones, range and program; the ride itself with heart rate, goal, time left in the bar, level buttons and a chart; the program picker">

<img src="docs/landscape.png" width="560" alt="The ride screen in landscape: numbers and level buttons on the left, the chart on the right">

Screenshots from the built-in demo with a simulated rider.

- Run locally: `python3 -m http.server 8765 --bind 127.0.0.1`, then open http://localhost:8765 in Chrome.
- On a phone, open the link above, then Chrome menu > Add to Home screen. Hosting your own copy needs HTTPS.
- Tests: `npm test`

`protocol.js` message formats · `controller.js` steady heart rate · `steps.js` program control · `watts.js` wattage control · `fit.js` rider model fit · `programs.js` training programs · `zones.js` heart rate zones · `ble.js` connections · `app.js` interface · `live.js` ride screen · `totals.js` ride summary · `history.js` CSV backup · `trends.js` fitness & volume trends · `past.js`, `charts.js`, `storage.js` past rides · `simulator.js` demo and test rider

Tested on a Christopeit ET 6: effort control, console level changes and start/stop sync both ways. Its Reset button does nothing while Bluetooth is connected.

## Programs

P1 holds one target. P2 to P13 are the shapes printed on the ET 6 console. You can train by **Heart rate** (each bar maps between your min and max bpm; pick directly or by zone), train by **Watts** (each bar aims for a wattage target while your heart-rate safety limit stays active, with a dual-axis watts and heart-rate chart), or **Record** passively (log heart rate, watts, resistance level, cadence and distance without sending commands, e.g. to record a free ride or a program running on the bike console).

In heart-rate mode, each bar gets one steady effort, chosen so that heart rate should settle near the bar, and your heart-rate response (bpm/W, lag, delay) is refined automatically from your saved rides. It changes within a bar only when heart rate is about to leave the range, so heart rate follows the shape loosely. A narrow range leaves few resistance levels to choose from.

A program starts with a warm-up at a fixed effort. Its clock runs once heart rate reaches the first bar. After the last bar comes a cooldown until you finish, or add another cycle. You can also start the program or the cooldown early.

Change the level with − and + on the screen or on the bike. In a program it then holds until the goal changes. The app still eases it when heart rate is about to pass your max, and the safety limit always wins.

If the bike's cadence reading freezes, its brake may have stopped following too. The app then goes to the easiest level and says so.

## Your data

Rides stay in the browser. Export CSV writes one row per 5 seconds, all rides in one file; Import CSV restores it without overwriting anything.
`pandas.read_csv("pulse-cruise-2026-12-22.csv", parse_dates=["ride_start"])` (times are UTC; rides from before curves were saved have a single row with their totals).

Not a medical device. Keep the page open and visible while riding: if the connection or browser dies, the bike stays at its last setting.
