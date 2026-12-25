/* Frame builder and CRC checks. Run: node test/frame.test.js */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const FD = require('../protocol.js');

let n = 0;
function check(cond, msg) {
  assert.ok(cond, msg);
  n++;
}

const CANON = [
  0xE2, 0xE8, 0xEE, 0x00, 0x06, 0x0C, 0x12,
  0xE2, 0xE8, 0xEE, 0x18, 0x1E, 0x24, 0x2A,
  0xE2, 0xE8, 0xEE, 0x30, 0x5D, 0x63, 0x69,
  0xE2, 0xE8, 0xEE, 0x7C, 0x82, 0x88, 0x8E,
  0xE2, 0xE8, 0xEE, 0x94, 0x9A, 0xA0, 0xA6,
  0xE2, 0xE8, 0xEE, 0xAC, 0xB2, 0xB8, 0xBE,
  0xE2, 0xE8, 0xEE, 0xC4, 0xCA, 0xD0,
  0xE2, 0xE8, 0xEE, 0xD6, 0xDC, 0xF4, 0xFA
];

assert.deepStrictEqual(Array.from(FD.ADDR), CANON);
check(FD.ADDR.length === 55, 'address table length');
check(FD.ADDR[3] === 0x00, '4th entry is 0x00');
check(FD.ADDR[3] !== 0xE4, '4th entry is not 0xE4');

const example = FD.wordFrame(0x2F, 0x0041);
check(FD.toHex(example) === 'aac62f2f410089a0', 'verified word frame');
check(example[1] === 0xC6 && example.length === 8, 'word frame is 0xC6 and 8 bytes');
check(example[1] !== 0x46, 'length byte is not 0x46');
const exampleCrc = FD.crc16(example, 6);
check(exampleCrc === 0xA089, 'CRC of AA C6 2F 2F 41 00 is 0xA089');
check((example[6] | (example[7] << 8)) === exampleCrc, 'CRC stored low byte first');

const hello = FD.commandFrame(19, 7, 1, 95);
check(FD.toHex(hello) === 'aa13ec07015f10ef', 'hello frame');
check(FD.toHex(FD.HELLO) === 'aa13ec07015f10ef', 'HELLO constant');
check(FD.isHello(hello) && FD.isHello(FD.HELLO), 'hello recognised');

const other13 = FD.commandFrame(19, 7, 10, 56);
check(FD.toHex(other13) !== FD.HELLO_HEX, 'second-section request is not the hello');
check(!FD.isHello(other13), 'other 0x13 is not hello');
check(FD.takeWrite(other13, null).ok === false, 'other 0x13 blocked with no session');
const sneak = { active: true, allow: 'ram', expectHex: FD.toHex(other13) };
check(FD.takeWrite(other13, sneak).ok === false, 'other 0x13 blocked even if queued');
check(sneak.expectHex === FD.toHex(other13), 'rejected frame is not consumed');

check(FD.toHex(FD.saveCommandFrame()) === 'aac6a0a08804c50c', 'save command 88 04');
assert.throws(() => FD.addrFrame(0xA0, [0x88, 0x08]), /88 04/);
assert.throws(() => FD.addrFrame(0xA0, [0x88, 0x02]), /88 04/);
check(true, 'other 88xx payloads throw');

function bodyCrc(bytes) {
  const c = FD.crc16(bytes, bytes.length);
  return FD.toHex(bytes) + (c & 255).toString(16).padStart(2, '0') + ((c >> 8) & 255).toString(16).padStart(2, '0');
}
check(bodyCrc([0xAA, 0xC6, 0xA0, 0xA0, 0x88, 0x08]) === 'aac6a0a08808c509', 'factory-reset CRC is known and not buildable');
check(bodyCrc([0xAA, 0xC6, 0xAB, 0xAB, 0x34, 0x14]) === 'aac6abab3414c7e6', 'PIN frame CRC is known');
assert.throws(() => FD.addrFrame(0xAB, [0x34, 0x14]), /not writable/);
assert.throws(() => FD.addrFrame(0x0C, [0x00, 0x00]), /not writable/);
assert.throws(() => FD.addrFrame(0x25, [0x00, 0x10]), /not writable/);
assert.throws(() => FD.addrFrame(0x84, [0x00, 0x00]), /not writable/);
assert.throws(() => FD.addrFrame(0x88, [0x64, 0x64]), /not writable/);
assert.throws(() => FD.addrFrame(0x92, [0x00, 0x00]), /not writable/);
assert.throws(() => FD.addrFrame(0x08, [0x00, 0x00]), /not writable/);
assert.throws(() => FD.addrFrame(0xD1, [0x00, 0x00]), /not writable/);
check(true, 'never-write addresses throw');

