// What the page says when nothing is flagged. A browser check with no validation
// behind it may say what somebody read or saw. It may not tell a stranger that
// their eyesight is typical, normal or healthy.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  acuityScore, astigmatismResult, contrastThreshold, nearAcuityScore, summarize, tallyColorTest,
} from '../scoring.mjs';
import { buildConfusionPlateSet } from '../plates.mjs';

const plates = buildConfusionPlateSet();
const answers = plates.map((p) => p.answer);
const best = {
  acuity: acuityScore({ lineIndex: 7, actualDistanceM: 3 }),
  nearAcuity: nearAcuityScore({ lineIndex: 7, actualDistanceM: 0.4 }),
  color: tallyColorTest(plates, answers),
  colorOneMiss: tallyColorTest(plates, answers.map((a) => (a === '74' ? '71' : a))),
  astigmatism: astigmatismResult([]),
  contrast: contrastThreshold([{ contrast: 0.2, correct: true }, { contrast: 0.01, correct: true }]),
};

test('the best result of every module is worded as what was read or seen', () => {
  for (const [name, result] of Object.entries(best)) {
    assert.equal(result.band, 'typical', `${name}: this test is about the unflagged band`);
    assert.doesNotMatch(result.note, /typical|normal|fine|good|no concern|no colour-vision concern/i, name);
    if (/healthy/i.test(result.note)) assert.match(result.note, /not show that your eyes are healthy/, name);
  }
});

test('distance acuity, the result most like reassurance, says what it does not show', () => {
  assert.match(best.acuity.note, /does not show that your eyes are healthy/);
});

test('a summary with nothing flagged still recommends an eye test and calls nothing typical', () => {
  const { lines, recommendation } = summarize(best);
  const text = [...lines.map((l) => l.text), recommendation].join(' ');
  assert.doesNotMatch(text, /typical|normal/i);
  assert.match(text, /eye (test|exam)/i);
});
