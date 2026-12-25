/* Fardriver Dash rider helpers (v21).
   Pure kW, warning, fault, peak, alert, and log-event logic.
   Display-only: never writes controller registers.
*/
(function (root) {
  'use strict';

  const FAULTS = Object.freeze([
    'Motor hall sensor fault (check hall plug/wiring)',
    'Throttle fault (check throttle wiring / stuck throttle)',
    'Over-current protection restart',
    'Phase current surge protection',
    'Voltage protection (battery too high/low)',
    'Alarm/anti-theft protection',
    'Motor over-temperature',
    'Controller over-temperature',
    'Phase current overflow protection',
    'Phase zero-point error (needs re-learn?)',
    'Phase short protection',
    'Line current zero-point error',
    'MOSFET high-side fault',
    'MOSFET low-side fault',
    'MOE current protection'
  ]);
  const FAULT_MASK = 0x7FFF;
  const CURRENT_WARN = 0.85;
  const CURRENT_BAD = 0.95;
  const VOLT_WARN = 3;
  const VOLT_BAD = 1.5;
  const TEMP_WARN = 65;
  const TEMP_BAD = 80;
  const ALERT_COOLDOWN_MS = 8000;
  const THR_FULL = 1000;
  const PACK_LVC = Object.freeze({ 48: 39, 72: 60 });
  const SERIES_LVC = Object.freeze({
    '20S-NMC': 62.0,
    '21S-NMC': 65.1,
    '23S-LFP': 69.0,
    '24S-LFP': 72.0
  });

  function finite(x) {
    return typeof x === 'number' && Number.isFinite(x);
  }

  function numOrNull(x) {
    if (x == null || x === '') return null;
    const n = typeof x === 'number' ? x : Number(x);
    return Number.isFinite(n) ? n : null;
  }

  function powerKw(volts, amps) {
    if (!finite(volts) || !finite(amps)) return null;
    return volts * amps / 1000;
  }

  function formatKw(kw, digits) {
    if (!finite(kw)) return '—';
    const d = digits == null ? 2 : digits;
    if (kw < -0.005) return kw.toFixed(d) + ' kW regen';
    return kw.toFixed(d) + ' kW';
  }

  function clampedLineA(lineA, bms, lineMax) {
    let a = numOrNull(lineA);
    if (a == null) return null;
    const b = numOrNull(bms);
    if (b != null && b > 0) a = Math.min(a, 0.9 * b);
    const cap = numOrNull(lineMax);
    if (cap != null && cap > 0) a = Math.min(a, cap);
    return a;
  }

  function presetPeakKw(ratedV, lineA, bms, lineMax) {
    const v = numOrNull(ratedV);
    const a = clampedLineA(lineA, bms, lineMax);
    if (v == null || a == null) return null;
    return v * a / 1000;
  }

  function currentLevel(amps, limit) {
    if (!finite(amps) || !finite(limit) || limit <= 0) return 'ok';
    const ratio = Math.abs(amps) / limit;
    if (ratio >= CURRENT_BAD) return 'bad';
    if (ratio >= CURRENT_WARN) return 'warn';
    return 'ok';
  }

  function voltageLevel(volts, lvc) {
    if (!finite(volts) || !finite(lvc)) return 'ok';
    if (volts <= lvc + VOLT_BAD) return 'bad';
    if (volts <= lvc + VOLT_WARN) return 'warn';
    return 'ok';
  }

  function tempLevel(celsius) {
    if (!finite(celsius)) return 'ok';
    if (celsius >= TEMP_BAD) return 'bad';
    if (celsius >= TEMP_WARN) return 'warn';
    return 'ok';
  }

  function worstLevel() {
    let worst = 'ok';
    for (let i = 0; i < arguments.length; i++) {
      const lv = arguments[i];
      if (lv === 'bad') return 'bad';
      if (lv === 'warn') worst = 'warn';
    }
    return worst;
  }

  function lvcVolts(series, pack) {
    if (series && SERIES_LVC[series] != null) return SERIES_LVC[series];
    const key = String(pack || '72');
    return PACK_LVC[key] != null ? PACK_LVC[key] : PACK_LVC[72];
  }

  function phaseCap(phmax, modelPhaseMax) {
    const motor = numOrNull(phmax);
    const hw = numOrNull(modelPhaseMax);
    if (motor != null && motor > 0 && hw != null && hw > 0) return Math.min(motor, hw);
    if (motor != null && motor > 0) return motor;
    if (hw != null && hw > 0) return hw;
    return null;
  }

  function decodeFaults(bits) {
    const mask = (bits == null ? 0 : bits) & FAULT_MASK;
    const names = [];
    for (let i = 0; i < FAULTS.length; i++) {
      if (mask & (1 << i)) names.push(FAULTS[i]);
    }
    return names;
  }

  function faultBitsFromNames(names) {
    let bits = 0;
    const list = Array.isArray(names) ? names : [];
    for (let i = 0; i < FAULTS.length; i++) {
      if (list.indexOf(FAULTS[i]) >= 0) bits |= (1 << i);
    }
    return bits;
  }

  function throttlePct(thr, full) {
    if (!finite(thr)) return null;
    const max = finite(full) && full > 0 ? full : THR_FULL;
    return Math.max(0, Math.min(100, thr / max * 100));
  }

  function throttleVolts(thr, full) {
    const pct = throttlePct(thr, full);
    if (pct == null) return null;
    return 0.8 + (pct / 100) * 3.4;
  }

  function gearLabel(gear, rev, fwd) {
    const g = gear == null ? '—' : String(gear);
    if (rev) return 'Gear ' + g + ' · Reverse';
    if (fwd) return 'Gear ' + g + ' · Forward';
    return 'Gear ' + g + ' · Neutral';
  }

  function readyState(live, faults) {
    const list = Array.isArray(faults) ? faults.filter(Boolean) : [];
    if (list.length) return { ready: false, label: 'Fault', detail: list.join('; ') };
    if (!live) return { ready: false, label: 'Waiting', detail: 'No live controller data yet' };
    return { ready: true, label: 'Ready', detail: 'Controller is live and clear of faults' };
  }

  function emptySessionPeaks() {
    return {
      minV: null,
      maxV: null,
      sagV: null,
      peakKw: null,
      peakBattA: null,
      peakPhaseA: null,
      maxCt: null,
      maxMt: null
    };
  }

  function maxAbs(cur, next) {
    if (!finite(next)) return cur;
    const v = Math.abs(next);
    if (!finite(cur) || v > cur) return v;
    return cur;
  }

  function maxNum(cur, next) {
    if (!finite(next)) return cur;
    if (!finite(cur) || next > cur) return next;
    return cur;
  }

  function minNum(cur, next) {
    if (!finite(next)) return cur;
    if (!finite(cur) || next < cur) return next;
    return cur;
  }

  function updateSessionPeaks(peaks, live) {
    const p = peaks || emptySessionPeaks();
    const s = live || {};
    p.minV = minNum(p.minV, s.v);
    p.maxV = maxNum(p.maxV, s.v);
    if (finite(p.maxV) && finite(p.minV)) p.sagV = Math.max(0, p.maxV - p.minV);
    const kw = finite(s.kw) ? s.kw : powerKw(s.v, s.a);
    p.peakKw = maxAbs(p.peakKw, kw);
    p.peakBattA = maxAbs(p.peakBattA, s.a);
    p.peakPhaseA = maxAbs(p.peakPhaseA, s.pa);
    p.maxCt = maxNum(p.maxCt, s.ct);
    p.maxMt = maxNum(p.maxMt, s.mt);
    return p;
  }

  function sampleKw(sample) {
    if (!sample) return null;
    if (finite(sample.kw)) return sample.kw;
    return powerKw(sample.v, sample.a);
  }

  function eventStamp(sample, index) {
    return {
      index: index,
      t: sample && finite(sample.t) ? sample.t : null,
      e: sample && finite(sample.e) ? sample.e : null,
      v: sample ? numOrNull(sample.v) : null,
      a: sample ? numOrNull(sample.a) : null,
      pa: sample ? numOrNull(sample.pa) : null,
      kw: sampleKw(sample),
      ct: sample ? numOrNull(sample.ct) : null,
      mt: sample ? numOrNull(sample.mt) : null,
      faults: sample && sample.faults ? String(sample.faults) : ''
    };
  }

  function detectEvents(samples) {
    const list = Array.isArray(samples) ? samples : [];
    const events = [];
    if (!list.length) return events;
    let minV = null, minVi = 0;
    let peakA = null, peakAi = 0;
    let peakPa = null, peakPai = 0;
    let peakKw = null, peakKwi = 0;
    let prevFault = '';
    for (let i = 0; i < list.length; i++) {
      const s = list[i] || {};
      if (finite(s.v) && (minV == null || s.v < minV)) { minV = s.v; minVi = i; }
      if (finite(s.a) && (peakA == null || Math.abs(s.a) > peakA)) { peakA = Math.abs(s.a); peakAi = i; }
      if (finite(s.pa) && (peakPa == null || Math.abs(s.pa) > peakPa)) { peakPa = Math.abs(s.pa); peakPai = i; }
      const kw = sampleKw(s);
      if (finite(kw) && (peakKw == null || Math.abs(kw) > peakKw)) { peakKw = Math.abs(kw); peakKwi = i; }
      const fault = s.faults ? String(s.faults) : '';
      if (fault && fault !== prevFault) {
        events.push(Object.assign({ type: 'fault', label: 'Fault: ' + fault }, eventStamp(s, i)));
      }
      prevFault = fault;
    }
    if (minV != null) events.push(Object.assign({ type: 'minV', label: 'Min voltage ' + minV.toFixed(1) + ' V' }, eventStamp(list[minVi], minVi)));
    if (peakA != null) events.push(Object.assign({ type: 'peakA', label: 'Peak battery ' + peakA.toFixed(1) + ' A' }, eventStamp(list[peakAi], peakAi)));
    if (peakPa != null) events.push(Object.assign({ type: 'peakPa', label: 'Peak phase ' + peakPa.toFixed(1) + ' A' }, eventStamp(list[peakPai], peakPai)));
    if (peakKw != null) events.push(Object.assign({ type: 'peakKw', label: 'Peak ' + peakKw.toFixed(2) + ' kW' }, eventStamp(list[peakKwi], peakKwi)));
    events.sort((a, b) => a.index - b.index || String(a.type).localeCompare(String(b.type)));
    return events;
  }

  function nearestEvent(events, index, slack) {
    const list = Array.isArray(events) ? events : [];
    const gap = finite(slack) ? slack : 2;
    let best = null;
    let bestDist = Infinity;
    for (let i = 0; i < list.length; i++) {
      const d = Math.abs((list[i].index || 0) - index);
      if (d <= gap && d < bestDist) { best = list[i]; bestDist = d; }
    }
    return best;
  }

  function eventCallout(event, formatWhen) {
    if (!event) return '';
    const when = typeof formatWhen === 'function' ? formatWhen(event) : (event.e != null ? event.e.toFixed(1) + ' s' : '');
    const n = (x, d, u) => finite(x) ? x.toFixed(d) + u : '—';
    return [
      when,
      event.label || event.type,
      n(event.v, 1, ' V'),
      n(event.a, 1, ' A batt'),
      n(event.pa, 1, ' A phase'),
      finite(event.kw) ? formatKw(event.kw, 2) : '—',
      n(event.ct, 0, ' °C ctrl'),
      n(event.mt, 0, ' °C motor'),
      event.faults || 'No fault'
    ].filter(Boolean).join(' · ');
  }

  function emptyAlertState() {
    return { last: {}, armed: {} };
  }

  function alertDue(state, kind, level, nowMs, cooldownMs) {
    const s = state || emptyAlertState();
    if (!s.last) s.last = {};
    if (!s.armed) s.armed = {};
    const now = finite(nowMs) ? nowMs : Date.now();
    const cool = finite(cooldownMs) ? cooldownMs : ALERT_COOLDOWN_MS;
    const hot = level === 'warn' || level === 'bad';
    if (!hot) {
      s.armed[kind] = true;
      return { fire: false, state: s };
    }
    const rising = s.armed[kind] !== false;
    const last = s.last[kind];
    const cooled = !finite(last) || now - last >= cool;
    if (rising && cooled) {
      s.last[kind] = now;
      s.armed[kind] = false;
      return { fire: true, state: s, kind: kind, level: level };
    }
    s.armed[kind] = false;
    return { fire: false, state: s };
  }

  function liveWarnings(live, limits) {
    const s = live || {};
    const L = limits || {};
    const batt = currentLevel(s.a, L.bms);
    const phase = currentLevel(s.pa, L.phaseCap);
    const volt = voltageLevel(s.v, L.lvc);
    const ct = tempLevel(s.ct);
    const mt = tempLevel(s.mt);
    const fault = (Array.isArray(s.faults) && s.faults.length) || s.faultBits ? 'bad' : 'ok';
    return {
      batt: batt,
      phase: phase,
      volt: volt,
      ct: ct,
      mt: mt,
      fault: fault,
      worst: worstLevel(batt, phase, volt, ct, mt, fault)
    };
  }

  function pushFaultLog(log, entry) {
    const list = Array.isArray(log) ? log.slice() : [];
    if (!entry) return list;
    list.unshift(entry);
    if (list.length > 80) list.length = 80;
    return list;
  }

  function faultLogEntry(bits, names, nowMs) {
    const decoded = names && names.length ? names.slice() : decodeFaults(bits);
    if (!decoded.length) return null;
    const t = finite(nowMs) ? nowMs : Date.now();
    return {
      t: t,
      bits: (bits == null ? faultBitsFromNames(decoded) : bits) & FAULT_MASK,
      names: decoded,
      text: decoded.join('; ')
    };
  }

  const FDRide = {
    FAULTS: FAULTS,
    FAULT_MASK: FAULT_MASK,
    CURRENT_WARN: CURRENT_WARN,
    CURRENT_BAD: CURRENT_BAD,
    VOLT_WARN: VOLT_WARN,
    VOLT_BAD: VOLT_BAD,
    TEMP_WARN: TEMP_WARN,
    TEMP_BAD: TEMP_BAD,
    ALERT_COOLDOWN_MS: ALERT_COOLDOWN_MS,
    THR_FULL: THR_FULL,
    powerKw: powerKw,
    formatKw: formatKw,
    clampedLineA: clampedLineA,
    presetPeakKw: presetPeakKw,
    currentLevel: currentLevel,
    voltageLevel: voltageLevel,
    tempLevel: tempLevel,
    worstLevel: worstLevel,
    lvcVolts: lvcVolts,
    phaseCap: phaseCap,
    decodeFaults: decodeFaults,
    faultBitsFromNames: faultBitsFromNames,
    throttlePct: throttlePct,
    throttleVolts: throttleVolts,
    gearLabel: gearLabel,
    readyState: readyState,
    emptySessionPeaks: emptySessionPeaks,
    updateSessionPeaks: updateSessionPeaks,
    sampleKw: sampleKw,
    detectEvents: detectEvents,
    nearestEvent: nearestEvent,
    eventCallout: eventCallout,
    emptyAlertState: emptyAlertState,
    alertDue: alertDue,
    liveWarnings: liveWarnings,
    pushFaultLog: pushFaultLog,
    faultLogEntry: faultLogEntry
  };

  root.FDRide = FDRide;
  if (typeof module === 'object' && module.exports) module.exports = FDRide;
})(typeof globalThis !== 'undefined' ? globalThis : this);