const pin = Uint8Array.from([0xAA, 0xC6, 0xAB, 0xAB, 0x34, 0x14, 0xC7, 0xE6]);
const pinSession = { active: true, allow: 'ram', expectHex: FD.toHex(pin) };
check(FD.takeWrite(pin, pinSession).ok === false, 'PIN frame blocked');
const reset = Uint8Array.from([0xAA, 0xC6, 0xA0, 0xA0, 0x88, 0x08, 0xC5, 0x09]);
const saveSession = { active: true, allow: 'save', expectHex: FD.toHex(reset) };
check(FD.takeWrite(reset, saveSession).ok === false, 'factory reset blocked on the save path');

const save = FD.saveCommandFrame();
const okSave = { active: true, allow: 'save', expectHex: FD.toHex(save) };
check(FD.takeWrite(save, okSave).ok === true && okSave.expectHex === null, 'queued save command allowed once');
check(FD.takeWrite(save, okSave).ok === false, 'save command not allowed twice');

const stamp = FD.saveStampFrame(new Date(2026, 10, 30, 21, 22, 5));
check(stamp.frame[1] === 0xCA, 'stamp length byte is 0xCA');
check(FD.toHex(stamp.frame).slice(0, 16) === 'aaca22221a0b1e15', 'stamp payload yy mo d h');
check(stamp.payload.join(',') === '26,11,30,21,22,5', 'stamp bytes');
const checks = FD.readbackChecks(stamp);
assert.deepStrictEqual(checks, [
  { addr: 0x22, word: 26 | (11 << 8) },
  { addr: 0x23, word: 30 | (21 << 8) },
  { addr: 0x24, word: 22 | (5 << 8) }
]);
check(true, 'stamp read-back words');
const stampSession = { active: true, allow: 'ram', expectHex: FD.toHex(stamp.frame) };
check(FD.takeWrite(stamp.frame, stampSession).ok === false, 'stamp blocked during a RAM session');
const stampSave = { active: true, allow: 'save', expectHex: FD.toHex(stamp.frame) };
check(FD.takeWrite(stamp.frame, stampSave).ok === true, 'stamp allowed during save');

check(FD.takeWrite(FD.HELLO, { active: false, allow: null, expectHex: null }).ok === true, 'hello allowed with no session');
const during = { active: true, allow: 'ram', expectHex: 'aac62f2f410089a0' };
check(FD.takeWrite(FD.HELLO, during).kind === 'hello' && during.expectHex === 'aac62f2f410089a0', 'hello does not consume the queued frame');
check(FD.takeWrite(example, during).ok === true && during.expectHex === null, 'queued word frame allowed');

function withBits(word, lo, bits, value) {
  const mask = ((1 << bits) - 1) << lo;
  return ((word & ~mask) | ((value & ((1 << bits) - 1)) << lo)) & 0xFFFF;
}
const base = 0xABCD;
const cfg = { model: 'ND96850', series: '20S-NMC', polePairs: 5, bms: 200, bmschg: 30, phmax: 400 };
const plan = FD.buildBaseMap(cfg, () => base, { requireReady: true });
check(plan.ok, 'base map builds: ' + plan.errors.join('; '));
const by = {};
plan.entries.forEach(e => { by[e.addr] = e; });
check(plan.entries.length === FD.BASE_ADDRS.length, 'one entry per allowlisted address');
check(by[0x14].word === ((base & 0xFF00) | 5), 'pole pairs keep the high byte');
check(by[0x0B].word === withBits(base, 13, 2, 3), 'park bits 13-14 set to 3');
check(((by[0x0B].word >> 4) & 7) === ((base >> 4) & 7), 'temperature-sensor bits unchanged');
check(by[0x1A].word === withBits(withBits(base, 0, 2, 2), 2, 2, 0), 'follow 2, throttle response 0');
check(((by[0x1A].word >> 4) & 0xFFF) === ((base >> 4) & 0xFFF), 'other 0x1A bits unchanged');
check(by[0x15].word === 6500 && by[0x16].word === 12000 && by[0x17].word === 720, 'speed, power, voltage');
check(by[0x19].word === 720 && by[0x26].word === 720, 'line current raw 720');
check(by[0x2D].word === 1280 && by[0x27].word === 1280, 'phase current raw 1280');
check(by[0x1F].word === 620, '20S low voltage');
check(by[0xBE].word === ((base & 0xFF00) | 2), 'low-voltage way 2');
check(by[0x28].word === 2600 && by[0x2A].word === 4550 && by[0x29].word === 900, 'gear speeds');
check(by[0x2B].word === 48 && by[0x2F].word === 32, 'decel and accel');
check(by[0x30].word === 20 && by[0x31].word === 28, 'regen amps, not x4');
check(by[0x32].word === (64 | (90 << 8)) && by[0x33].word === (64 | (90 << 8)), 'ratio bytes 64/90');
plan.entries.forEach(e => {
  check(e.frame && e.frame[1] === 0xC6 && e.frame.length === 8, 'entry frame ' + e.label);
  check(FD.classify(e.frame) && FD.classify(e.frame).type === 'word', 'entry classifies as a word');
  check(!FD.denied(e.addr), 'entry not denied');
  check(e.addr !== 0xA0 && e.addr !== 0x22 && e.addr !== 0x0C, 'entry is not a forbidden address');
});

