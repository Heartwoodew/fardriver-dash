# Fardriver Dash

Static Web Bluetooth dashboard for a Fardriver controller. Published on GitHub Pages:

https://heartwoodew.github.io/fardriver-dash/

Version 21 adds Drive Mode, a Daylight theme, colour-coded warnings, a session fault log, live kW / peak tiles, scroll-safe Setup steppers, and clickable log-chart event markers. Eco / Crawl / Trail / Full power presets remain for the **ND96850** (96 V class hardware, used here on a 72 V pack) and the **ND72450** (72 V, 200 A max line / 450 A max phase). Owner: Alex.

**Write path verified on other Fardriver firmware only; backup first. The write method is not yet tested on the ND72450.**

## Profiles

The Map tab selects the controller and a power preset. Switching either one disarms Apply, Restore, and Save, and refreshes the diff table. Trail is the v18 base map.

ND96850 keeps QS165 60H, 5 pole pairs, 72 V rated, 6500 rpm, line throttle, hill hold off, and the existing LVC options. Setup defaults stay 6.5:1 reduction, 3.909 diff, 2.55 m tyres, 200 A BMS, 30 A BMS charge, and 400 A motor phase.

| Preset | Line | Phase | Accel / decel | Brake regen |
| --- | --- | --- | --- | --- |
| Eco | 70 A | 160 A | 18 / 30 | 12 / 18 A |
| Crawl | 120 A | 240 A | 24 / 38 | 16 / 22 A |
| Trail | 180 A | 320 A | 32 / 48 | 20 / 28 A |
| Full | 195 A | 380 A | 38 / 54 | 22 / 28 A |

ND72450 uses the same four names with lower starter currents, still under 200 A line / 450 A phase, hill hold off:

| Preset | Line | Phase | Accel / decel | Brake regen |
| --- | --- | --- | --- | --- |
| Eco | 60 A | 140 A | 14 / 22 | 8 / 12 A |
| Crawl | 100 A | 220 A | 18 / 26 | 10 / 14 A |
| Trail | 150 A | 300 A | 20 / 30 | 12 / 16 A |
| Full | 190 A | 400 A | 26 / 36 | 14 / 18 A |

BMS and motor limits can only pull those currents down. Line current stays at or below 0.9× the BMS discharge setting. With the default 200 A BMS that cap is 180 A, so Full notes the clamp until the BMS field is high enough for the preset. Regen stays at or below the charge limit minus 2 A.

Pack series sets the low-voltage cutoff for either profile: 20S NMC 62.0 V, 21S NMC 65.1 V, 23S LFP 69.0 V, 24S LFP 72.0 V.

Each preset card shows approximate peak kW from rated voltage × the clamped line current.

## Ride view

**Drive Mode** hides the menus and fills the screen with speed, live kW, battery voltage and %, battery and phase amps, controller and motor temps, the active preset, and a REC dot while logging. Landscape rotation uses a compact grid. Exit returns to the normal dash.

**Daylight** is a high-contrast light theme for bright sun. The choice is stored in this browser.

Live tiles turn amber then red as battery current nears the BMS limit, phase current nears the motor/controller cap, voltage nears the configured LVC, or controller/motor temperature reaches 65 °C / 80 °C. Those temperature colours are display-only and never write controller temp-limit registers.

Optional **Alerts** beep (Web Audio) and vibrate, with a cooldown so a held warning does not spam.

The Dash also shows Inputs / Diagnostics (throttle bar, brake, gear/direction, ready/fault), a timestamped Fault log, and MIN / LIVE / MAX session peaks with Reset peaks.

Setup numbers use − / + steppers and tap-to-edit so a scroll cannot bump a value. Changing a Setup value still disarms Apply, Restore, and Save.

## What a write does

The only keep-alive is `AA 13 EC 07 01 5F 10 EF`, sent on connect and every second. No PIN or binding commands are sent.

On a real connection (not demo), the first time all 31 param blocks have been captured the page stores that original snapshot and downloads `fardriver-original-….json`, before any write. The snapshot stays in this browser. If the browser blocks the automatic download, tap Download original backup. Restore original writes those base-map words back. Demo mode never overwrites that snapshot.

Apply base map downloads a JSON backup of every streamed param block, shows the current and new raw values, and writes only the allowlisted addresses to RAM. It still refuses to write until the controller is connected, a pack series is selected, the four confirmations are ticked, there are no faults, and a full backup is captured. The first press arms the write. The second press sends it. Each write is checked against the live stream (3 s). A fault in word `0xE3` (brake lever bit 15 ignored) or a missed read-back stops the sequence. Unsaved RAM reverts on power cycle.

Save to flash is a separate button. It writes a 6-byte date stamp to `0x22`, then `88 04` to `0xA0`. No other value is written to `0xA0`.

Restore original writes the saved original snapshot back to those same base-map addresses, with the same read-back checks. Until an original snapshot exists, Restore backup uses the latest saved backup.

These addresses are never written: phase offset `0x0C`, throttle calibration `0x08`, over-voltage `0x25`, temperature limits `0x84`/`0x85`, the power and regen curves, the PIN store, and `0xD1`.

## Datalog

Auto-record is on by default. Demo mode or a real Bluetooth connection starts a log, and the run is saved when the session ends. Start / Stop remains as a manual override: Stop pauses the current run, and Start resumes it. Empty sessions with no samples are not saved. The red REC bar stays visible on every tab and shows elapsed time and sample count. Samples are taken at 8 Hz. If a run grows past the in-memory cap, the log downsamples and keeps recording so a long trail run stays responsive.

Completed runs are stored in this browser (IndexedDB, with a localStorage fallback). Logs older than 7 days are deleted on startup, when the Logs tab opens, and when a new run is saved. The Logs tab lists each remaining run with date, duration, controller, power preset, sample count, and peak stats. Open a run to see peak cards and a touch chart, then export CSV or JSON. CSV filenames look like `fardriver-log-nd96850-trail-YYYYMMDD-HHMM.csv`.

The chart plots clickable markers for fault trips, minimum voltage, peak battery current, peak phase current, and peak kW. Tap a marker or an event pill to jump the scrub cursor to that second.

Datalogging only reads the live stream. It does not write controller settings.

## Speed

Road speed uses motor rpm ÷ internal gearbox (default 2.37) ÷ reduction ratio ÷ diff × tyre circumference. Set the internal gearbox to 1 if the reduction ratio already includes it. Pole pairs default to 5 (QS165 60H).

## Tests

```
node test/frame.test.js
node test/datalog.test.js
node test/ride.test.js
```

The frame script checks the CRC, the verified word frame `AA C6 2F 2F 41 00 89 A0`, the hello frame, every ND96850 and ND72450 power preset, the never-write allowlist, and that the original-settings backup runs once on a full real capture and never from demo mode. Factory reset / PIN / other `88xx` payloads cannot be sent.

The datalog script checks 8 Hz sampling, the sample cap, peak stats, CSV escaping and filenames, storage serialization, auto-record start/stop, and 7-day retention.

The ride script checks kW math, preset peak kW, warning thresholds, fault decoding, session peaks, alert cooldown, and log event markers.
