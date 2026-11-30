# Fardriver Dash

Static Web Bluetooth dashboard for a Fardriver controller. Published on GitHub Pages:

https://heartwoodew.github.io/fardriver-dash/

Version 17 can apply a conservative base map to an **ND96850** (96 V class, 450 A line / 850 A phase hardware) over BLE. Owner: Alex.

**Write path verified on other Fardriver firmware only; backup first.**

## What a write does

The only keep-alive is `AA 13 EC 07 01 5F 10 EF`, sent on connect and every second. No PIN or binding commands are sent.

Apply base map downloads a JSON backup of every streamed param block, shows the current and new raw values, and writes only the allowlisted addresses to RAM. Each write is checked against the live stream (3 s). A fault in word `0xE3` (brake lever bit 15 ignored) or a missed read-back stops the sequence. Unsaved RAM reverts on power cycle.

Save to flash is a separate button. It writes a 6-byte date stamp to `0x22`, then `88 04` to `0xA0`. No other value is written to `0xA0`.

Restore backup writes the backed-up words for those same base-map addresses, with the same read-back checks.

These addresses are never written: phase offset `0x0C`, throttle calibration `0x08`, over-voltage `0x25`, temperature limits `0x84`/`0x85`, the power and regen curves, the PIN store, and `0xD1`.

## Speed

Road speed uses motor rpm ÷ internal gearbox (default 2.37) ÷ reduction ratio ÷ diff × tyre circumference. Set the internal gearbox to 1 if the reduction ratio already includes it. Pole pairs default to 5 (QS165 60H).

## Tests

```
node test/frame.test.js
```

The script checks the CRC, the verified word frame `AA C6 2F 2F 41 00 89 A0`, the hello frame, and that factory reset / PIN / other `88xx` payloads cannot be sent.