const s21 = FD.buildBaseMap(Object.assign({}, cfg, { series: '21S-NMC' }), () => base, { requireReady: true });
const s24 = FD.buildBaseMap(Object.assign({}, cfg, { series: '24S-LFP' }), () => base, { requireReady: true });
const s23 = FD.buildBaseMap(Object.assign({}, cfg, { series: '23S-LFP' }), () => base, { requireReady: true });
check(s21.entries.find(e => e.addr === 0x1F).word === 651, '21S low voltage');
check(s24.entries.find(e => e.addr === 0x1F).word === 720, '24S LFP low voltage');
check(s23.entries.find(e => e.addr === 0x1F).word === 690, '23S LFP low voltage');

const clamped = FD.buildBaseMap(Object.assign({}, cfg, { bms: 100, phmax: 100, bmschg: 10 }), () => base, { requireReady: true });
check(clamped.ok, 'clamped map builds');
check(clamped.entries.find(e => e.addr === 0x19).word === 360, 'line clamped to 0.9×100 A');
check(clamped.entries.find(e => e.addr === 0x2D).word === 400, 'phase clamped to motor max');
check(clamped.entries.find(e => e.addr === 0x30).word === 8 && clamped.entries.find(e => e.addr === 0x31).word === 8, 'regen clamped to charge limit − 2');

const noSeries = FD.buildBaseMap(Object.assign({}, cfg, { series: '' }), () => base, { requireReady: true });
check(!noSeries.ok && noSeries.entries.every(e => e.frame === null), 'no default pack series and no frames');
const unstable = FD.buildBaseMap(cfg, () => null, { requireReady: true });
check(!unstable.ok && unstable.entries.every(e => e.frame === null), 'refuse when the block is not stable');

let cap = null;
cap = FD.nextCapture(cap, [1, 2, 3, 4, 5, 6]);
check(!cap.stable && cap.seen === 1, 'first capture is not stable');
cap = FD.nextCapture(cap, [1, 2, 3, 4, 5, 6]);
check(cap.stable && cap.seen === 2 && FD.captureOk(cap), 'second equal capture is stable');
cap = FD.nextCapture(cap, [1, 2, 3, 4, 5, 9]);
check(!cap.stable, 'a changed block is not stable');

const caps = {};
FD.PARAM_BLOCKS.forEach((b, i) => {
  const words = [i, i + 1, i + 2, i + 3, i + 4, i + 5].map(x => x & 0xFFFF);
  caps[b] = FD.nextCapture(FD.nextCapture(null, words), words);
  caps[b].id = i;
  caps[b].hex = 'aa';
});
check(FD.backupReady(caps).ok && FD.neededReady(caps).ok, 'full capture is ready');
const backup = JSON.parse(JSON.stringify(FD.backupObject(caps, { device: 'test' })));
check(FD.PARAM_BLOCKS.length === 31, '31 param blocks');
check(backup.version === 'v21' && backup.coverage === '31/31', 'backup coverage');
const restored = FD.wordsFromBackup(backup);
FD.BASE_ADDRS.forEach(addr => check(restored[addr] === caps[FD.blockOf(addr)].words[addr - FD.blockOf(addr)], 'backup word ' + addr));
const restorePlan = FD.buildRestore(restored);
check(restorePlan.ok && restorePlan.entries.every(e => e.frame && e.frame[1] === 0xC6), 'restore frames');
delete restored[0x14];
check(FD.buildRestore(restored).ok === false, 'partial backup is refused');

const speedCfg = { pp: 5, rf: 4, igr: 2.37, gr: 6.5, diff: 3.909, wheel: 2.55 };
const at1 = FD.speedKmh(1000, Object.assign({}, speedCfg, { igr: 1 }));
const atGear = FD.speedKmh(1000, speedCfg);
check(Math.abs(at1 / atGear - 2.37) < 1e-9, 'internal gearbox divides speed');
check(FD.speedKmh(0, speedCfg) === 0 && FD.speedKmh(-5, speedCfg) === 0, 'negative raw speed is 0');
check((0x8000 & FD.FAULT_MASK) === 0 && (0x0001 & FD.FAULT_MASK) === 1, 'brake bit ignored, other faults kept');

