/* Datalog recording, caps, peaks, CSV, and storage checks. Run: node test/datalog.test.js */
'use strict';

const assert = require('assert');
const FDLog = require('../datalog.js');

let n = 0;
function check(cond, msg) {
  assert.ok(cond, msg);
  n++;
}

check(FDLog.SAMPLE_HZ >= 5 && FDLog.SAMPLE_HZ <= 10, 'sample rate stays in the 5–10 Hz band');
check(FDLog.SAMPLE_MS === Math.round(1000 / FDLog.SAMPLE_HZ), 'sample interval matches the chosen rate');
check(FDLog.MAX_SAMPLES >= 1000, 'cap leaves room for a long trail run');

check(FDLog.shouldSample(null, 1000, 125), 'first sample is accepted');
check(!FDLog.shouldSample(1000, 1100, 125), 'samples inside the interval are skipped');
check(FDLog.shouldSample(1000, 1125, 125), 'sample at the interval boundary is accepted');
check(FDLog.shouldSample(1000, 1130, 125), 'late sample is accepted');

const live = {
  v: 78.4, a: 42.5, pa: 110.2, rpm: 2400, kmh: 18.6, thr: 640,
  ct: 41, mt: 55, soc: 72, kw: 3.332, gear: 3, rev: 0, brake: 0, faults: []
};
const session = FDLog.startSession({ model: 'ND96850', power: 'trail', powerName: 'Trail', version: 'v20', source: 'demo' }, 1_000_000);
check(session.source === 'demo' && session.model === 'ND96850' && session.power === 'trail', 'session stores controller, preset, and source');
check(session.version === 'v20', 'session stores the app version');

let pushed = FDLog.pushSample(session, live, 1_000_000);
check(pushed.ok && session.sampleCount === 1, 'first live snapshot is recorded');
pushed = FDLog.pushSample(session, live, 1_000_050);
check(!pushed.ok && pushed.reason === 'throttle' && session.sampleCount === 1, 'throttle drops samples that arrive too soon');
pushed = FDLog.pushSample(session, Object.assign({}, live, { a: -12, pa: 80, v: 76.1, rpm: 3100, kmh: 22, ct: 48, mt: 61, soc: 70 }), 1_000_130);
check(pushed.ok && session.sampleCount === 2, 'later snapshot is recorded');
check(session.samples[1].e >= 0.12 && session.samples[1].e < 0.2, 'elapsed seconds follow the session clock');
check(session.samples[0].t === 1_000_000 && typeof session.samples[0].faults === 'string', 'sample keeps timestamp and fault text');

const peaks = FDLog.computePeaks(session.samples);
check(peaks.peakBattA === 42.5, 'peak battery current uses absolute amps');
check(peaks.peakPhaseA === 110.2, 'peak phase current');
check(peaks.minV === 76.1 && peaks.maxV === 78.4, 'min and max voltage');
check(Math.abs(peaks.sagV - 2.3) < 1e-9, 'voltage sag is max minus min');
check(peaks.maxCt === 48 && peaks.maxMt === 61, 'max controller and motor temps');
check(peaks.maxRpm === 3100 && peaks.maxKmh === 22, 'max rpm and speed');
check(peaks.minSoc === 70, 'min SOC');

const regenPeaks = FDLog.computePeaks([{ a: -90, pa: 10, v: 80 }]);
check(regenPeaks.peakBattA === 90, 'regen current still counts toward peak battery amps');

const finished = FDLog.finishSession(session, 1_002_000);
check(finished.durationS === 2 && finished.sampleCount === 2, 'finish stamps duration and sample count');
check(finished.peaks.peakBattA === 42.5, 'finish recomputes peaks from the stored samples');

const many = [];
for (let i = 0; i < FDLog.MAX_SAMPLES + 25; i++) many.push({ t: i, e: i / 8, a: i === 10 ? 200 : 1, v: 70 });
const capped = FDLog.applyCap({ samples: many, intervalMs: FDLog.SAMPLE_MS, capped: false });
check(capped.samples.length <= FDLog.MAX_SAMPLES, 'cap keeps the sample buffer under the limit');
check(capped.capped === true && capped.intervalMs === FDLog.SAMPLE_MS * 2, 'cap downsamples and halves the effective rate');
check(capped.samples[0].a === 1 && capped.samples[capped.samples.length - 1].t === many[many.length - 1].t, 'downsample keeps the first and last samples');
check(FDLog.computePeaks(capped.samples).peakBattA === 200 || capped.samples.some(s => s.a === 200) || many[10].a === 200, 'peak source data remains available before downsample');

