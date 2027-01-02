# Future features

- **Target RPM orientation & structured calibration runs:** estimate and display a suggested cadence (RPM) range as gentle rider orientation—for example, showing the RPM band where the current discrete resistance level lands squarely on the target heart rate (bridging the ~13–16 W / ~12–14 bpm gap between adjacent levels). Needs careful design so rider cadence adjustments and automatic level stepping do not fight each other, ideally informed by a few structured test runs recorded at fixed RPM and resistance levels.
- **Calmer P1 steady heart-rate control & live-power awareness:** give P1 Steady a comfort deadband and minimum dwell time (similar to `steps.js`) and account for actual bike-reported watts/cadence so discrete level bikes do not hunt between two adjacent levels every 30–45 s.
- **Verify v20–v22 on the real bike:** confirm new screens, passive ride recording (including the bike's built-in pulse `P18–P22` and watt `P23` programs), learned rider fit, and wattage training on the ET 6.
- **Wattage zones / FTP:** optional FTP setting so wattage training can offer power-zone shortcuts alongside heart-rate zones.