const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const sw = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
const app = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
check(html.includes('app.js?v=21') && html.includes('protocol.js?v=21') && html.includes('datalog.js?v=21') && html.includes('ride.js?v=21'), 'html cache version');
check(sw.includes("fardash-v21") && !sw.includes('fardash-v20'), 'service worker cache');
check(app.includes("APP_VER='v21'") && app.includes('sw.js?v=21') && !app.includes("APP_VER='v20'"), 'app version');
check(html.includes('Write path verified on other Fardriver firmware only; backup first.'), 'banner');
check(app.includes('ND96850') && html.includes('ND96850'), 'ND96850 is in the app');
check(html.includes('id="profile"') && html.includes('value="ND72450"') && html.includes('value="ND96850"'), 'profile selector');
check(html.includes('id="power"') && html.includes('id="powerSelect"') && html.includes('id="activeprof"'), 'power preset controls');
check(html.includes('Write method is not yet tested on the ND72450.'), 'ND72450 untested note');
check(html.includes('rel="icon"') && html.includes('href="icon.svg"'), 'svg favicon link');
check(html.includes('id="btOrig"') && html.includes('Download original backup'), 'original download button');
check(clamped.notes.some(s => s.indexOf('from 180 A') >= 0), 'ND96850 line clamp note');
check(clamped.notes.some(s => s.indexOf('from 320 A') >= 0), 'ND96850 phase clamp note');
check(!plan.notes.some(s => /not yet tested/.test(s)), 'ND96850 map stays the tested profile');

const p96 = FD.profileOf('ND96850');
const p72 = FD.profileOf('ND72450');
const p1000 = FD.profileOf('ND961000');
check(p96.lineA === 180 && p96.phaseA === 320 && p96.accel === 32 && p96.decel === 48 && p96.stopBack === 20 && p96.maxBack === 28, 'ND96850 starter');
check(p96.lineMax === 450 && p96.phaseMax === 850 && p96.tested === true && p96.ratedV === 720 && p96.maxRpm === 6500, 'ND96850 hardware');
check(p72.lineA === 150 && p72.phaseA === 300 && p72.accel === 20 && p72.decel === 30 && p72.stopBack === 12 && p72.maxBack === 16, 'ND72450 starter');
check(p72.lineMax === 200 && p72.phaseMax === 450 && p72.tested === false && p72.ratedV === 720, 'ND72450 hardware ceiling');
check(p72.lineA < p96.lineA && p72.phaseA < p96.phaseA && p72.stopBack < p96.stopBack && p72.maxBack < p96.maxBack, 'ND72450 currents stay under the crawler map');
check(p1000.lineA === 180 && p1000.phaseA === 320 && p1000.lineMax == null && p1000.phaseMax === 1000, 'ND961000 keeps the crawler targets');

const nd72cfg = { model: 'ND72450', series: '20S-NMC', polePairs: 5, bms: 200, bmschg: 30, phmax: 400 };
const nd72 = FD.buildBaseMap(nd72cfg, () => base, { requireReady: true });
check(nd72.ok, 'ND72450 map builds: ' + nd72.errors.join('; '));
check(nd72.notes.some(s => /not yet tested on the ND72450/.test(s)), 'ND72450 plan notes the untested write');
const by72 = {};
nd72.entries.forEach(e => { by72[e.addr] = e; });
check(by72[0x19].word === 600 && by72[0x26].word === 600, 'ND72450 line is 150 A');
check(by72[0x2D].word === 1200 && by72[0x27].word === 1200, 'ND72450 phase is 300 A');
check(by72[0x17].word === 720, 'ND72450 rated voltage is 72 V');
check(by72[0x2F].word === 20 && by72[0x2B].word === 30, 'ND72450 conservative accel and decel');
check(by72[0x30].word === 12 && by72[0x31].word === 16, 'ND72450 brake-only regen');
check(by72[0x0B].word === withBits(base, 13, 2, 3), 'ND72450 hill hold off');
check(by72[0x1A].word === withBits(withBits(base, 0, 2, 2), 2, 2, 0), 'ND72450 line throttle');
check(by72[0x14].word === ((base & 0xFF00) | 5), 'ND72450 pole pairs keep the high byte');
check(by72[0x15].word === 6500 && by72[0x28].word === 2600 && by72[0x2A].word === 4550 && by72[0x29].word === 900, 'ND72450 gear speeds');
check(by72[0x1F].word === 620, 'ND72450 20S cutoff');
['20S-NMC', '21S-NMC', '23S-LFP', '24S-LFP'].forEach(series => {
  const expect = { '20S-NMC': 620, '21S-NMC': 651, '23S-LFP': 690, '24S-LFP': 720 }[series];
  ['ND96850', 'ND72450'].forEach(model => {
    const built = FD.buildBaseMap(Object.assign({}, nd72cfg, { model: model, series: series }), () => base, { requireReady: true });
    check(built.ok && built.entries.find(e => e.addr === 0x1F).word === expect, model + ' ' + series + ' cutoff');
  });
});
const sameAddrs = [0x0B, 0x14, 0x15, 0x16, 0x17, 0x1A, 0x1F, 0x28, 0x29, 0x2A, 0x32, 0x33, 0xBE];
sameAddrs.forEach(addr => check(by72[addr].word === by[addr].word, 'shared word ' + addr.toString(16)));
nd72.entries.forEach(e => {
  check(e.frame && e.frame[1] === 0xC6 && FD.classify(e.frame).type === 'word', 'ND72450 frame ' + e.label);
  check(!FD.denied(e.addr) && e.addr !== 0xA0 && e.addr !== 0x0C && e.addr !== 0x25, 'ND72450 entry is allowlisted');
});

