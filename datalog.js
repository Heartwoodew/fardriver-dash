/* Fardriver Dash datalog helpers (v21).
   Pure recording, peak, CSV, and storage-serialization logic.
   Sampling never writes to the controller.
*/
(function (root) {
  'use strict';

  const SAMPLE_HZ = 8;
  const SAMPLE_MS = Math.round(1000 / SAMPLE_HZ);
  const MAX_SAMPLES = 28800; // 1 hour at 8 Hz before the first downsample
  const MAX_LOGS = 40;
  const RETAIN_MS = 7 * 24 * 60 * 60 * 1000;
  const AUTO_RECORD_DEFAULT = true;
  const STORE_VERSION = 1;
  const CSV_COLUMNS = Object.freeze([
    'timestamp', 'elapsed_s', 'voltage_v', 'battery_a', 'phase_a',
    'rpm', 'speed_kmh', 'throttle', 'controller_c', 'motor_c', 'soc',
    'power_kw', 'gear', 'reverse', 'brake', 'faults'
  ]);

  function finite(x) {
    return typeof x === 'number' && Number.isFinite(x);
  }

  function numOrNull(x) {
    if (x == null || x === '') return null;
    const n = typeof x === 'number' ? x : Number(x);
    return Number.isFinite(n) ? n : null;
  }

  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function isoStamp(ms) {
    const d = new Date(ms);
    if (isNaN(d.getTime())) return '';
    return d.toISOString();
  }

  function localParts(ms) {
    const d = new Date(ms);
    if (isNaN(d.getTime())) return null;
    return {
      y: d.getFullYear(),
      mo: pad2(d.getMonth() + 1),
      da: pad2(d.getDate()),
      h: pad2(d.getHours()),
      mi: pad2(d.getMinutes()),
      s: pad2(d.getSeconds())
    };
  }

  function formatDuration(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    if (h) return h + ':' + pad2(m) + ':' + pad2(r);
    return pad2(m) + ':' + pad2(r);
  }

  function formatWhen(ms) {
    const p = localParts(ms);
    if (!p) return '';
    return p.y + '-' + p.mo + '-' + p.da + ' ' + p.h + ':' + p.mi;
  }

  function slug(s) {
    return String(s || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '')
      .slice(0, 24) || 'log';
  }

  function emptyPeaks() {
    return {
      peakBattA: null,
      peakPhaseA: null,
      minV: null,
      maxV: null,
      sagV: null,
      maxCt: null,
      maxMt: null,
      maxRpm: null,
      maxKmh: null,
      minSoc: null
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

  function updatePeaks(peaks, sample) {
    const p = peaks || emptyPeaks();
    if (!sample) return p;
    p.peakBattA = maxAbs(p.peakBattA, sample.a);
    p.peakPhaseA = maxAbs(p.peakPhaseA, sample.pa);
    p.minV = minNum(p.minV, sample.v);
    p.maxV = maxNum(p.maxV, sample.v);
    p.maxCt = maxNum(p.maxCt, sample.ct);
    p.maxMt = maxNum(p.maxMt, sample.mt);
    p.maxRpm = maxNum(p.maxRpm, sample.rpm);
    p.maxKmh = maxNum(p.maxKmh, sample.kmh);
    p.minSoc = minNum(p.minSoc, sample.soc);
    if (finite(p.maxV) && finite(p.minV)) p.sagV = Math.max(0, p.maxV - p.minV);
    return p;
  }

  function computePeaks(samples) {
    const p = emptyPeaks();
    if (!Array.isArray(samples)) return p;
    for (let i = 0; i < samples.length; i++) updatePeaks(p, samples[i]);
    return p;
  }

  function shouldSample(lastMs, nowMs, intervalMs) {
    const gap = Number(intervalMs) > 0 ? Number(intervalMs) : SAMPLE_MS;
    if (!finite(nowMs)) return false;
    if (!finite(lastMs)) return true;
    return nowMs - lastMs >= gap - 1;
  }

  function downsample(samples) {
    if (!Array.isArray(samples) || samples.length < 2) return Array.isArray(samples) ? samples.slice() : [];
    const out = [];
    for (let i = 0; i < samples.length; i += 2) out.push(samples[i]);
    const last = samples[samples.length - 1];
    if (out[out.length - 1] !== last) out.push(last);
    return out;
  }

  function applyCap(state) {
    const samples = state && Array.isArray(state.samples) ? state.samples : [];
    let intervalMs = state && finite(state.intervalMs) ? state.intervalMs : SAMPLE_MS;
    let capped = !!(state && state.capped);
    let next = samples;
    while (next.length > MAX_SAMPLES) {
      next = downsample(next);
      intervalMs *= 2;
      capped = true;
    }
    return { samples: next, intervalMs: intervalMs, capped: capped, sampleCount: next.length };
  }

  function snapshotSample(live, startedMs, nowMs) {
    const src = live || {};
    const t = finite(nowMs) ? nowMs : Date.now();
    const start = finite(startedMs) ? startedMs : t;
    const faults = Array.isArray(src.faults) ? src.faults.filter(Boolean).join('; ') : (src.faults ? String(src.faults) : '');
    return {
      t: t,
      e: Math.max(0, (t - start) / 1000),
      v: numOrNull(src.v),
      a: numOrNull(src.a),
      pa: numOrNull(src.pa),
      rpm: numOrNull(src.rpm),
      kmh: numOrNull(src.kmh),
      thr: numOrNull(src.thr),
      ct: numOrNull(src.ct),
      mt: numOrNull(src.mt),
      soc: numOrNull(src.soc),
      kw: numOrNull(src.kw),
      gear: src.gear == null ? null : src.gear,
      rev: src.rev ? 1 : 0,
      brake: src.brake ? 1 : 0,
      faults: faults
    };
  }

  function newId(nowMs) {
    const t = finite(nowMs) ? nowMs : Date.now();
    return 'log-' + t.toString(36) + '-' + Math.random().toString(36).slice(2, 8);
  }

  function defaultName(meta, startedMs) {
    const model = (meta && meta.model) || 'controller';
    const power = (meta && (meta.powerName || meta.power)) || 'Trail';
    return model + ' · ' + power + ' · ' + formatWhen(startedMs);
  }

  function startSession(meta, nowMs) {
    const t = finite(nowMs) ? nowMs : Date.now();
    const m = meta || {};
    return {
      id: newId(t),
      name: defaultName(m, t),
      started: t,
      ended: null,
      durationS: 0,
      sampleMs: SAMPLE_MS,
      intervalMs: SAMPLE_MS,
      sampleCount: 0,
      capped: false,
      model: m.model || '',
      power: m.power || 'trail',
      powerName: m.powerName || 'Trail',
      version: m.version || 'v21',
      source: m.source === 'live' ? 'live' : 'demo',
      peaks: emptyPeaks(),
      samples: []
    };
  }

  function pushSample(session, live, nowMs) {
    if (!session || !Array.isArray(session.samples)) return { ok: false, reason: 'no-session' };
    const t = finite(nowMs) ? nowMs : Date.now();
    const last = session.samples.length ? session.samples[session.samples.length - 1].t : null;
    if (!shouldSample(last, t, session.intervalMs || SAMPLE_MS)) {
      return { ok: false, reason: 'throttle', session: session };
    }
    const sample = snapshotSample(live, session.started, t);
    session.samples.push(sample);
    updatePeaks(session.peaks, sample);
    const guarded = applyCap(session);
    session.samples = guarded.samples;
    session.intervalMs = guarded.intervalMs;
    session.capped = guarded.capped;
    session.sampleCount = session.samples.length;
    session.durationS = sample.e;
    session.ended = t;
    return { ok: true, session: session, sample: sample };
  }

  function finishSession(session, nowMs) {
    if (!session) return null;
    const t = finite(nowMs) ? nowMs : Date.now();
    session.ended = t;
    session.durationS = Math.max(0, (t - session.started) / 1000);
    session.sampleCount = Array.isArray(session.samples) ? session.samples.length : 0;
    session.peaks = computePeaks(session.samples);
    if (!session.name) session.name = defaultName(session, session.started);
    return session;
  }

  function csvEscape(value) {
    if (value == null) return '';
    const s = String(value);
    if (/[",\r\n]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
    return s;
  }

  function csvNumber(value, digits) {
    if (!finite(value)) return '';
    return digits == null ? String(value) : value.toFixed(digits);
  }

  function csvMetaLines(log) {
    const L = log || {};
    return [
      '# Fardriver Dash ' + (L.version || 'v21') + ' datalog',
      '# name: ' + (L.name || ''),
      '# started: ' + isoStamp(L.started),
      '# ended: ' + isoStamp(L.ended),
      '# duration_s: ' + csvNumber(L.durationS, 3),
      '# samples: ' + (L.sampleCount || (L.samples && L.samples.length) || 0),
      '# sample_ms: ' + (L.intervalMs || L.sampleMs || SAMPLE_MS),
      '# controller: ' + (L.model || ''),
      '# power: ' + (L.powerName || L.power || ''),
      '# source: ' + (L.source || ''),
      '# capped: ' + (L.capped ? 'yes' : 'no')
    ];
  }

  function sampleRow(sample) {
    const s = sample || {};
    return [
      isoStamp(s.t),
      csvNumber(s.e, 3),
      csvNumber(s.v, 1),
      csvNumber(s.a, 2),
      csvNumber(s.pa, 2),
      csvNumber(s.rpm, 0),
      csvNumber(s.kmh, 2),
      csvNumber(s.thr, 0),
      csvNumber(s.ct, 0),
      csvNumber(s.mt, 0),
      csvNumber(s.soc, 0),
      csvNumber(s.kw, 3),
      s.gear == null ? '' : String(s.gear),
      s.rev ? '1' : '0',
      s.brake ? '1' : '0',
      s.faults || ''
    ].map(csvEscape).join(',');
  }

  function toCsv(log) {
    const rows = csvMetaLines(log);
    rows.push(CSV_COLUMNS.join(','));
    const samples = log && Array.isArray(log.samples) ? log.samples : [];
    for (let i = 0; i < samples.length; i++) rows.push(sampleRow(samples[i]));
    return rows.join('\n') + '\n';
  }

  function fileStamp(ms) {
    const p = localParts(ms);
    if (!p) return 'unknown';
    return String(p.y) + p.mo + p.da + '-' + p.h + p.mi;
  }

  function csvFilename(log) {
    const L = log || {};
    return 'fardriver-log-' + slug(L.model) + '-' + slug(L.power || L.powerName) + '-' + fileStamp(L.started) + '.csv';
  }

  function jsonFilename(log) {
    return csvFilename(log).replace(/\.csv$/, '.json');
  }

  function cloneSample(sample) {
    const s = sample || {};
    return {
      t: numOrNull(s.t),
      e: numOrNull(s.e),
      v: numOrNull(s.v),
      a: numOrNull(s.a),
      pa: numOrNull(s.pa),
      rpm: numOrNull(s.rpm),
      kmh: numOrNull(s.kmh),
      thr: numOrNull(s.thr),
      ct: numOrNull(s.ct),
      mt: numOrNull(s.mt),
      soc: numOrNull(s.soc),
      kw: numOrNull(s.kw),
      gear: s.gear == null ? null : s.gear,
      rev: s.rev ? 1 : 0,
      brake: s.brake ? 1 : 0,
      faults: s.faults ? String(s.faults) : ''
    };
  }

  function serializeLog(log) {
    const L = log || {};
    const samples = Array.isArray(L.samples) ? L.samples.map(cloneSample) : [];
    const peaks = L.peaks && typeof L.peaks === 'object' ? Object.assign(emptyPeaks(), L.peaks) : computePeaks(samples);
    return {
      storeVersion: STORE_VERSION,
      id: String(L.id || newId(L.started)),
      name: String(L.name || defaultName(L, L.started)),
      started: numOrNull(L.started),
      ended: numOrNull(L.ended),
      durationS: numOrNull(L.durationS) || 0,
      sampleMs: numOrNull(L.sampleMs) || SAMPLE_MS,
      intervalMs: numOrNull(L.intervalMs) || SAMPLE_MS,
      sampleCount: samples.length,
      capped: !!L.capped,
      model: String(L.model || ''),
      power: String(L.power || ''),
      powerName: String(L.powerName || ''),
      version: String(L.version || 'v21'),
      source: L.source === 'live' ? 'live' : 'demo',
      peaks: peaks,
      samples: samples
    };
  }

  function deserializeLog(obj) {
    if (!obj || typeof obj !== 'object') return null;
    if (!obj.id && !Array.isArray(obj.samples)) return null;
    return serializeLog(obj);
  }

  function serializeIndex(logs) {
    const list = Array.isArray(logs) ? logs : [];
    return list.map(log => {
      const s = serializeLog(log);
      return {
        id: s.id,
        name: s.name,
        started: s.started,
        ended: s.ended,
        durationS: s.durationS,
        sampleCount: s.sampleCount,
        model: s.model,
        power: s.power,
        powerName: s.powerName,
        source: s.source,
        version: s.version,
        capped: s.capped,
        peaks: s.peaks
      };
    });
  }

  function logSummary(log) {
    const L = deserializeLog(log) || serializeLog(log || {});
    return {
      id: L.id,
      name: L.name,
      when: formatWhen(L.started),
      duration: formatDuration(L.durationS),
      sampleCount: L.sampleCount,
      badge: (L.model || '—') + ' · ' + (L.powerName || L.power || '—'),
      source: L.source,
      peaks: L.peaks
    };
  }

  function phaseCurrent(b0, b1, b2) {
    const raw = ((b0 & 255) << 16) | ((b1 & 255) << 8) | (b2 & 255);
    if (!raw) return 0;
    return 1.953125 * Math.sqrt(raw);
  }

  function throttleDepth(lo, hi) {
    return (lo & 255) | ((hi & 255) << 8);
  }

  function logTime(log) {
    if (!log || typeof log !== 'object') return null;
    if (finite(log.started)) return log.started;
    if (finite(log.ended)) return log.ended;
    return null;
  }

  function isExpired(log, nowMs) {
    const t = logTime(log);
    if (!finite(nowMs) || t == null) return false;
    return nowMs - t > RETAIN_MS;
  }

  function pruneExpired(logs, nowMs) {
    const keep = [];
    const drop = [];
    (Array.isArray(logs) ? logs : []).forEach(log => {
      if (isExpired(log, nowMs) || !shouldSaveLog(log)) drop.push(log);
      else keep.push(log);
    });
    return { keep: keep, drop: drop };
  }

  function shouldSaveLog(log) {
    if (!log || typeof log !== 'object') return false;
    const n = Array.isArray(log.samples) ? log.samples.length : Number(log.sampleCount);
    return Number.isFinite(n) && n > 0;
  }

  function autoRecordEnabled(value) {
    if (value == null || value === '') return AUTO_RECORD_DEFAULT;
    if (value === false || value === 0 || value === '0' || value === 'off') return false;
    return true;
  }

  function applyAutoEvent(state, event) {
    const s = {
      autoRecord: autoRecordEnabled(state && state.autoRecord),
      recording: !!(state && state.recording),
      paused: !!(state && state.paused),
      live: !!(state && state.live)
    };
    const actions = { start: false, stop: false, save: false };
    if (event === 'session-start') {
      s.live = true;
      s.paused = false;
      if (s.autoRecord && !s.recording) {
        s.recording = true;
        actions.start = true;
      }
    } else if (event === 'session-end') {
      s.live = false;
      s.paused = false;
      if (s.recording) {
        s.recording = false;
        actions.stop = true;
        actions.save = true;
      }
    } else if (event === 'user-stop') {
      s.paused = true;
      if (s.recording) {
        s.recording = false;
        actions.stop = true;
        actions.save = true;
      }
    } else if (event === 'user-start') {
      s.paused = false;
      if (s.live && !s.recording) {
        s.recording = true;
        actions.start = true;
      }
    } else if (event === 'auto-off') {
      s.autoRecord = false;
    } else if (event === 'auto-on') {
      s.autoRecord = true;
      if (s.live && !s.paused && !s.recording) {
        s.recording = true;
        actions.start = true;
      }
    }
    return { state: s, actions: actions };
  }

  function memoryStore(seed) {
    const map = new Map();
    (seed || []).forEach(item => {
      const log = deserializeLog(item);
      if (log) map.set(log.id, log);
    });
    return {
      kind: 'memory',
      async list() {
        return Array.from(map.values()).sort((a, b) => (b.started || 0) - (a.started || 0));
      },
      async get(id) {
        return map.has(id) ? deserializeLog(map.get(id)) : null;
      },
      async put(log) {
        const saved = serializeLog(log);
        map.set(saved.id, saved);
        return saved;
      },
      async remove(id) {
        map.delete(id);
      },
      async clear() {
        map.clear();
      }
    };
  }

  const FDLog = {
    SAMPLE_HZ: SAMPLE_HZ,
    SAMPLE_MS: SAMPLE_MS,
    MAX_SAMPLES: MAX_SAMPLES,
    MAX_LOGS: MAX_LOGS,
    RETAIN_MS: RETAIN_MS,
    AUTO_RECORD_DEFAULT: AUTO_RECORD_DEFAULT,
    STORE_VERSION: STORE_VERSION,
    CSV_COLUMNS: CSV_COLUMNS,
    emptyPeaks: emptyPeaks,
    updatePeaks: updatePeaks,
    computePeaks: computePeaks,
    shouldSample: shouldSample,
    downsample: downsample,
    applyCap: applyCap,
    snapshotSample: snapshotSample,
    startSession: startSession,
    pushSample: pushSample,
    finishSession: finishSession,
    csvEscape: csvEscape,
    toCsv: toCsv,
    csvFilename: csvFilename,
    jsonFilename: jsonFilename,
    serializeLog: serializeLog,
    deserializeLog: deserializeLog,
    serializeIndex: serializeIndex,
    logSummary: logSummary,
    formatDuration: formatDuration,
    formatWhen: formatWhen,
    defaultName: defaultName,
    phaseCurrent: phaseCurrent,
    throttleDepth: throttleDepth,
    logTime: logTime,
    isExpired: isExpired,
    pruneExpired: pruneExpired,
    shouldSaveLog: shouldSaveLog,
    autoRecordEnabled: autoRecordEnabled,
    applyAutoEvent: applyAutoEvent,
    memoryStore: memoryStore
  };

  root.FDLog = FDLog;
  if (typeof module === 'object' && module.exports) module.exports = FDLog;
})(typeof globalThis !== 'undefined' ? globalThis : this);
