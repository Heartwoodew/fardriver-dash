/* Fardriver frame builder and base-map planner (v20).
   Address writes match trailtune: AA | 0xC0+len+4 | addr | addr | payload | CRC16 lo, hi.
   CRC-16/MODBUS poly 0xA001, init 0x7F3C, over every byte except the last two.
   The length byte for a 2-byte word is 0xC6. Never 0x46.
   Sending a frame is a separate, gated step (takeWrite). Building one is not permission to send it.
*/
(function (root) {
  'use strict';

  const ADDR = Object.freeze([
    0xE2, 0xE8, 0xEE, 0x00, 0x06, 0x0C, 0x12,
    0xE2, 0xE8, 0xEE, 0x18, 0x1E, 0x24, 0x2A,
    0xE2, 0xE8, 0xEE, 0x30, 0x5D, 0x63, 0x69,
    0xE2, 0xE8, 0xEE, 0x7C, 0x82, 0x88, 0x8E,
    0xE2, 0xE8, 0xEE, 0x94, 0x9A, 0xA0, 0xA6,
    0xE2, 0xE8, 0xEE, 0xAC, 0xB2, 0xB8, 0xBE,
    0xE2, 0xE8, 0xEE, 0xC4, 0xCA, 0xD0,
    0xE2, 0xE8, 0xEE, 0xD6, 0xDC, 0xF4, 0xFA
  ]);

  const TELEMETRY = new Set([0xE2, 0xE8, 0xEE]);
  const PARAM_BLOCKS = Object.freeze(ADDR.filter((a, i) => ADDR.indexOf(a) === i && !TELEMETRY.has(a)));
  const BASE_ADDRS = Object.freeze([
    0x0B, 0x14, 0x15, 0x16, 0x17, 0x19, 0x1A, 0x1F,
    0x26, 0x27, 0x28, 0x29, 0x2A, 0x2B, 0x2D, 0x2F,
    0x30, 0x31, 0x32, 0x33, 0xBE
  ]);
  const NEEDED_BLOCKS = Object.freeze([0x06, 0x12, 0x18, 0x1E, 0x24, 0x2A, 0x30, 0xBE]);
  const PACK_MASK = Object.freeze({ 0x0B: 0x6000, 0x14: 0x00FF, 0x1A: 0x000F, 0xBE: 0x00FF });
  const DENY = Object.freeze([
    [0x08, 0x08], // throttle calibration
    [0x0C, 0x0C], // learned phase offset
    [0x25, 0x25], // over-voltage
    [0x84, 0x85], // temperature limits
    [0x88, 0x9B], // power curve and regen curve
    [0xAB, 0xB1], // PIN / binding
    [0xD1, 0xD1]  // position sensor / mixed live byte
  ]);
  const FAULT_MASK = 0x7FFF; // 0xE3 bit 15 is the brake lever, not a fault
  const SAVE_HEX = 'aac6a0a08804c50c';
  const HELLO_HEX = 'aa13ec07015f10ef';
  const EXAMPLE_HEX = 'aac62f2f410089a0';

  const NAMES = Object.freeze({
    0x0B: 'Park (bits 13–14)',
    0x14: 'Pole pairs (low byte)',
    0x15: 'Max speed',
    0x16: 'Rated power',
    0x17: 'Rated voltage',
    0x19: 'Max line current',
    0x1A: 'Follow / throttle response',
    0x1F: 'Low-voltage protect',
    0x26: 'Boost line current',
    0x27: 'Boost phase current',
    0x28: 'Low gear speed',
    0x29: 'Reverse speed',
    0x2A: 'Mid gear speed',
    0x2B: 'Max decel',
    0x2D: 'Max phase current',
    0x2F: 'Max accel',
    0x30: 'Stop back current',
    0x31: 'Max back current',
    0x32: 'Low/mid line ratio',
    0x33: 'Low/mid phase ratio',
    0xBE: 'Low-voltage taper'
  });

  const SERIES = Object.freeze({
    '20S-NMC': { name: '20S NMC', lvp: 620, volts: 62.0 },
    '21S-NMC': { name: '21S NMC', lvp: 651, volts: 65.1 },
    '24S-LFP': { name: '24S LFP', lvp: 720, volts: 72.0 },
    '23S-LFP': { name: '23S LFP', lvp: 690, volts: 69.0 }
  });

  const MODELS = Object.freeze({
    ND72450: { name: 'ND72450', vmax: 90, vmin: 30, ph: 450, line: 200, vclass: 72 },
    ND961000: { name: 'ND961000', vmax: 120, vmin: 40, ph: 1000, line: null, vclass: 96 },
    ND96850: { name: 'ND96850', vmax: 120, vmin: 40, ph: 850, line: 450, vclass: 96 }
  });

  // Controller-level base-map constants. Hardware ceilings live on MODELS.
  // Power tiers (Eco / Crawl / Trail / Full) live on POWER. Trail is the v18 map.
  const TARGETS = Object.freeze({
    ND96850: Object.freeze({
      ratedV: 720, ratedW: 12000, maxRpm: 6500,
      lowRpm: 2600, revRpm: 900, midRpm: 4550, tested: true
    }),
    ND72450: Object.freeze({
      ratedV: 720, ratedW: 12000, maxRpm: 6500,
      lowRpm: 2600, revRpm: 900, midRpm: 4550, tested: false
    })
  });

  const POWER_ORDER = Object.freeze(['eco', 'crawl', 'trail', 'full']);

  // ND96850: 72 V pack, 200 A BMS, 30 A BMS charge, QS165 60H 400 A safe phase.
  // ND72450: 72 V, hard-capped at 200 A line / 450 A phase.
  const POWER = Object.freeze({
    ND96850: Object.freeze({
      eco: Object.freeze({ id: 'eco', name: 'Eco', blurb: 'Gentle / learner', lineA: 70, phaseA: 160, accel: 18, decel: 30, stopBack: 12, maxBack: 18 }),
      crawl: Object.freeze({ id: 'crawl', name: 'Crawl', blurb: 'Technical rock crawling', lineA: 120, phaseA: 240, accel: 24, decel: 38, stopBack: 16, maxBack: 22 }),
      trail: Object.freeze({ id: 'trail', name: 'Trail', blurb: 'v18 base map', lineA: 180, phaseA: 320, accel: 32, decel: 48, stopBack: 20, maxBack: 28 }),
      full: Object.freeze({ id: 'full', name: 'Full', blurb: 'Max safe output', lineA: 195, phaseA: 380, accel: 38, decel: 54, stopBack: 22, maxBack: 28 })
    }),
    ND72450: Object.freeze({
      eco: Object.freeze({ id: 'eco', name: 'Eco', blurb: 'Gentle / learner', lineA: 60, phaseA: 140, accel: 14, decel: 22, stopBack: 8, maxBack: 12 }),
      crawl: Object.freeze({ id: 'crawl', name: 'Crawl', blurb: 'Technical rock crawling', lineA: 100, phaseA: 220, accel: 18, decel: 26, stopBack: 10, maxBack: 14 }),
      trail: Object.freeze({ id: 'trail', name: 'Trail', blurb: 'v18 ND72450 map', lineA: 150, phaseA: 300, accel: 20, decel: 30, stopBack: 12, maxBack: 16 }),
      full: Object.freeze({ id: 'full', name: 'Full', blurb: 'Max safe output', lineA: 190, phaseA: 400, accel: 26, decel: 36, stopBack: 14, maxBack: 18 })
    })
  });

  function powerKeyOf(power) {
    const k = String(power == null || power === '' ? 'trail' : power).toLowerCase();
    return POWER_ORDER.indexOf(k) >= 0 ? k : 'trail';
  }

  function powerTable(modelKey) {
    return POWER[modelKey] || POWER.ND96850;
  }

  function profileOf(modelKey, powerKey) {
    const model = MODELS[modelKey] || null;
    const key = model ? modelKey : 'ND96850';
    const targets = TARGETS[key] || TARGETS.ND96850;
    const pwr = powerKeyOf(powerKey);
    const tier = powerTable(key)[pwr];
    return Object.assign({}, targets, tier, {
      key: key,
      name: model ? model.name : String(modelKey || 'ND96850'),
      power: pwr,
      powerName: tier.name,
      lineMax: model && model.line != null ? model.line : null,
      phaseMax: model ? model.ph : null,
      tested: targets.tested !== false
    });
  }

  function powerList(modelKey) {
    const table = powerTable(MODELS[modelKey] ? modelKey : 'ND96850');
    return POWER_ORDER.map(id => Object.assign({}, table[id]));
  }

  function crc16(bytes, n) {
    let c = 0x7F3C;
    const len = n == null ? bytes.length : n;
    for (let i = 0; i < len; i++) {
      c ^= bytes[i];
      for (let j = 0; j < 8; j++) c = (c & 1) ? ((c >> 1) ^ 0xA001) : (c >> 1);
    }
    return c & 0xFFFF;
  }

  function toHex(bytes) {
    let s = '';
    for (let i = 0; i < bytes.length; i++) s += (bytes[i] & 255).toString(16).padStart(2, '0');
    return s;
  }

  function hexAddr(a) {
    return '0x' + (a & 255).toString(16).toUpperCase().padStart(2, '0');
  }

  function commandFrame(cmd, sub, v1, v2) {
    const body = [0xAA, cmd & 255, (~cmd) & 255, sub & 255, v1 & 255, v2 & 255];
    const sum = body.reduce((a, b) => a + b, 0) & 255;
    return Uint8Array.from(body.concat([sum, (~sum) & 255]));
  }

  const HELLO = commandFrame(19, 7, 1, 95);

  function isHello(bytes) {
    if (!bytes || bytes.length !== HELLO.length) return false;
    for (let i = 0; i < HELLO.length; i++) if ((bytes[i] & 255) !== HELLO[i]) return false;
    return true;
  }

  function denied(addr) {
    return DENY.some(([lo, hi]) => addr >= lo && addr <= hi);
  }

  function addrFrame(addr, payload) {
    if (!Number.isInteger(addr) || addr < 0 || addr > 255) throw new Error('Bad address');
    const pl = Array.from(payload, b => b & 255);
    if (pl.length < 1 || pl.length > 180) throw new Error('Bad payload length');
    if (addr === 0xA0) {
      if (pl.length !== 2 || pl[0] !== 0x88 || pl[1] !== 0x04) {
        throw new Error('0xA0 accepts only payload 88 04 (save to flash)');
      }
    } else if (addr === 0x22) {
      if (pl.length !== 6) throw new Error('0x22 accepts only a 6-byte save stamp');
    } else if (BASE_ADDRS.indexOf(addr) >= 0) {
      if (pl.length !== 2) throw new Error('Setting writes are 2-byte words');
    } else {
      throw new Error(hexAddr(addr) + ' is not writable');
    }
    if (denied(addr)) throw new Error(hexAddr(addr) + ' is on the never-write list');
    const b1 = (0xC0 + pl.length + 4) & 255;
    if (b1 === 0x46) throw new Error('Refusing length byte 0x46');
    const body = [0xAA, b1, addr, addr].concat(pl);
    const c = crc16(body, body.length);
    return Uint8Array.from(body.concat([c & 255, (c >> 8) & 255]));
  }

  function wordFrame(addr, word) {
    if (!Number.isInteger(word) || word < 0 || word > 0xFFFF) throw new Error('Bad word');
    const frame = addrFrame(addr, [word & 255, (word >> 8) & 255]);
    if (frame.length !== 8 || frame[1] !== 0xC6) throw new Error('Word frame must be 8 bytes with length 0xC6');
    return frame;
  }

  function saveCommandFrame() {
    const frame = addrFrame(0xA0, [0x88, 0x04]);
    if (toHex(frame) !== SAVE_HEX) throw new Error('Save frame does not match the verified 88 04 command');
    return frame;
  }

  function saveStampFrame(date) {
    const d = date instanceof Date ? date : new Date();
    const payload = [d.getFullYear() - 2000, d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds()];
    if (payload.some(b => !Number.isInteger(b) || b < 0 || b > 255)) throw new Error('Save stamp is out of range');
    const frame = addrFrame(0x22, payload);
    if (frame[1] !== 0xCA) throw new Error('Save stamp length byte must be 0xCA');
    return { kind: 'stamp', addr: 0x22, payload: payload, frame: frame, label: 'Save stamp 0x22' };
  }

  function classify(bytes) {
    if (!bytes || bytes.length < 8 || bytes[0] !== 0xAA) return null;
    const n = bytes.length;
    const c = crc16(bytes, n - 2);
    if ((bytes[n - 2] | (bytes[n - 1] << 8)) !== c) return null;
    const b1 = bytes[1];
    const addr = bytes[2];
    if (bytes[3] !== addr || b1 === 0x46) return null;
    const payloadLen = b1 - 0xC0 - 4;
    if (payloadLen < 1 || payloadLen !== n - 6) return null;
    if (addr === 0xA0) {
      if (payloadLen !== 2 || bytes[4] !== 0x88 || bytes[5] !== 0x04) return null;
      return { type: 'save', addr: 0xA0 };
    }
    if (addr === 0x22) {
      if (payloadLen !== 6 || b1 !== 0xCA) return null;
      return { type: 'stamp', addr: 0x22 };
    }
    if (denied(addr) || BASE_ADDRS.indexOf(addr) < 0 || payloadLen !== 2 || b1 !== 0xC6) return null;
    return { type: 'word', addr: addr, word: bytes[4] | (bytes[5] << 8) };
  }

  function takeWrite(bytes, session) {
    if (isHello(bytes)) return { ok: true, kind: 'hello' };
    if (!session || !session.active || !session.expectHex) return { ok: false, kind: 'block' };
    if (toHex(bytes) !== session.expectHex) return { ok: false, kind: 'block' };
    const kind = classify(bytes);
    if (!kind) return { ok: false, kind: 'block' };
    if (session.allow === 'ram' || session.allow === 'restore') {
      if (kind.type !== 'word') return { ok: false, kind: 'block' };
    } else if (session.allow === 'save') {
      if (kind.type !== 'stamp' && kind.type !== 'save') return { ok: false, kind: 'block' };
    } else {
      return { ok: false, kind: 'block' };
    }
    session.expectHex = null;
    return { ok: true, kind: kind.type };
  }

  function blockOf(addr) {
    let best = null;
    for (let i = 0; i < PARAM_BLOCKS.length; i++) {
      const s = PARAM_BLOCKS[i];
      if (s <= addr && addr < s + 6 && (best === null || s > best)) best = s;
    }
    return best;
  }

  function wordsFromPayload(data) {
    const words = [];
    for (let i = 0; i < 6; i++) words.push((data[2 * i] | (data[2 * i + 1] << 8)) & 0xFFFF);
    return words;
  }

  function nextCapture(prev, words, extra) {
    const w = Array.from(words, x => x & 0xFFFF);
    if (w.length !== 6) throw new Error('A param block is 6 words');
    const equal = !!(prev && prev.words && prev.words.length === 6 && prev.words.every((v, i) => v === w[i]));
    return Object.assign({}, extra || {}, { words: w, seen: ((prev && prev.seen) || 0) + 1, stable: equal, t: Date.now() });
  }

  function captureOk(cap) {
    return !!(cap && cap.stable && cap.seen >= 2 && cap.words && cap.words.length === 6);
  }

  function neededReady(caps) {
    const missing = [];
    const unstable = [];
    for (let i = 0; i < NEEDED_BLOCKS.length; i++) {
      const b = NEEDED_BLOCKS[i];
      const c = caps[b];
      if (!c || !c.seen) missing.push(b);
      else if (!captureOk(c)) unstable.push(b);
    }
    return { ok: missing.length === 0 && unstable.length === 0, missing: missing, unstable: unstable };
  }

  function backupReady(caps) {
    const missing = PARAM_BLOCKS.filter(b => !caps[b] || !caps[b].seen);
    return { ok: missing.length === 0, missing: missing };
  }

  function withBits(word, lo, bits, value) {
    const mask = ((1 << bits) - 1) << lo;
    return ((word & ~mask) | ((value & ((1 << bits) - 1)) << lo)) & 0xFFFF;
  }

  function withLo(word, lo) {
    return ((word & 0xFF00) | (lo & 0xFF)) & 0xFFFF;
  }

  function rawTimes4(amps) {
    return Math.floor(amps * 4 + 1e-9);
  }

  function formatWord(addr, word) {
    if (word == null || !Number.isFinite(word)) return '—';
    const hex = '0x' + (word & 0xFFFF).toString(16).toUpperCase().padStart(4, '0');
    const dec = String(word & 0xFFFF);
    switch (addr) {
      case 0x0B: return hex + ' park=' + ((word >> 13) & 3) + ' (' + dec + ')';
      case 0x14: return hex + ' pairs=' + (word & 255) + ' (' + dec + ')';
      case 0x15: case 0x28: case 0x29: case 0x2A: return dec + ' rpm (' + hex + ')';
      case 0x16: return dec + ' W (' + hex + ')';
      case 0x17: case 0x1F: return (word / 10).toFixed(1) + ' V raw ' + dec + ' (' + hex + ')';
      case 0x19: case 0x26: case 0x27: case 0x2D: return (word / 4) + ' A raw ' + dec + ' (' + hex + ')';
      case 0x1A: return hex + ' follow=' + (word & 3) + ' throttle=' + ((word >> 2) & 3) + ' (' + dec + ')';
      case 0x2B: case 0x2F: return dec + ' (' + hex + ')';
      case 0x30: case 0x31: return dec + ' A (' + hex + ')';
      case 0x32: case 0x33: {
        const lo = word & 255, hi = (word >> 8) & 255;
        return lo + '/' + hi + ' (' + Math.round(lo * 100 / 128) + '%/' + Math.round(hi * 100 / 128) + '%) ' + hex;
      }
      case 0xBE: return hex + ' low-vol way=' + (word & 255) + ' (' + dec + ')';
      default: return dec + ' (' + hex + ')';
    }
  }

  function buildBaseMap(cfg, readWord, opts) {
    const requireReady = !opts || opts.requireReady !== false;
    const errors = [];
    const notes = [];
    const model = MODELS[cfg && cfg.model];
    const profile = profileOf(cfg && cfg.model, cfg && cfg.power);
    if (!model) errors.push('Unknown controller model.');
    const series = SERIES[cfg && cfg.series];
    if (!series) errors.push('Choose a pack series.');
    const pp = Number(cfg && cfg.polePairs);
    if (!Number.isInteger(pp) || pp < 1 || pp > 255) errors.push('Pole pairs must be a whole number from 1 to 255 (QS165 60H uses 5).');
    const bms = Number(cfg && cfg.bms);
    const phmax = Number(cfg && cfg.phmax);
    const bmschg = Number(cfg && cfg.bmschg);
    if (!(bms > 0)) errors.push('Set a BMS max discharge current in Setup.');
    if (!(phmax > 0)) errors.push('Set a motor safe max phase current in Setup.');
    if (!(bmschg >= 0)) errors.push('Set the BMS charge limit in Setup (0 disables regen).');

    let lineRaw = null;
    let phaseRaw = null;
    if (bms > 0) {
      let lineA = profile.lineA;
      const bmsCap = 0.9 * bms;
      if (bmsCap < lineA) lineA = bmsCap;
      if (profile.lineMax != null && profile.lineMax < lineA) lineA = profile.lineMax;
      lineRaw = rawTimes4(lineA);
      if (lineRaw / 4 > profile.lineA + 1e-6) errors.push('Line current exceeds the profile safe limit.');
      if (profile.lineMax != null && lineRaw / 4 > profile.lineMax + 1e-6) errors.push('Line current exceeds the controller line rating.');
      if (lineA + 1e-6 < profile.lineA) notes.push('Line current clamped from ' + profile.lineA + ' A to ' + (lineRaw / 4) + ' A (0.9× BMS' + (profile.lineMax != null ? ' and the ' + profile.lineMax + ' A hardware line rating' : '') + ').');
    }
    if (phmax > 0) {
      let phaseA = profile.phaseA;
      if (phmax < phaseA) phaseA = phmax;
      if (profile.phaseMax != null && profile.phaseMax < phaseA) phaseA = profile.phaseMax;
      phaseRaw = rawTimes4(phaseA);
      if (phaseRaw / 4 > profile.phaseA + 1e-6) errors.push('Phase current exceeds the profile safe limit.');
      if (profile.phaseMax != null && phaseRaw / 4 > profile.phaseMax + 1e-6) errors.push('Phase current exceeds the controller phase rating.');
      if (phaseA + 1e-6 < profile.phaseA) notes.push('Phase current clamped from ' + profile.phaseA + ' A to ' + (phaseRaw / 4) + ' A (motor safe max' + (profile.phaseMax != null ? ' and the ' + profile.phaseMax + ' A phase rating' : '') + ').');
    }
    let stopBack = null;
    let maxBack = null;
    if (bmschg >= 0) {
      const cap = Math.max(0, Math.floor(bmschg - 2 + 1e-9));
      stopBack = Math.min(profile.stopBack, cap);
      maxBack = Math.min(profile.maxBack, cap);
      if (stopBack > maxBack) stopBack = maxBack;
      if (stopBack > profile.stopBack || maxBack > profile.maxBack) errors.push('Regen exceeds the profile safe limit.');
      if (stopBack < profile.stopBack || maxBack < profile.maxBack) notes.push('Regen clamped to ' + stopBack + ' / ' + maxBack + ' A because the BMS charge limit minus 2 A is ' + cap + ' A.');
    }
    if (series) notes.push('Low-voltage cutoff ' + series.volts.toFixed(1) + ' V (' + series.name + '), taper +8 V.');
    if (model && cfg.model !== 'ND96850') notes.push('Selected model is ' + model.name + ', not ND96850. Hardware clamps follow the selected model.');
    if (profile.tested === false) notes.push('Write method is not yet tested on the ' + profile.name + '.');

    function cur(addr) {
      if (!readWord) return null;
      const w = readWord(addr);
      return w == null || !Number.isFinite(w) ? null : (w & 0xFFFF);
    }

    const current = {
      0x0B: cur(0x0B), 0x14: cur(0x14), 0x1A: cur(0x1A), 0xBE: cur(0xBE)
    };
    const targets = {
      0x0B: current[0x0B] == null ? null : withBits(current[0x0B], 13, 2, 3),
      0x14: current[0x14] == null || !Number.isInteger(pp) ? null : withLo(current[0x14], pp),
      0x15: profile.maxRpm,
      0x16: profile.ratedW,
      0x17: profile.ratedV,
      0x19: lineRaw,
      0x1A: current[0x1A] == null ? null : withBits(withBits(current[0x1A], 0, 2, 2), 2, 2, 0),
      0x1F: series ? series.lvp : null,
      0x26: lineRaw,
      0x27: phaseRaw,
      0x28: profile.lowRpm,
      0x29: profile.revRpm,
      0x2A: profile.midRpm,
      0x2B: profile.decel,
      0x2D: phaseRaw,
      0x2F: profile.accel,
      0x30: stopBack,
      0x31: maxBack,
      0x32: 64 | (90 << 8),
      0x33: 64 | (90 << 8),
      0xBE: current[0xBE] == null ? null : withLo(current[0xBE], 2)
    };

    const specs = BASE_ADDRS.map(addr => {
      const currentWord = PACK_MASK[addr] != null ? current[addr] : cur(addr);
      const word = targets[addr] == null ? null : (targets[addr] & 0xFFFF);
      if (word != null && currentWord != null && PACK_MASK[addr] != null) {
        const mask = PACK_MASK[addr];
        if ((currentWord & ~mask) !== (word & ~mask)) errors.push(hexAddr(addr) + ' would change bits outside its allow mask.');
      }
      return { addr: addr, current: currentWord, word: word };
    });

    if (requireReady) {
      for (let i = 0; i < specs.length; i++) {
        const s = specs[i];
        if (s.current == null) errors.push(hexAddr(s.addr) + ' has not been captured twice with equal values.');
        else if (s.word == null) errors.push(hexAddr(s.addr) + ' has no target word.');
      }
    }

    const ok = errors.length === 0;
    const entries = specs.map(s => ({
      kind: 'word',
      addr: s.addr,
      name: NAMES[s.addr],
      current: s.current,
      word: s.word,
      currentText: formatWord(s.addr, s.current),
      nextText: formatWord(s.addr, s.word),
      label: hexAddr(s.addr) + ' ' + NAMES[s.addr],
      frame: ok && s.word != null ? wordFrame(s.addr, s.word) : null
    }));
    return { ok: ok, errors: errors, notes: notes, entries: entries };
  }

  function backupObject(caps, meta) {
    const blocks = {};
    for (let i = 0; i < PARAM_BLOCKS.length; i++) {
      const a = PARAM_BLOCKS[i];
      const c = caps[a];
      if (!c || !c.words) continue;
      blocks[hexAddr(a)] = {
        address: a,
        tableId: c.id == null ? null : c.id,
        words16: c.words.slice(),
        timesSeen: c.seen || 0,
        stable: !!c.stable,
        rawPacketHex: c.hex || ''
      };
    }
    const baseMapBefore = {};
    for (let i = 0; i < BASE_ADDRS.length; i++) {
      const addr = BASE_ADDRS[i];
      const b = blockOf(addr);
      const c = caps[b];
      if (c && c.words && c.words.length === 6) baseMapBefore[hexAddr(addr)] = c.words[addr - b] & 0xFFFF;
    }
    return Object.assign({
      app: 'Fardriver Dash',
      version: 'v20',
      created: new Date().toISOString(),
      status: 'Full param-block backup. Unsaved RAM writes revert on power cycle.',
      coverage: Object.keys(blocks).length + '/' + PARAM_BLOCKS.length,
      blocks: blocks,
      baseMapBefore: baseMapBefore
    }, meta || {});
  }

  function originalFilename(date) {
    const d = date instanceof Date && !isNaN(date.getTime()) ? date : new Date();
    return 'fardriver-original-' + d.toISOString().slice(0, 19).replace(/:/g, '-') + '.json';
  }

  function shouldCaptureOriginal(state) {
    if (!state || typeof state !== 'object') return false;
    if (!state.connected || state.demo || state.done || state.wrote || !state.ready) return false;
    return true;
  }

  function parseAddr(k) {
    if (typeof k === 'number' && Number.isInteger(k)) return k;
    const s = String(k).trim();
    const n = /^0x/i.test(s) ? parseInt(s, 16) : parseInt(s, 10);
    return Number.isInteger(n) ? n : null;
  }

  function wordsFromBackup(obj) {
    const out = {};
    if (!obj || typeof obj !== 'object') return out;
    if (obj.baseMapBefore && typeof obj.baseMapBefore === 'object') {
      Object.keys(obj.baseMapBefore).forEach(k => {
        const addr = parseAddr(k);
        if (addr == null) return;
        out[addr] = obj.baseMapBefore[k] & 0xFFFF;
      });
    }
    if (obj.blocks) {
      BASE_ADDRS.forEach(addr => {
        if (out[addr] != null) return;
        const blk = obj.blocks[hexAddr(blockOf(addr))];
        if (blk && Array.isArray(blk.words16) && blk.words16.length === 6) out[addr] = blk.words16[addr - blockOf(addr)] & 0xFFFF;
      });
    }
    return out;
  }

  function buildRestore(before) {
    const errors = [];
    const entries = BASE_ADDRS.map(addr => {
      if (before[addr] == null || !Number.isFinite(before[addr])) {
        errors.push('Backup is missing ' + hexAddr(addr));
        return { kind: 'word', addr: addr, word: null, name: NAMES[addr] + ' (restore)', label: hexAddr(addr) + ' restore', frame: null };
      }
      return {
        kind: 'word',
        addr: addr,
        word: before[addr] & 0xFFFF,
        name: NAMES[addr] + ' (restore)',
        label: hexAddr(addr) + ' ' + NAMES[addr] + ' restore',
        frame: null
      };
    });
    const ok = errors.length === 0;
    if (ok) entries.forEach(e => { e.frame = wordFrame(e.addr, e.word); });
    return { ok: ok, errors: errors, entries: entries };
  }

  function readbackChecks(step) {
    if (!step) return [];
    if (step.kind === 'word') return [{ addr: step.addr, word: step.word & 0xFFFF }];
    if (step.kind === 'stamp') {
      const p = step.payload;
      return [
        { addr: 0x22, word: p[0] | (p[1] << 8) },
        { addr: 0x23, word: p[2] | (p[3] << 8) },
        { addr: 0x24, word: p[4] | (p[5] << 8) }
      ];
    }
    if (step.kind === 'save') return [{ addr: 0xA0, word: 0x0488 }];
    return [];
  }

  function motorRpm(raw, pp, rf) {
    return Math.max(0, raw) * rf / pp;
  }

  function speedKmh(raw, cfg) {
    const rpm = motorRpm(raw, cfg.pp, cfg.rf);
    return rpm / (cfg.igr * cfg.gr * cfg.diff) * cfg.wheel * 60 / 1000;
  }

  for (let i = 0; i < BASE_ADDRS.length; i++) {
    if (denied(BASE_ADDRS[i])) throw new Error('Allowlist intersects the never-write list');
    const b = blockOf(BASE_ADDRS[i]);
    if (NEEDED_BLOCKS.indexOf(b) < 0) throw new Error('Base-map address is outside the needed blocks');
  }
  if (ADDR[3] !== 0x00) throw new Error('Address table entry 4 must be 0x00');
  if (toHex(HELLO) !== HELLO_HEX) throw new Error('Hello frame mismatch');
  if (toHex(wordFrame(0x2F, 0x0041)) !== EXAMPLE_HEX) throw new Error('Verified word frame mismatch');
  if (toHex(saveCommandFrame()) !== SAVE_HEX) throw new Error('Save command mismatch');
  POWER_ORDER.forEach(pwr => {
    const a = POWER.ND72450[pwr];
    const b = POWER.ND96850[pwr];
    if (!a || !b) throw new Error('Missing power tier ' + pwr);
    if (a.lineA > MODELS.ND72450.line || a.phaseA > MODELS.ND72450.ph) {
      throw new Error('ND72450 ' + pwr + ' exceeds hardware');
    }
    if (b.lineA > 200 || b.phaseA > 400) throw new Error('ND96850 ' + pwr + ' exceeds pack or motor cap');
    if (a.maxBack > 28 || b.maxBack > 28 || a.stopBack > a.maxBack || b.stopBack > b.maxBack) {
      throw new Error(pwr + ' regen exceeds the 30 A BMS charge headroom');
    }
    if (a.lineA >= b.lineA) {
      throw new Error('ND72450 ' + pwr + ' line current must stay below the ND96850 ' + pwr + ' map');
    }
  });
  if (POWER.ND96850.trail.lineA !== 180 || POWER.ND96850.trail.phaseA !== 320) {
    throw new Error('ND96850 Trail must stay the v18 map');
  }
  if (POWER.ND72450.trail.lineA !== 150 || POWER.ND72450.trail.phaseA !== 300) {
    throw new Error('ND72450 Trail must stay the v18 map');
  }
  if (MODELS.ND72450.line !== 200 || MODELS.ND72450.ph !== 450) throw new Error('ND72450 hardware rating mismatch');

  const FD = {
    ADDR: ADDR,
    PARAM_BLOCKS: PARAM_BLOCKS,
    BASE_ADDRS: BASE_ADDRS,
    NEEDED_BLOCKS: NEEDED_BLOCKS,
    PACK_MASK: PACK_MASK,
    FAULT_MASK: FAULT_MASK,
    NAMES: NAMES,
    SERIES: SERIES,
    MODELS: MODELS,
    TARGETS: TARGETS,
    POWER: POWER,
    POWER_ORDER: POWER_ORDER,
    HELLO: HELLO,
    HELLO_HEX: HELLO_HEX,
    SAVE_HEX: SAVE_HEX,
    EXAMPLE_HEX: EXAMPLE_HEX,
    crc16: crc16,
    toHex: toHex,
    hexAddr: hexAddr,
    commandFrame: commandFrame,
    isHello: isHello,
    denied: denied,
    addrFrame: addrFrame,
    wordFrame: wordFrame,
    saveCommandFrame: saveCommandFrame,
    saveStampFrame: saveStampFrame,
    classify: classify,
    takeWrite: takeWrite,
    blockOf: blockOf,
    wordsFromPayload: wordsFromPayload,
    nextCapture: nextCapture,
    captureOk: captureOk,
    neededReady: neededReady,
    backupReady: backupReady,
    formatWord: formatWord,
    powerKeyOf: powerKeyOf,
    powerList: powerList,
    profileOf: profileOf,
    buildBaseMap: buildBaseMap,
    backupObject: backupObject,
    originalFilename: originalFilename,
    shouldCaptureOriginal: shouldCaptureOriginal,
    wordsFromBackup: wordsFromBackup,
    buildRestore: buildRestore,
    readbackChecks: readbackChecks,
    motorRpm: motorRpm,
    speedKmh: speedKmh
  };

  root.FD = FD;
  if (typeof module === 'object' && module.exports) module.exports = FD;
})(typeof globalThis !== 'undefined' ? globalThis : this);