const pushed = FD.buildBaseMap({ model: 'ND72450', series: '24S-LFP', polePairs: 5, bms: 450, bmschg: 80, phmax: 850 }, () => base, { requireReady: true });
check(pushed.ok, 'ND72450 map builds when BMS values are above its starter');
check(pushed.entries.find(e => e.addr === 0x19).word === 600, '450 A BMS does not push 180 A onto the ND72450');
check(pushed.entries.find(e => e.addr === 0x2D).word === 1200, '850 A phase setting does not push 320 A onto the ND72450');
check(pushed.entries.find(e => e.addr === 0x30).word === 12 && pushed.entries.find(e => e.addr === 0x31).word === 16, 'high charge limit keeps ND72450 regen');
check(pushed.entries.find(e => e.addr === 0x1F).word === 720, 'ND72450 24S cutoff');
const hot = FD.buildBaseMap({ model: 'ND72450', series: '21S-NMC', polePairs: 5, bms: 5000, bmschg: 500, phmax: 5000 }, () => base, { requireReady: true });
check(hot.ok && hot.entries.find(e => e.addr === 0x19).word <= 200 * 4 && hot.entries.find(e => e.addr === 0x2D).word <= 450 * 4, 'ND72450 stays inside 200 A / 450 A');
check(hot.entries.find(e => e.addr === 0x19).word === 600 && hot.entries.find(e => e.addr === 0x2D).word === 1200, 'starter cap holds when BMS is unbounded');
const low72 = FD.buildBaseMap({ model: 'ND72450', series: '23S-LFP', polePairs: 5, bms: 100, bmschg: 10, phmax: 100 }, () => base, { requireReady: true });
check(low72.ok && low72.entries.find(e => e.addr === 0x19).word === 360, 'ND72450 line follows 0.9× BMS when lower');
check(low72.entries.find(e => e.addr === 0x2D).word === 400, 'ND72450 phase follows the motor cap when lower');
check(low72.entries.find(e => e.addr === 0x30).word === 8 && low72.entries.find(e => e.addr === 0x31).word === 8, 'ND72450 regen follows charge limit minus 2');
check(low72.entries.find(e => e.addr === 0x1F).word === 690, 'ND72450 23S cutoff');

const nd1000 = FD.buildBaseMap(Object.assign({}, cfg, { model: 'ND961000' }), () => base, { requireReady: true });
check(nd1000.ok && nd1000.entries.find(e => e.addr === 0x19).word === 720 && nd1000.entries.find(e => e.addr === 0x2D).word === 1280, 'ND961000 map unchanged');

[[0x08, 0x08], [0x0C, 0x0C], [0x25, 0x25], [0x84, 0x85], [0x88, 0x9B], [0xAB, 0xB1], [0xD1, 0xD1]].forEach(([lo, hi]) => {
  for (let addr = lo; addr <= hi; addr++) {
    check(FD.denied(addr), 'denied ' + addr.toString(16));
    assert.throws(() => FD.addrFrame(addr, [0x11, 0x22]), /not writable|never-write/);
  }
});
check(FD.BASE_ADDRS.every(a => !FD.denied(a) && a !== 0x0C && a !== 0x25 && a !== 0xA0), 'allowlist stays off the never-write list');
function fromHex(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
  return out;
}
check(FD.classify(Uint8Array.from([0xAA, 0xC6, 0xA0, 0xA0, 0x88, 0x08, 0xC5, 0x09])) == null, 'factory reset does not classify');
check(FD.classify(fromHex(bodyCrc([0xAA, 0xC6, 0x85, 0x85, 0x10, 0x00]))) == null, 'temperature limit is not a word write');
check(FD.classify(fromHex(bodyCrc([0xAA, 0xC6, 0x92, 0x92, 0x00, 0x00]))) == null, 'regen curve is not a word write');
check(FD.classify(fromHex(bodyCrc([0xAA, 0xC6, 0xAB, 0xAB, 0x34, 0x14]))) == null, 'PIN frame is not a word write');