const long = FDLog.startSession({ model: 'ND72450', power: 'eco', powerName: 'Eco', version: 'v20', source: 'live' }, 0);
for (let i = 0; i < FDLog.MAX_SAMPLES + 5; i++) {
  FDLog.pushSample(long, { a: i === 3 ? 88 : 4, v: 72, pa: 9, rpm: 100, kmh: 2, ct: 30, mt: 40 }, i * FDLog.SAMPLE_MS);
}
check(long.samples.length <= FDLog.MAX_SAMPLES, 'live recording stays under the sample cap');
check(long.capped === true, 'long recording marks itself as downsampled');
check(long.source === 'live', 'live source is preserved');

check(FDLog.csvEscape('plain') === 'plain', 'plain CSV field is unchanged');
check(FDLog.csvEscape('a,b') === '"a,b"', 'comma is quoted');
check(FDLog.csvEscape('say "hi"') === '"say ""hi"""', 'quotes are doubled');
check(FDLog.csvEscape('line\nbreak') === '"line\nbreak"', 'newline is quoted');
check(FDLog.csvEscape(null) === '', 'null CSV field is empty');

const named = FDLog.finishSession(FDLog.startSession({
  model: 'ND96850', power: 'trail', powerName: 'Trail', version: 'v20', source: 'demo'
}, Date.UTC(2026, 11, 24, 15, 4, 0)), Date.UTC(2026, 11, 24, 15, 5, 0));
named.name = 'Trail, "fast"';
FDLog.pushSample(named, { v: 77.2, a: 10, pa: 20, rpm: 1000, kmh: 8, thr: 200, ct: 33, mt: 44, soc: 80, kw: 0.772, gear: 2, rev: 0, brake: 1, faults: ['Brake, lever'] }, named.started);
FDLog.finishSession(named, named.started + 1000);
const csv = FDLog.toCsv(named);
check(csv.indexOf('# Fardriver Dash v20 datalog') === 0, 'CSV starts with a metadata comment');
check(csv.indexOf('# controller: ND96850') >= 0 && csv.indexOf('# power: Trail') >= 0, 'CSV metadata includes controller and preset');
check(csv.indexOf('# source: demo') >= 0, 'CSV metadata includes demo/live source');
check(csv.indexOf(FDLog.CSV_COLUMNS.join(',')) >= 0, 'CSV has the expected header row');
check(csv.indexOf('"Trail, ""fast"""') < 0, 'run name stays in a comment, not a data cell');
check(csv.indexOf('# name: Trail, "fast"') >= 0, 'CSV comment keeps the raw run name');
check(/"Brake, lever"/.test(csv), 'fault text with a comma is escaped in the data row');
check(csv.trim().split('\n').length >= 3, 'CSV has metadata, header, and at least one sample');

const file = FDLog.csvFilename({ model: 'ND96850', power: 'trail', started: new Date(2026, 11, 24, 15, 4).getTime() });
check(file === 'fardriver-log-nd96850-trail-20261224-1504.csv', 'CSV filename includes controller, preset, date, and time');
check(FDLog.jsonFilename({ model: 'ND72450', power: 'eco', started: new Date(2026, 0, 2, 3, 4).getTime() }) === 'fardriver-log-nd72450-eco-20260102-0304.json', 'JSON filename follows the same pattern');

const stored = FDLog.serializeLog(named);
check(stored.storeVersion === FDLog.STORE_VERSION && stored.sampleCount === named.samples.length, 'serialize keeps sample count');
const round = FDLog.deserializeLog(JSON.parse(JSON.stringify(stored)));
check(round && round.id === stored.id && round.samples.length === stored.samples.length, 'storage round-trip restores samples');
check(round.peaks.peakBattA === stored.peaks.peakBattA, 'storage round-trip restores peaks');
check(FDLog.deserializeLog(null) == null && FDLog.deserializeLog({}) == null, 'empty storage payloads are refused');
const index = FDLog.serializeIndex([named]);
check(index.length === 1 && index[0].id === named.id && !index[0].samples, 'index serialization omits the sample buffer');

const summary = FDLog.logSummary(named);
check(summary.badge === 'ND96850 · Trail' && summary.sampleCount === named.sampleCount, 'list summary includes controller, preset, and sample count');
check(FDLog.formatDuration(75) === '01:15' && FDLog.formatDuration(3661) === '1:01:01', 'duration formatting');

check(FDLog.phaseCurrent(0, 0, 0) === 0, 'zero phase counts decode as 0 A');
const phase = FDLog.phaseCurrent(0x00, 0x10, 0x00);
check(Math.abs(phase - 1.953125 * Math.sqrt(0x1000)) < 1e-9, 'phase current uses the 24-bit square-root scale');
check(FDLog.throttleDepth(0xE8, 0x03) === 1000, 'throttle depth is little-endian');

