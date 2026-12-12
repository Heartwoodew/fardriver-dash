# Fardriver Dash

Static Web Bluetooth dashboard for a Fardriver controller. Published on GitHub Pages:

https://heartwoodew.github.io/fardriver-dash/

Version 18 can apply a conservative base map to an **ND96850** (96 V class, 450 A line / 850 A phase hardware) or an **ND72450** (72 V, 200 A max line / 450 A max phase) over BLE. Owner: Alex.

**Write path verified on other Fardriver firmware only; backup first. The write method is not yet tested on the ND72450.**

## Profiles

The Map tab selects the controller profile. Switching profile disarms Apply, Restore, and Save, and refreshes the diff table.

ND96850 keeps the rock-crawler map: QS165 60H, 5 pole pairs, 180 A line, 320 A phase, 72 V rated, 6500 rpm, line throttle, accel 32, decel 48, brake-only regen 20/28 A, hill hold off. Setup defaults stay 6.5:1 reduction, 3.909 diff, and 2.55 m tyres.

ND72450 uses a lower starter: 150 A line, 300 A phase, 72 V rated, accel 20, decel 30, brake-only regen 12/16 A, hill hold off. BMS and motor limits can only pull those currents down. Line current stays at or below 150 A and the 200 A hardware ceiling. Phase current stays at or below 300 A and the 450 A hardware ceiling. Regen stays at or below 12/16 A.

Pack series sets the low-voltage cutoff for either profile: 20S NMC 62.0 V, 21S NMC 65.1 V, 23S LFP 69.0 V, 24S LFP 72.0 V.

## What a write does

The only keep-alive is `AA 13 EC 07 01 5F 10 EF`, sent on connect and every second. No PIN or binding commands are sent.

On a real connection (not demo), the first time all 31 param blocks have been captured the page stores that original snapshot and downloads `fardriver-original-….json`, before any write. The snapshot stays in this browser. If the browser blocks the automatic download, tap Download original backup. Restore original writes those base-map words back.

Apply base map downloads a JSON backup of every streamed param block, shows the current and new raw values, and writes only the allowlisted addresses to RAM. It still refuses to write until the controller is connected, a pack series is selected, the four confirmations are ticked, there are no faults, and a full backup is captured. The first press arms the write. The second press sends it. Each write is checked against the live stream (3 s). A fault in word `0xE3` (brake lever bit 15 ignored) or a missed read-back stops the sequence. Unsaved RAM reverts on power cycle.

Save to flash is a separate button. It writes a 6-byte date stamp to `0x22`, then `88 04` to `0xA0`. No other value is written to `0xA0`.

Restore original writes the saved original snapshot back to those same base-map addresses, with the same read-back checks. Until an original snapshot exists, Restore backup uses the latest saved backup.

These addresses are never written: phase offset `0x0C`, throttle calibration `0x08`, over-voltage `0x25`, temperature limits `0x84`/`0x85`, the power and regen curves, the PIN store, and `0xD1`.

## Speed

Road speed uses motor rpm ÷ internal gearbox (default 2.37) ÷ reduction ratio ÷ diff × tyre circumference. Set the internal gearbox to 1 if the reduction ratio already includes it. Pole pairs default to 5 (QS165 60H).

## Tests

```
node test/frame.test.js
```

The script checks the CRC, the verified word frame `AA C6 2F 2F 41 00 89 A0`, the hello frame, the ND96850 and ND72450 maps, the never-write allowlist, and that the original-settings backup runs once on a full real capture and never from demo mode. Factory reset / PIN / other `88xx` payloads cannot be sent.
