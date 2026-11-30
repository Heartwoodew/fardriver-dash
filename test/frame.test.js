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
check(backup.version === 'v17' && backup.coverage === FD.PARAM_BLOCKS.length + '/' + FD.PARAM_BLOCKS.length, 'backup coverage');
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
check(html.includes('app.js?v=17') && html.includes('protocol.js?v=17'), 'html cache version');
check(sw.includes("fardash-v17"), 'service worker cache');
check(app.includes("APP_VER='v17'") && app.includes('sw.js?v=17'), 'app version');
check(html.includes('Write path verified on other Fardriver firmware only; backup first.'), 'banner');
check(app.includes('ND96850') || html.includes('ND96850'), 'ND96850 is in the app');

console.log('ok ' + n + ' checks');