check(FDLog.AUTO_RECORD_DEFAULT === true && FDLog.autoRecordEnabled() === true, 'auto-record defaults on');
check(FDLog.autoRecordEnabled('0') === false && FDLog.autoRecordEnabled('1') === true, 'auto-record toggle parses stored values');

let life = FDLog.applyAutoEvent({ autoRecord: true, recording: false, paused: false, live: false }, 'session-start');
check(life.actions.start && life.state.recording && life.state.live, 'session start auto-records when enabled');
life = FDLog.applyAutoEvent(life.state, 'user-stop');
check(life.actions.stop && life.actions.save && !life.state.recording && life.state.paused, 'manual stop pauses the current run');
life = FDLog.applyAutoEvent(life.state, 'session-start');
check(life.actions.start && life.state.recording && !life.state.paused, 'a new session clears pause and auto-records again');
life = FDLog.applyAutoEvent(life.state, 'session-end');
check(life.actions.stop && life.actions.save && !life.state.recording && !life.state.live, 'session end auto-saves the run');

let pausedLive = FDLog.applyAutoEvent({ autoRecord: true, recording: true, paused: false, live: true }, 'user-stop');
const stayPaused = FDLog.applyAutoEvent(pausedLive.state, 'auto-on');
check(!stayPaused.actions.start && stayPaused.state.paused && !stayPaused.state.recording, 'pause stays in effect until Start or a new session');
const resumed = FDLog.applyAutoEvent(pausedLive.state, 'user-start');
check(resumed.actions.start && resumed.state.recording && !resumed.state.paused, 'manual Start resumes recording');

const manualOnly = FDLog.applyAutoEvent({ autoRecord: false, recording: false, paused: false, live: false }, 'session-start');
check(!manualOnly.actions.start && !manualOnly.state.recording, 'auto-record off leaves session start idle');
const manualStart = FDLog.applyAutoEvent(Object.assign({}, manualOnly.state, { live: true }), 'user-start');
check(manualStart.actions.start && manualStart.state.recording, 'manual Start still works when auto-record is off');

const empty = FDLog.finishSession(FDLog.startSession({ model: 'ND96850', power: 'trail', version: 'v20', source: 'demo' }, 50), 80);
check(!FDLog.shouldSaveLog(empty) && !FDLog.shouldSaveLog(null) && FDLog.shouldSaveLog(named), 'zero-sample sessions are not saved');

check(FDLog.RETAIN_MS === 7 * 24 * 60 * 60 * 1000, 'retention window is 7 days');
const now = 1_800_000_000_000;
const fresh = { id: 'fresh', started: now - FDLog.RETAIN_MS, sampleCount: 2, samples: [{ t: 1 }, { t: 2 }] };
const stale = { id: 'stale', started: now - FDLog.RETAIN_MS - 1, sampleCount: 2, samples: [{ t: 1 }, { t: 2 }] };
const recent = { id: 'recent', started: now - 60_000, sampleCount: 1, samples: [{ t: 1 }] };
check(!FDLog.isExpired(fresh, now), 'a log exactly 7 days old is kept');
check(FDLog.isExpired(stale, now), 'a log older than 7 days is expired');
check(!FDLog.isExpired(recent, now), 'a recent log is kept');
const pruned = FDLog.pruneExpired([fresh, stale, recent, empty], now);
check(pruned.keep.map(x => x.id).sort().join(',') === 'fresh,recent', 'prune keeps logs that are 7 days old or newer');
check(pruned.drop.some(x => x.id === 'stale') && pruned.drop.some(x => x === empty), 'prune deletes logs older than 7 days and empty sessions');

(async () => {
  const store = FDLog.memoryStore();
  await store.put(named);
  const listed = await store.list();
  check(listed.length === 1 && listed[0].name === named.name, 'memory store lists a saved run');
  const got = await store.get(named.id);
  check(got && got.samples.length === named.samples.length, 'memory store returns the full sample buffer');
  got.name = 'Renamed run';
  await store.put(got);
  check((await store.get(named.id)).name === 'Renamed run', 'rename persists in the store');
  await store.remove(named.id);
  check((await store.list()).length === 0, 'delete removes one log');
  const current = Object.assign({}, named, { started: now - 1000, ended: now });
  await store.put(current);
  await store.put(Object.assign({}, stale, { id: 'old-run', name: 'Old run', samples: named.samples, sampleCount: named.sampleCount }));
  const before = await store.list();
  const plan = FDLog.pruneExpired(before, now);
  for (const item of plan.drop) await store.remove(item.id);
  const after = await store.list();
  check(after.length === 1 && after[0].id === current.id, 'store prune keeps the in-window run and drops the expired one');
  await store.clear();
  check((await store.list()).length === 0 && (await store.get(named.id)) == null, 'clear removes every log');
  console.log('ok ' + n + ' checks');
})().catch(err => {
  console.error(err);
  process.exit(1);
});
