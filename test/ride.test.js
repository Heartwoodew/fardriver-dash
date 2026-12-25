/* Rider helpers: kW, warnings, faults, peaks, alerts, event markers. Run: node test/ride.test.js */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const FDRide = require('../ride.js');

let n = 0;
function check(cond, msg) {
  assert.ok(cond, msg);
  n++;
}

check(Math.abs(FDRide.powerKw(72, 100) - 7.2) < 1e-9, 'kW is V × A / 1000');
check(Math.abs(FDRide.powerKw(72, -20) + 1.44) < 1e-9, 'regen kW is negative');
check(FDRide.powerKw(null, 10) == null && FDRide.powerKw(72, null) == null, 'kW needs both voltage and current');
check(FDRide.formatKw(-1.44, 2) === '-1.44 kW regen', 'regen format is explicit');
check(FDRide.formatKw(7.2, 2) === '7.20 kW', 'drive kW format');

check(FDRide.clampedLineA(195, 200, 450) === 180, 'Full line clamps to 0.9× BMS');
check(FDRide.clampedLineA(180, 200, 200) === 180, 'Trail stays at 180 A under a 200 A BMS');
check(FDRide.clampedLineA(150, 200, 200) === 150, 'ND72450 Trail stays under the hardware line cap');
check(Math.abs(FDRide.presetPeakKw(72, 180, 200, 450) - 12.96) < 1e-9, 'Trail peak kW is 72 V × 180 A');
check(Math.abs(FDRide.presetPeakKw(72, 195, 200, 450) - 12.96) < 1e-9, 'Full peak kW uses the clamped line current');
check(Math.abs(FDRide.presetPeakKw(72, 70, 200, 450) - 5.04) < 1e-9, 'Eco peak kW is 72 V × 70 A');

check(FDRide.currentLevel(160, 200) === 'ok', '80% of BMS is still normal');
check(FDRide.currentLevel(170, 200) === 'warn', '85% of BMS is amber');
check(FDRide.currentLevel(190, 200) === 'bad', '95% of BMS is red');
check(FDRide.currentLevel(-190, 200) === 'bad', 'regen current uses absolute amps');
check(FDRide.currentLevel(100, 0) === 'ok', 'missing current limit stays normal');

check(FDRide.voltageLevel(66, 62) === 'ok', 'voltage well above LVC is normal');
check(FDRide.voltageLevel(64.9, 62) === 'warn', 'within +3 V of LVC is amber');
check(FDRide.voltageLevel(63.4, 62) === 'bad', 'within +1.5 V of LVC is red');
check(FDRide.voltageLevel(62, 62) === 'bad', 'at LVC is red');
check(FDRide.lvcVolts('20S-NMC', '72') === 62, 'series LVC wins over pack class');
check(FDRide.lvcVolts('', '48') === 39 && FDRide.lvcVolts('', '72') === 60, 'pack class LVC fallback');

check(FDRide.tempLevel(64) === 'ok' && FDRide.tempLevel(65) === 'warn' && FDRide.tempLevel(80) === 'bad', 'temp display thresholds');
check(FDRide.phaseCap(400, 850) === 400 && FDRide.phaseCap(500, 450) === 450, 'phase cap is the tighter of motor and controller');

const hall = FDRide.decodeFaults(0x0001);
check(hall.length === 1 && /hall/i.test(hall[0]), 'bit 0 decodes as hall fault');
const motorHot = FDRide.decodeFaults(0x0040);
check(motorHot.length === 1 && /Motor over-temperature/.test(motorHot[0]), 'bit 6 decodes as motor over-temp');
check(FDRide.decodeFaults(0x8000).length === 0, 'brake bit 15 is not a fault');
check(FDRide.decodeFaults(0x0041).length === 2, 'multiple fault bits decode together');
check(FDRide.faultBitsFromNames(motorHot) === 0x0040, 'fault names round-trip to bits');

check(FDRide.throttlePct(0) === 0 && FDRide.throttlePct(500) === 50 && FDRide.throttlePct(1000) === 100, 'throttle percent uses a 1000-count full scale');
check(FDRide.throttlePct(2000) === 100, 'throttle percent clamps at 100');
check(Math.abs(FDRide.throttleVolts(0) - 0.8) < 1e-9 && Math.abs(FDRide.throttleVolts(1000) - 4.2) < 1e-9, 'throttle voltage maps 0–100% onto 0.8–4.2 V');
check(FDRide.gearLabel(3, 0, 1) === 'Gear 3 · Forward' && FDRide.gearLabel(1, 1, 0) === 'Gear 1 · Reverse', 'gear and direction labels');
check(FDRide.readyState(true, []).ready === true && FDRide.readyState(true, ['Motor over-temperature']).label === 'Fault', 'ready vs fault state');
check(FDRide.readyState(false, []).label === 'Waiting', 'no live data is waiting');

let peaks = FDRide.emptySessionPeaks();
peaks = FDRide.updateSessionPeaks(peaks, { v: 78.4, a: 42.5, pa: 110, kw: 3.332, ct: 41, mt: 55 });
peaks = FDRide.updateSessionPeaks(peaks, { v: 74.1, a: -20, pa: 80, kw: -1.482, ct: 48, mt: 61 });
check(peaks.minV === 74.1 && peaks.maxV === 78.4, 'session peaks track min/max voltage');
check(Math.abs(peaks.sagV - 4.3) < 1e-9, 'session sag is max minus min voltage');
check(peaks.peakKw === 3.332, 'peak kW uses absolute power so regen still counts');
check(peaks.peakBattA === 42.5 && peaks.peakPhaseA === 110, 'peak battery and phase amps');
check(peaks.maxCt === 48 && peaks.maxMt === 61, 'peak controller and motor temps');
peaks = FDRide.emptySessionPeaks();
check(peaks.minV == null && peaks.peakKw == null, 'reset peaks clears the session');