check(FD.originalFilename(new Date('2026-12-12T06:41:00Z')) === 'fardriver-original-2026-12-12T06-41-00.json', 'original filename');
check(/^fardriver-original-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.json$/.test(FD.originalFilename(new Date())), 'original filename shape');
const readyState = { connected: true, demo: false, ready: true, done: false, wrote: false };
check(FD.shouldCaptureOriginal(readyState), 'auto backup when the full snapshot is ready');
check(!FD.shouldCaptureOriginal(Object.assign({}, readyState, { demo: true })), 'demo mode does not auto backup');
check(!FD.shouldCaptureOriginal(Object.assign({}, readyState, { connected: false })), 'disconnect does not auto backup');
check(!FD.shouldCaptureOriginal(Object.assign({}, readyState, { ready: false })), 'partial capture does not auto backup');
check(!FD.shouldCaptureOriginal(Object.assign({}, readyState, { done: true })), 'auto backup runs once per connection');
check(!FD.shouldCaptureOriginal(Object.assign({}, readyState, { wrote: true })), 'a write closes the original snapshot');
check(!FD.shouldCaptureOriginal(null) && !FD.shouldCaptureOriginal({}), 'empty capture state is refused');
const partialCaps = Object.assign({}, caps);
delete partialCaps[FD.PARAM_BLOCKS[0]];
check(!FD.backupReady(partialCaps).ok, 'one missing block is not a full snapshot');
check(!FD.shouldCaptureOriginal({ connected: true, demo: false, ready: FD.backupReady(partialCaps).ok, done: false, wrote: false }), 'auto backup waits for 31/31');
check(FD.shouldCaptureOriginal({ connected: true, demo: false, ready: FD.backupReady(caps).ok, done: false, wrote: false }), 'auto backup at 31/31');
const original = JSON.parse(JSON.stringify(FD.backupObject(caps, { role: 'original', device: 'controller' })));
original.role = 'original';
const originalWords = FD.wordsFromBackup(original);
const originalPlan = FD.buildRestore(originalWords);
check(original.coverage === '31/31' && originalPlan.ok, 'original snapshot can be restored');
originalPlan.entries.forEach(e => check(e.frame && !FD.denied(e.addr) && FD.classify(e.frame).type === 'word', 'restore frame stays allowlisted'));

check(app.includes('FD.shouldCaptureOriginal') && app.includes('fd_original') && app.includes('FD.originalFilename'), 'app wires the original snapshot');
check(app.includes('demoUsed=true') && app.includes('demo:!!demo||demoUsed') && app.includes('demoUsed=false'), 'demo data cannot become the original snapshot');
const capStart = app.indexOf('function captureOriginal');
const capFn = app.slice(capStart, app.indexOf("$('btApply').onclick", capStart));
check(capFn.includes('localStorage.fd_original') && capFn.includes('anchorDownload') && capFn.indexOf('writeSteps') < 0, 'auto backup saves a file and does not write');
const writeAt = app.indexOf('async function writeSteps');
check(app.indexOf('wroteThisConn=true', writeAt) < app.indexOf('await submit(step.frame)', writeAt), 'a RAM write closes the original snapshot first');
const helloAt = app.indexOf('function startHello');
check(app.slice(helloAt, app.indexOf('function stopLink')).indexOf('wroteThisConn') < 0, 'keep-alive is not a settings write');
const modelFn = app.slice(app.indexOf('function setModel'), app.indexOf('function setPower'));
const powerFn = app.slice(app.indexOf('function setPower'), app.indexOf('function paintPowerCards'));
check(modelFn.includes('disarm()') && modelFn.includes('renderMap()') && modelFn.includes('fd_model'), 'controller switch disarms and redraws');
check(powerFn.includes('disarm()') && powerFn.includes('renderMap()') && powerFn.includes('fd_power'), 'power switch disarms and redraws');
check(app.includes("if($('profile'))$('profile').querySelectorAll('button')") && app.includes('setPower(b.dataset.power)'), 'segmented controller and power buttons');
check(app.includes("['ok_pp','ok_pack','ok_safe','ok_app']") && app.includes('Demo mode cannot write.') && app.includes("writeSteps(plan.entries,'ram')"), 'apply gates stay in place');
check(app.includes('saveCommandFrame') && app.indexOf('88 08') < 0, 'save stays on the 88 04 command');
check(app.includes('requestAnimationFrame') && app.includes('function queueRender') && app.includes('paintNum'), 'telemetry uses rAF and skips unchanged values');
check(app.includes('demoParams') && app.includes('demoUsed=true'), 'demo mode fills param blocks for map inspection');
check(html.includes('data-t="log"') && html.includes('id="btRec"') && html.includes('id="t-log"'), 'datalog tab and record button');
check(html.includes('id="recbar"') && html.includes('Export CSV'), 'recording indicator and CSV export');
check(html.includes('id="autorec"') && html.includes('Logs auto-delete after 7 days.'), 'auto-record toggle and retention note');
check(app.includes('FDLog.pushSample') && app.includes('createBrowserStore') && app.includes('indexedDB.open'), 'app records and persists logs');
check(app.includes('maybeAutoStart') && app.includes('maybeAutoStop') && app.includes('pruneExpiredLogs') && app.includes('FDLog.shouldSaveLog'), 'app auto-records sessions and prunes old logs');
check(app.includes('if(S.v==null&&S.a==null)return') && app.includes('0xDB:38') && app.includes('demoTick();demo=setInterval'), 'recording waits for live telemetry');
check(app.includes('FDLog.phaseCurrent') && app.includes('FDLog.throttleDepth'), 'phase current and throttle are decoded for logs');
check(fs.existsSync(path.join(root, 'datalog.js')) && fs.existsSync(path.join(root, 'ride.js')), 'datalog and ride helpers are present');
check(html.includes('id="btDrive"') && html.includes('id="btTheme"') && html.includes('id="alerts"'), 'v21 Drive Mode, Daylight, and Alerts controls');
check(html.includes('id="btPeakReset"') && html.includes('id="faultlog"') && html.includes('id="logevents"'), 'v21 peaks, fault log, and chart events');
check(app.includes('88 04') || app.includes('saveCommandFrame'), 'save path stays on 88 04');
check(!app.includes('0x84') && app.includes('saveCommandFrame'), 'app still does not write temperature limits');

