// nearAcuity.test.mjs
// Step 3: near (reading) acuity at ~40 cm. Screening only, not a glasses
// prescription. Reuses the distance-acuity MAR math at a near design distance.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  DISCLAIMER,
  NEAR_DEFAULT_DESIGN_DISTANCE_M,
  acuityScore,
  nearAcuityScore,
  summarize,
} from '../scoring.mjs';

test('nearAcuityScore: reading the 20/20-equivalent line at 40cm is typical', () => {
  const r = nearAcuityScore({ lineIndex: 7, actualDistanceM: NEAR_DEFAULT_DESIGN_DISTANCE_M });
  assert.equal(r.readable, true);
  assert.equal(r.band, 'typical');
  assert.equal(r.logMAR, 0);
  assert.match(r.nApprox, /^N\d+$/);
  assert.ok(r.note.toLowerCase().includes('prescription'), 'note frames it as not a prescription');
});

test('nearAcuityScore: only the largest line is notably reduced', () => {
  assert.equal(nearAcuityScore({ lineIndex: 0, actualDistanceM: 0.4 }).band, 'notably-reduced');
});

test('nearAcuityScore: the middle band is reachable on this side too', () => {
  // Near vision shares acuityBand with distance vision, so the moderately-reduced
  // cut needs an assertion here as well or a widened cut still passes.
  const r = nearAcuityScore({ lineIndex: 3, actualDistanceM: NEAR_DEFAULT_DESIGN_DISTANCE_M });
  assert.equal(r.band, 'moderately-reduced'); // MAR 2.5 at design distance -> logMAR .398
});

test('nearAcuityScore: the N number is the print size that line really is at 40 cm', () => {
  // Regression. N8 print is 1.0M: it subtends 5 arcmin at 1 m, which makes it
  // the 20/50 line at 40 cm. The label used 5 x MAR, so that line was called N13.
  const label = (lineIndex) => nearAcuityScore({ lineIndex, actualDistanceM: 0.4 }).nApprox;
  assert.equal(label(3), 'N8'); // 20/50
  assert.equal(label(4), 'N6'); // 20/40
  assert.equal(label(5), 'N5'); // 20/30
});

test('nearAcuityScore: no line read is inconclusive, not an error', () => {
  const r = nearAcuityScore({ lineIndex: -1, actualDistanceM: 0.4 });
  assert.equal(r.readable, false);
  assert.equal(r.band, 'inconclusive');
});

test('nearAcuityScore: viewing distance rescales the effective MAR', () => {
  assert.equal(nearAcuityScore({ lineIndex: 7, actualDistanceM: 0.4 }).effectiveMAR, 1);
  assert.equal(nearAcuityScore({ lineIndex: 7, actualDistanceM: 0.8 }).effectiveMAR, 0.5);
});

test('nearAcuityScore: fails loud on malformed input', () => {
  assert.throws(() => nearAcuityScore({ lineIndex: 1.5, actualDistanceM: 0.4 }), RangeError);
  assert.throws(() => nearAcuityScore({ lineIndex: 3, actualDistanceM: -1 }), RangeError);
  assert.throws(() => nearAcuityScore({ lineIndex: 'x', actualDistanceM: 0.4 }), TypeError);
});

test('refactor guard: distance acuityScore output is unchanged', () => {
  const a = acuityScore({ lineIndex: 7, actualDistanceM: 3 });
  assert.equal(a.snellen, '20/20');
  assert.equal(a.logMAR, 0);
  assert.equal(a.band, 'typical');
});

test('summarize: near vision folds in as a module and flags when reduced', () => {
  const s = summarize({ nearAcuity: nearAcuityScore({ lineIndex: 0, actualDistanceM: 0.4 }) });
  assert.equal(s.disclaimer, DISCLAIMER);
  assert.ok(s.flags.includes('nearAcuity'));
  assert.ok(s.lines.some((l) => /near vision/i.test(l.module)));
});