const samples = [
  { t: 1000, e: 0, v: 78, a: 10, pa: 20, kw: 0.78, ct: 40, mt: 50, faults: '' },
  { t: 1125, e: 0.125, v: 76, a: 80, pa: 140, kw: 6.08, ct: 44, mt: 55, faults: '' },
  { t: 1250, e: 0.25, v: 74.2, a: 40, pa: 90, kw: 2.968, ct: 46, mt: 58, faults: 'Motor over-temperature' },
  { t: 1375, e: 0.375, v: 75, a: 20, pa: 50, kw: 1.5, ct: 45, mt: 57, faults: 'Motor over-temperature' }
];
const events = FDRide.detectEvents(samples);
check(events.some(e => e.type === 'fault' && e.index === 2), 'fault trip is marked at the first faulted sample');
check(events.filter(e => e.type === 'fault').length === 1, 'a held fault is one trip, not every sample');
check(events.some(e => e.type === 'minV' && e.index === 2 && e.v === 74.2), 'min voltage marker');
check(events.some(e => e.type === 'peakA' && e.index === 1 && e.a === 80), 'peak battery current marker');
check(events.some(e => e.type === 'peakPa' && e.index === 1), 'peak phase current marker');
check(events.some(e => e.type === 'peakKw' && e.index === 1), 'peak kW marker');
check(FDRide.detectEvents([]).length === 0, 'empty run has no markers');
const near = FDRide.nearestEvent(events, 2, 1);
check(near && near.index === 2, 'nearest event finds the marker at the scrub index');
const callout = FDRide.eventCallout(events.find(e => e.type === 'fault'), e => e.e.toFixed(2) + ' s');
check(/0\.25 s/.test(callout) && /Motor over-temperature/.test(callout) && /74\.2 V/.test(callout) && /kW/.test(callout), 'callout includes time, fault, voltage, and kW');

let alerts = FDRide.emptyAlertState();
let due = FDRide.alertDue(alerts, 'fault', 'bad', 1000, 8000);
check(due.fire === true, 'first fault warning fires');
alerts = due.state;
due = FDRide.alertDue(alerts, 'fault', 'bad', 2000, 8000);
check(due.fire === false, 'held fault does not retrigger immediately');
due = FDRide.alertDue(alerts, 'fault', 'ok', 3000, 8000);
check(due.fire === false, 'clearing the warning does not beep');
alerts = due.state;
due = FDRide.alertDue(alerts, 'fault', 'bad', 4000, 8000);
check(due.fire === false, 'cooldown still blocks a bounce inside 8 s');
due = FDRide.alertDue(alerts, 'fault', 'ok', 10000, 8000);
alerts = due.state;
due = FDRide.alertDue(alerts, 'fault', 'bad', 10000, 8000);
check(due.fire === true, 'a new rising edge after cooldown fires again');

const warn = FDRide.liveWarnings(
  { v: 63.2, a: 190, pa: 390, ct: 81, mt: 66, faults: ['Motor over-temperature'] },
  { bms: 200, phaseCap: 400, lvc: 62 }
);
check(warn.batt === 'bad' && warn.phase === 'bad' && warn.volt === 'bad' && warn.ct === 'bad' && warn.mt === 'warn' && warn.fault === 'bad', 'live warning bundle');
check(warn.worst === 'bad', 'worst level is red when any channel is red');

let log = [];
const entry = FDRide.faultLogEntry(0x40, null, 1_700_000_000_000);
check(entry && /Motor over-temperature/.test(entry.text), 'fault log entry uses plain English');
log = FDRide.pushFaultLog(log, entry);
log = FDRide.pushFaultLog(log, FDRide.faultLogEntry(0x01, null, 1_700_000_001_000));
check(log.length === 2 && /hall/i.test(log[0].text), 'fault log is newest first');
check(FDRide.faultLogEntry(0, [], 1) == null, 'healthy status does not create a fault row');

const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const app = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
check(html.includes('id="btDrive"') && html.includes('id="btDriveExit"') && html.includes('id="drive"'), 'Drive Mode controls exist');
check(html.includes('id="btTheme"') && html.includes('Daylight'), 'Daylight toggle exists');
check(html.includes('id="alerts"') && html.includes('id="btPeakReset"') && html.includes('id="faultlog"'), 'alerts, peak reset, and fault log exist');
check(html.includes('id="diagcard"') && html.includes('id="thrbar"') && html.includes('id="sesspeaks"'), 'diagnostics and session peaks exist');
check(html.includes('id="logevents"') && html.includes('id="logcallout"'), 'chart event pills and callout exist');
check(html.includes('class="step"') && html.includes('id="bms"') && html.includes('readonly'), 'Setup uses locked steppers');
check(html.includes('ride.js?v=21') && html.includes('app.js?v=21'), 'html loads v21 scripts');
check(app.includes('FDRide.detectEvents') && app.includes('FDRide.liveWarnings') && app.includes('navigator.vibrate'), 'app wires markers, warnings, and vibration');
check(app.includes('function setDrive') && app.includes("applyTheme") && app.includes('fd_theme'), 'app wires Drive Mode and theme persistence');
check(!html.includes('type="range"'), 'no range sliders that can drag while scrolling');

console.log('ok ' + n + ' checks');