const EXPECT = {
  ND96850: {
    eco: { lineA: 70, phaseA: 160, accel: 18, decel: 30, stopBack: 12, maxBack: 18 },
    crawl: { lineA: 120, phaseA: 240, accel: 24, decel: 38, stopBack: 16, maxBack: 22 },
    trail: { lineA: 180, phaseA: 320, accel: 32, decel: 48, stopBack: 20, maxBack: 28 },
    full: { lineA: 195, phaseA: 380, accel: 38, decel: 54, stopBack: 22, maxBack: 28 }
  },
  ND72450: {
    eco: { lineA: 60, phaseA: 140, accel: 14, decel: 22, stopBack: 8, maxBack: 12 },
    crawl: { lineA: 100, phaseA: 220, accel: 18, decel: 26, stopBack: 10, maxBack: 14 },
    trail: { lineA: 150, phaseA: 300, accel: 20, decel: 30, stopBack: 12, maxBack: 16 },
    full: { lineA: 190, phaseA: 400, accel: 26, decel: 36, stopBack: 14, maxBack: 18 }
  }
};
check(FD.POWER_ORDER.join(',') === 'eco,crawl,trail,full', 'four power tiers');
check(FD.powerKeyOf() === 'trail' && FD.powerKeyOf('FULL') === 'full' && FD.powerKeyOf('nope') === 'trail', 'power key defaults to trail');
['ND96850', 'ND72450'].forEach(model => {
  FD.POWER_ORDER.forEach(power => {
    const want = EXPECT[model][power];
    const prof = FD.profileOf(model, power);
    check(prof.lineA === want.lineA && prof.phaseA === want.phaseA && prof.accel === want.accel && prof.decel === want.decel && prof.stopBack === want.stopBack && prof.maxBack === want.maxBack, model + ' ' + power + ' targets');
    check(prof.ratedV === 720 && prof.maxRpm === 6500 && prof.power === power, model + ' ' + power + ' keeps 72 V / 6500 rpm');
    const built = FD.buildBaseMap({ model: model, power: power, series: '20S-NMC', polePairs: 5, bms: 250, bmschg: 30, phmax: 400 }, () => base, { requireReady: true });
    check(built.ok, model + ' ' + power + ' map builds: ' + built.errors.join('; '));
    const got = {};
    built.entries.forEach(e => { got[e.addr] = e; });
    const lineCap = Math.min(want.lineA, 0.9 * 250, model === 'ND72450' ? 200 : 450);
    const phaseCap = Math.min(want.phaseA, 400, model === 'ND72450' ? 450 : 850);
    check(got[0x19].word === Math.floor(lineCap * 4 + 1e-9) && got[0x26].word === got[0x19].word, model + ' ' + power + ' line raw');
    check(got[0x2D].word === Math.floor(phaseCap * 4 + 1e-9) && got[0x27].word === got[0x2D].word, model + ' ' + power + ' phase raw');
    check(got[0x2F].word === want.accel && got[0x2B].word === want.decel, model + ' ' + power + ' ramps');
    check(got[0x30].word === want.stopBack && got[0x31].word === want.maxBack, model + ' ' + power + ' regen');
    check(got[0x0B].word === withBits(base, 13, 2, 3), model + ' ' + power + ' hill hold off');
    check(got[0x14].word === ((base & 0xFF00) | 5) && got[0x17].word === 720 && got[0x15].word === 6500, model + ' ' + power + ' motor constants');
    check(got[0x1A].word === withBits(withBits(base, 0, 2, 2), 2, 2, 0), model + ' ' + power + ' line throttle');
    built.entries.forEach(e => {
      check(e.frame && e.frame[1] === 0xC6 && FD.classify(e.frame).type === 'word', model + ' ' + power + ' frame ' + e.label);
      check(!FD.denied(e.addr) && e.addr !== 0xA0 && e.addr !== 0x22 && e.addr !== 0x0C && e.addr !== 0x25, model + ' ' + power + ' allowlisted');
      check(FD.BASE_ADDRS.indexOf(e.addr) >= 0, model + ' ' + power + ' stays on the base-map list');
    });
    check(got[0x19].word / 4 <= (model === 'ND72450' ? 200 : 200) + 1e-6, model + ' ' + power + ' line stays inside the 200 A pack');
    check(got[0x2D].word / 4 <= 400 + 1e-6, model + ' ' + power + ' phase stays inside the 400 A motor cap');
    check(got[0x31].word <= 28, model + ' ' + power + ' regen stays under the 30 A charge limit');
  });
});
const full96 = FD.buildBaseMap({ model: 'ND96850', power: 'full', series: '21S-NMC', polePairs: 5, bms: 200, bmschg: 30, phmax: 400 }, () => base, { requireReady: true });
check(full96.ok && full96.entries.find(e => e.addr === 0x19).word === 720, 'ND96850 Full clamps to 0.9× 200 A BMS');
check(full96.entries.find(e => e.addr === 0x2D).word === 1520, 'ND96850 Full writes 380 A phase');
check(full96.notes.some(s => s.indexOf('from 195 A') >= 0), 'ND96850 Full notes the BMS line clamp');
const open96 = FD.buildBaseMap({ model: 'ND96850', power: 'full', series: '21S-NMC', polePairs: 5, bms: 220, bmschg: 30, phmax: 400 }, () => base, { requireReady: true });
check(open96.ok && open96.entries.find(e => e.addr === 0x19).word === 780, 'ND96850 Full writes 195 A when BMS headroom allows');
const full72 = FD.buildBaseMap({ model: 'ND72450', power: 'full', series: '24S-LFP', polePairs: 5, bms: 200, bmschg: 30, phmax: 450 }, () => base, { requireReady: true });
check(full72.ok && full72.entries.find(e => e.addr === 0x19).word === 720, 'ND72450 Full clamps to 0.9× 200 A BMS');
check(full72.entries.find(e => e.addr === 0x2D).word === 1600, 'ND72450 Full writes 400 A phase');
const open72 = FD.buildBaseMap({ model: 'ND72450', power: 'full', series: '24S-LFP', polePairs: 5, bms: 220, bmschg: 30, phmax: 450 }, () => base, { requireReady: true });
check(open72.ok && open72.entries.find(e => e.addr === 0x19).word === 760, 'ND72450 Full writes 190 A when BMS headroom allows');
check(open72.entries.find(e => e.addr === 0x19).word <= 200 * 4 && open72.entries.find(e => e.addr === 0x2D).word <= 450 * 4, 'ND72450 Full stays inside 200 A / 450 A hardware');
const hotFull = FD.buildBaseMap({ model: 'ND72450', power: 'full', series: '20S-NMC', polePairs: 5, bms: 5000, bmschg: 500, phmax: 5000 }, () => base, { requireReady: true });
check(hotFull.ok && hotFull.entries.find(e => e.addr === 0x19).word === 760 && hotFull.entries.find(e => e.addr === 0x2D).word === 1600, 'ND72450 Full cap holds when BMS is unbounded');
const ecoLow = FD.buildBaseMap({ model: 'ND96850', power: 'eco', series: '23S-LFP', polePairs: 5, bms: 50, bmschg: 10, phmax: 100 }, () => base, { requireReady: true });
check(ecoLow.ok && ecoLow.entries.find(e => e.addr === 0x19).word === 180, 'Eco line follows 0.9× BMS when lower');
check(ecoLow.entries.find(e => e.addr === 0x2D).word === 400, 'Eco phase follows the motor cap when lower');
check(ecoLow.entries.find(e => e.addr === 0x30).word === 8 && ecoLow.entries.find(e => e.addr === 0x31).word === 8, 'Eco regen follows charge limit minus 2');
const crawl72 = FD.buildBaseMap({ model: 'ND72450', power: 'crawl', series: '20S-NMC', polePairs: 5, bms: 200, bmschg: 30, phmax: 400 }, () => base, { requireReady: true });
check(crawl72.ok && crawl72.entries.find(e => e.addr === 0x19).word === 400 && crawl72.entries.find(e => e.addr === 0x2D).word === 880, 'ND72450 Crawl writes 100 A / 220 A');
check(FD.profileOf('ND961000', 'eco').lineA === 70 && FD.profileOf('ND961000', 'full').phaseA === 380, 'ND961000 follows the ND96850 power tiers');
check(app.includes('armedKey=null;armedRestore=null;armedSave=false'), 'disarm clears Apply, Restore, and Save');

console.log('ok ' + n + ' checks');
