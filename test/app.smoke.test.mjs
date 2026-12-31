// test/app.smoke.test.mjs
// Headless smoke test: drives the real app.js UI controller through every step
// using a tiny hand-rolled DOM/canvas stub (zero dependencies — no jsdom).
// This proves the router, canvas draw calls and module wiring actually run and
// that each module populates a result, not just that the file parses.

import { test } from 'node:test';
import assert from 'node:assert/strict';

// Pure modules (no DOM): safe to import before the stub below is installed.
import { buildConfusionPlateSet } from '../plates.mjs';
import { SNELLEN_LINES, pixelsPerMm, snellenLetterHeightPx } from '../scoring.mjs';

// --- minimal fake DOM ------------------------------------------------------

function makeText(value) {
  return { nodeType: 3, textContent: String(value) };
}

// Cap height of the stub's optotype face per pixel of font-size, as
// measureText reports it. 0.571 is Courier New's (1170 / 2048 units per em).
// null models a browser without canvas text metrics.
const COURIER_NEW_CAP_HEIGHT = 1170 / 2048;
let stubCapHeightPerPx = COURIER_NEW_CAP_HEIGHT;

function fakeCtx() {
  const props = {};
  return new Proxy(
    {},
    {
      get(_t, p) {
        if (p === 'getImageData') {
          return (x, y, w, h) => ({
            data: new Uint8ClampedArray(Math.max(0, (w | 0) * (h | 0) * 4)),
          });
        }
        if (p === 'measureText') {
          return () => {
            if (stubCapHeightPerPx === null) return {};
            const fontPx = parseFloat(/([\d.]+)px/.exec(String(props.font))?.[1]);
            return { actualBoundingBoxAscent: stubCapHeightPerPx * fontPx };
          };
        }
        return () => {}; // every other method is a no-op
      },
      set(_t, p, v) {
        props[p] = v; // fillStyle, font, lineWidth, ... assignments accepted
        return true;
      },
    }
  );
}

function makeNode(tag) {
  const node = {
    tagName: String(tag).toUpperCase(),
    nodeType: 1,
    children: [],
    attributes: {},
    dataset: {},
    style: {},
    _listeners: {},
    className: '',
    value: '',
    _ownText: '',
  };
  node.classList = {
    add: (...c) => {
      const s = new Set(node.className.split(/\s+/).filter(Boolean));
      c.forEach((x) => s.add(x));
      node.className = [...s].join(' ');
    },
    remove: (...c) => {
      const s = new Set(node.className.split(/\s+/).filter(Boolean));
      c.forEach((x) => s.delete(x));
      node.className = [...s].join(' ');
    },
    contains: (c) => node.className.split(/\s+/).includes(c),
  };
  node.setAttribute = (k, v) => {
    node.attributes[k] = String(v);
    if (k === 'width' || k === 'height') node[k] = Number(v);
    if (k === 'value') node.value = String(v);
  };
  node.getAttribute = (k) => (k in node.attributes ? node.attributes[k] : null);
  node.removeAttribute = (k) => {
    delete node.attributes[k];
  };
  node.addEventListener = (t, fn) => {
    (node._listeners[t] = node._listeners[t] || []).push(fn);
  };
  node.append = (...kids) => {
    for (const k of kids) {
      const kn = k && k.nodeType ? k : makeText(k);
      node.children.push(kn);
      kn.parentNode = node;
    }
  };
  node.replaceChildren = (...kids) => {
    for (const c of node.children) c.parentNode = null; // detached, as in a DOM
    node.children = [];
    node.append(...kids);
  };
  node.contains = (other) => {
    for (let n = other; n; n = n.parentNode) if (n === node) return true;
    return false;
  };
  // Descendants matching a selector list of tag names and [attr="value"].
  node.querySelectorAll = (selector) => {
    const tests = selector.split(',').map((part) => {
      const s = part.trim();
      const attr = /^\[([\w-]+)="([^"]*)"\]$/.exec(s);
      if (attr) return (n) => n.attributes[attr[1]] === attr[2];
      return (n) => n.tagName === s.toUpperCase();
    });
    const found = [];
    const visit = (n) => {
      for (const c of n.children || []) {
        if (c.nodeType !== 1) continue;
        if (tests.some((t) => t(c))) found.push(c);
        visit(c);
      }
    };
    visit(node);
    return found;
  };
  node.querySelector = (selector) => node.querySelectorAll(selector)[0] ?? null;
  node.focus = () => { focusedNode = node; };
  node.remove = () => {
    if (node.parentNode) {
      node.parentNode.children = node.parentNode.children.filter((c) => c !== node);
      node.parentNode = null;
    }
  };
  node.getContext = () => fakeCtx();
  node.dispatch = (type, ev) =>
    (node._listeners[type] || [])
      .slice()
      .forEach((fn) => fn(ev || { target: node, currentTarget: node, preventDefault() {} }));
  node.click = () => node.dispatch('click');
  Object.defineProperty(node, 'textContent', {
    get() {
      let t = node._ownText || '';
      for (const c of node.children) t += c.textContent || '';
      return t;
    },
    set(v) {
      node._ownText = String(v);
      node.children = [];
    },
  });
  return node;
}

// Build the document skeleton index.html provides.
const registry = {};
const appRoot = makeNode('main');
registry.app = appRoot;
const stepper = makeNode('ol');
for (const step of ['intro', 'calibrate', 'color', 'acuity', 'astigmatism', 'contrast', 'summary']) {
  const li = makeNode('li');
  li.dataset.step = step;
  stepper.children.push(li);
}
registry.stepper = stepper;

// Keyboard focus: focus() records the node, and as in a browser a focused node
// that is no longer in the document leaves focus on <body>.
let focusedNode = null;
const body = makeNode('body');
body.append(stepper, appRoot);

globalThis.document = {
  createElement: (t) => makeNode(t),
  createTextNode: (v) => makeText(v),
  getElementById: (id) => registry[id],
  body,
  get activeElement() {
    return focusedNode && body.contains(focusedNode) ? focusedNode : body;
  },
};
// localStorage: a Map-backed stub so the save/compare flow can persist across
// simulated restarts within the test process.
const localStore = new Map();
const windowListeners = {};
const viewportListeners = {};
let everyHalfSecond = () => {};
globalThis.window = {
  scrollTo() {},
  devicePixelRatio: 1,
  addEventListener: (type, fn) => { windowListeners[type] = fn; },
  visualViewport: { scale: 1, addEventListener: (type, fn) => { viewportListeners[type] = fn; } },
  setInterval: (fn, ms) => { assert.equal(ms, 500); everyHalfSecond = fn; },
  navigator: { vendor: 'Google Inc.' },
  screen: { width: 1920, height: 1080, availLeft: 0, availTop: 0 },
  innerWidth: 1280,
  outerWidth: 1280,
  print() {},
  localStorage: {
    getItem: (k) => (localStore.has(k) ? localStore.get(k) : null),
    setItem: (k, v) => { localStore.set(k, String(v)); },
    removeItem: (k) => { localStore.delete(k); },
    clear: () => { localStore.clear(); },
  },
};

// Downloads: capture every Blob handed to createObjectURL (Node has a real
// Blob, so the test can read the exact bytes the browser would save).
const capturedDownloads = [];
let revokedUrls = 0;
globalThis.URL.createObjectURL = (blob) => {
  capturedDownloads.push(blob);
  return `blob:visioncheckr-test-${capturedDownloads.length}`;
};
globalThis.URL.revokeObjectURL = () => { revokedUrls++; };

// --- traversal helpers -----------------------------------------------------

function walk(node, fn) {
  if (!node) return;
  fn(node);
  for (const c of node.children || []) if (c.nodeType === 1) walk(c, fn);
}
function findByClass(cls) {
  let found = null;
  walk(appRoot, (n) => {
    if (!found && String(n.className).split(/\s+/).includes(cls)) found = n;
  });
  return found;
}
function findAllByClass(cls) {
  const found = [];
  walk(appRoot, (n) => {
    if (String(n.className).split(/\s+/).includes(cls)) found.push(n);
  });
  return found;
}
function findByAriaLabel(label) {
  let found = null;
  walk(appRoot, (n) => {
    if (!found && n.attributes && n.attributes['aria-label'] === label) found = n;
  });
  return found;
}
function clickClass(cls) {
  const n = findByClass(cls);
  if (!n) throw new Error(`no element with class "${cls}" in current screen`);
  n.dispatch('click');
}
// Say on the calibration screen that the box is as wide as the card.
function tickCard(checked = true) {
  const box = findByClass('card-fits');
  box.checked = checked;
  box.dispatch('change');
}
// The span holding an acuity row's letters.
function lettersIn(row) {
  let found = null;
  const visit = (n) => {
    if (found || !n || n.nodeType !== 1) return;
    if (String(n.className).split(/\s+/).includes('letters')) { found = n; return; }
    for (const c of n.children || []) visit(c);
  };
  visit(row);
  return found;
}

// Drive one whole run from the intro screen to the summary. Options control the
// answers so tests can steer the verdicts the summary should render. The colour
// plates and their answers come from the same deterministic confusion-line set
// the app renders (plates.mjs), so this cannot drift from the UI.
const PLATES = buildConfusionPlateSet();
const PLATE_ANSWERS = PLATES.map((p) => p.answer);

function completeRun({
  correctColor = false,
  distanceValue = 3,
  smallestLine = false,
  colorAnswerFor = null, // (plate, i) => response string; overrides correctColor
} = {}) {
  const state = globalThis.window.VisionCheckR.state;
  assert.equal(state.step, 'intro');
  clickClass('primary'); // intro -> calibrate
  // Calibration persists across Start over, so set the distance every run.
  const dist = findByAriaLabel('Viewing distance in metres');
  dist.dispatch('input', { target: { value: String(distanceValue) } });
  tickCard();
  clickClass('primary'); // calibrate -> colour
  for (let i = 0; i < PLATES.length; i++) {
    const answer = colorAnswerFor
      ? colorAnswerFor(PLATES[i], i)
      : (correctColor ? PLATE_ANSWERS[i] : '');
    if (answer !== '') findByAriaLabel('What number do you see').value = answer;
    clickClass('primary');
  }
  const lines = findAllByClass('snellen-line');
  (smallestLine ? lines[lines.length - 1] : lines[0]).dispatch('click');
  clickClass('primary'); // finish acuity -> astigmatism
  clickClass('primary'); // astigmatism (nothing selected) -> contrast
  const nTrials = state.contrastTrials.length;
  for (let i = 0; i < nTrials; i++) clickClass(state.contrastTrials[state.contrastIdx].gap);
  assert.equal(state.step, 'summary');
}

// --- the smoke flow --------------------------------------------------------

test('app.js drives the whole flow and every module records a result', async () => {
  await import('../app.js'); // render() runs on import -> intro screen

  const state = globalThis.window.VisionCheckR.state;
  assert.equal(state.step, 'intro');

  clickClass('primary'); // intro -> calibrate
  assert.equal(state.step, 'calibrate');

  tickCard();
  clickClass('primary'); // calibrate -> colour
  assert.equal(state.step, 'color');

  for (let i = 0; i < PLATES.length; i++) clickClass('primary'); // all plates -> acuity
  assert.equal(state.step, 'acuity');
  assert.ok(state.results.color, 'colour result recorded');
  assert.ok(state.results.colorTendency, 'colour tendency recorded from the tagged plates');

  clickClass('snellen-line'); // pick smallest readable line (index 0)
  clickClass('primary'); // finish acuity -> astigmatism
  assert.equal(state.step, 'astigmatism');
  assert.ok(state.results.acuity && state.results.acuity.readable, 'acuity readable');

  clickClass('primary'); // finish astigmatism (nothing selected) -> contrast
  assert.equal(state.step, 'contrast');
  assert.ok(state.results.astigmatism, 'astigmatism result recorded');
  assert.equal(state.results.astigmatism.indicatesAstigmatism, false);

  // Answer every contrast trial (count is derived so this stays correct if the
  // staircase length changes).
  const nContrastTrials = state.contrastTrials.length;
  for (let i = 0; i < nContrastTrials; i++) clickClass('up');
  assert.equal(state.step, 'summary');
  assert.ok(state.results.contrast, 'contrast result recorded');

  // Summary screen actually rendered with the disclaimer text.
  assert.match(appRoot.textContent, /not a diagnosis/i);
  assert.match(appRoot.textContent, /optometrist or ophthalmologist/i);

  // Flush any queued canvas-draw microtasks so a stub error would surface.
  await new Promise((r) => setImmediate(r));
});

test('contrast: a fully-correct run is achievable and scores in the typical band', () => {
  // Regression: with the old staircase the faintest target topped out at
  // logCS 1.799, so even a perfect run was scored "borderline" and always
  // flagged. A perfect run must be able to reach "typical".
  const state = globalThis.window.VisionCheckR.state;

  // The previous test left us on the summary; its "Start over" (ghost) button
  // resets the app back to the intro screen.
  if (state.step !== 'intro') clickClass('ghost');
  assert.equal(state.step, 'intro');

  clickClass('primary'); // intro -> calibrate
  clickClass('primary'); // calibrate -> colour
  for (let i = 0; i < PLATES.length; i++) clickClass('primary'); // colour plates -> acuity
  clickClass('snellen-line'); // pick a readable line
  clickClass('primary'); // acuity -> astigmatism
  clickClass('primary'); // astigmatism (nothing selected) -> contrast
  assert.equal(state.step, 'contrast');

  // Answer each trial with its actual gap direction (a perfect run).
  const nTrials = state.contrastTrials.length;
  for (let i = 0; i < nTrials; i++) {
    const gap = state.contrastTrials[state.contrastIdx].gap; // 'up'|'down'|'left'|'right'
    clickClass(gap); // dpad button classes match the direction names
  }

  assert.equal(state.step, 'summary');
  assert.equal(
    state.results.contrast.band,
    'typical',
    'a fully-correct contrast run must be achievable and score typical'
  );
});

// --- reliability panel (v2 core assessReliability wired into the summary) ---

test('reliability panel: a control-failed run renders the partial verdict with its reason', () => {
  const state = globalThis.window.VisionCheckR.state;
  // The previous test left a completed run on the summary whose colour plates
  // were all left blank, so the control plate was missed.
  assert.equal(state.step, 'summary');
  const panel = findByClass('reliability');
  assert.ok(panel, 'reliability panel rendered on the summary');
  assert.ok(panel.className.split(/\s+/).includes('partial'), 'control failure -> partial verdict');
  assert.match(panel.textContent, /control plate/i, 'the reason is shown');
  assert.match(panel.textContent, /inconclusive/i, 'honestly marked inconclusive');
});

test('reliability panel: a clean fully-correct run renders the reliable verdict', () => {
  clickClass('restart');
  completeRun({ correctColor: true, smallestLine: true });
  const panel = findByClass('reliability');
  assert.ok(panel, 'reliability panel rendered on the summary');
  assert.ok(panel.className.split(/\s+/).includes('reliable'), 'clean run -> reliable verdict');
  assert.match(panel.textContent, /internally consistent/i);
});

test('reliability panel: an implausible viewing distance renders the unreliable verdict with the reason', () => {
  clickClass('restart');
  completeRun({ correctColor: true, smallestLine: true, distanceValue: 0.05 });
  const panel = findByClass('reliability');
  assert.ok(panel, 'reliability panel rendered on the summary');
  assert.ok(panel.className.split(/\s+/).includes('unreliable'), 'bad calibration -> unreliable verdict');
  assert.match(panel.textContent, /viewing distance looks implausible/i, 'the reason is shown');
  assert.match(panel.textContent, /inconclusive/i, 'honestly marked inconclusive');
});

// --- report download (buildReport + reportToText/Json via a Blob) -----------

test('download my report as text: the deterministic core report with an injected timestamp', async () => {
  const state = globalThis.window.VisionCheckR.state;
  assert.equal(state.step, 'summary'); // left there by the reliability tests
  capturedDownloads.length = 0;
  revokedUrls = 0;
  clickClass('download-text');
  assert.equal(capturedDownloads.length, 1, 'one blob handed to createObjectURL');
  const blob = capturedDownloads[0];
  assert.equal(blob.type, 'text/plain');
  const text = await blob.text();
  assert.match(text, /VisionCheckR vision self-check report/);
  assert.match(text, /not a medical device/i, 'disclaimer embedded');
  assert.match(text, /Generated at: \d{4}-\d{2}-\d{2}T/, 'the UI injected a real timestamp');
  assert.equal(revokedUrls, 1, 'the object URL is revoked after the click');
});

test('download my report as JSON: parseable, schema-tagged, disclaimer embedded', async () => {
  capturedDownloads.length = 0;
  clickClass('download-json');
  assert.equal(capturedDownloads.length, 1, 'one blob handed to createObjectURL');
  const blob = capturedDownloads[0];
  assert.equal(blob.type, 'application/json');
  const report = JSON.parse(await blob.text());
  assert.equal(report.schemaVersion, '1.0');
  assert.match(report.generatedAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.match(report.disclaimer, /not a medical device/i);
  assert.ok(Array.isArray(report.lines) && report.lines.length > 0, 'module lines present');
});

// --- PII-free save / compare (serializeSession + compareSessions) -----------

const STORAGE_KEY = 'visioncheckr.savedSessions.v1';

test('save this result: a PII-free whitelisted payload lands in localStorage with a visible no-identity note', () => {
  clickClass('restart');
  completeRun({ correctColor: true, smallestLine: true }); // everything typical
  assert.match(appRoot.textContent, /No identity data is stored/);
  clickClass('save-session');
  assert.ok(findByClass('save-confirm'), 'a visible saved confirmation appears');
  const raw = globalThis.window.localStorage.getItem(STORAGE_KEY);
  assert.ok(raw, 'payload persisted');
  const saved = JSON.parse(raw);
  assert.equal(saved.length, 1);
  const entry = saved[0];
  assert.deepEqual(Object.keys(entry).sort(),
    ['calibration', 'label', 'modules', 'savedAt', 'schemaVersion']);
  assert.equal(entry.label, 'Run 1'); // generated label, never free-text input
  assert.equal(entry.modules.acuity.band, 'typical');
  // PII-free by construction: no per-plate answers, notes or free text survive
  // the whitelist serialization.
  for (const leak of ['perPlate', 'given', 'expected', 'note', 'responses']) {
    assert.equal(raw.includes(leak), false, `serialized payload must not contain ${leak}`);
  }
});

test('reload -> saved view -> compare -> delete: the local flow works from storage alone', () => {
  const state = globalThis.window.VisionCheckR.state;
  clickClass('restart'); // fresh start: in-memory results wiped, storage remains
  assert.equal(state.step, 'intro');
  assert.ok(findByClass('view-saved'), 'saved results reachable from the intro after a restart');
  clickClass('view-saved');
  assert.equal(state.step, 'saved');
  assert.match(appRoot.textContent, /Run 1/);
  assert.match(appRoot.textContent, /No identity data is stored/);
  clickClass('saved-back');
  assert.equal(state.step, 'intro');

  completeRun({ correctColor: true, smallestLine: false }); // worse acuity this time
  clickClass('save-session');
  clickClass('view-saved');
  assert.equal(state.step, 'saved');
  clickClass('compare-session'); // Run 1 vs the most recent (Run 2)
  const comparison = findByClass('comparison');
  assert.ok(comparison, 'comparison view rendered');
  assert.match(comparison.textContent, /acuity: typical -> notably-reduced \(worse\)/);
  assert.match(comparison.textContent, /not a diagnosis/i);

  clickClass('delete-session'); // delete Run 1
  assert.equal(JSON.parse(globalThis.window.localStorage.getItem(STORAGE_KEY)).length, 1);
  clickClass('delete-all');
  assert.equal(JSON.parse(globalThis.window.localStorage.getItem(STORAGE_KEY)).length, 0);
  assert.ok(findByClass('saved-empty'), 'empty state shown after deleting everything');
});

// --- colour-vision tendency (confusion-line plates -> classifyColorTendency) --

// The previous tests can leave the app on the saved screen (whose Back returns
// to wherever it was opened from), so walk defensively back to the intro.
function backToIntro() {
  const state = globalThis.window.VisionCheckR.state;
  if (state.step === 'saved') clickClass('saved-back');
  if (state.step !== 'intro') clickClass('restart');
  assert.equal(state.step, 'intro');
}

test('colour tendency: an all-correct run shows none and adds no flag', () => {
  backToIntro();
  completeRun({ correctColor: true, smallestLine: true });
  const state = globalThis.window.VisionCheckR.state;
  assert.equal(state.results.colorTendency.tendency, 'none');
  const line = findByClass('tendency-line');
  assert.ok(line, 'the tendency read-out renders on the summary');
  assert.equal(line.className.split(/\s+/).includes('flag'), false, 'no tendency -> not flagged');
  const badge = findByClass('tendency-badge');
  assert.equal(badge.textContent, 'none');
  assert.ok(badge.className.split(/\s+/).includes('good'));
  assert.match(line.textContent, /protan 0\/2, deutan 0\/3, tritan 0\/2/,
    'the per-type breakdown reflects the full tagged set');
});

test('colour tendency: missing every deutan plate surfaces deutan-leaning honestly', () => {
  backToIntro();
  completeRun({ smallestLine: true, colorAnswerFor: (p) => (p.probes === 'deutan' ? '' : p.answer) });
  const state = globalThis.window.VisionCheckR.state;
  assert.equal(state.results.colorTendency.tendency, 'deutan-leaning');
  assert.equal(state.results.colorTendency.confidence, 'moderate');
  const line = findByClass('tendency-line');
  assert.ok(line, 'the tendency read-out renders on the summary');
  assert.ok(line.className.split(/\s+/).includes('flag'), 'a leaning is flagged for follow-up');
  assert.equal(findByClass('tendency-badge').textContent, 'deutan-leaning');
  assert.match(line.textContent, /deutan 3\/3/, 'the per-type miss tally is shown');
  assert.match(line.textContent, /confidence: moderate/i);
  assert.match(line.textContent, /not a diagnosis/i, 'honest non-diagnostic wording');
  // The colour control passed, so the run itself still counts as reliable.
  const rel = findByClass('reliability');
  assert.ok(rel.className.split(/\s+/).includes('reliable'));
});

test('colour tendency: a missed control stays inconclusive and degrades reliability', () => {
  backToIntro();
  completeRun({ smallestLine: true, colorAnswerFor: (p) => (p.control ? '' : p.answer) });
  const state = globalThis.window.VisionCheckR.state;
  assert.equal(state.results.colorTendency.tendency, 'inconclusive');
  const badge = findByClass('tendency-badge');
  assert.equal(badge.textContent, 'inconclusive');
  assert.equal(badge.className.split(/\s+/).includes('good'), false);
  const rel = findByClass('reliability');
  assert.ok(rel.className.split(/\s+/).includes('partial'), 'control failure degrades the run verdict');
  assert.match(rel.textContent, /control plate/i);
});

test('colour tendency: saving keeps only the whitelisted tendency fields', () => {
  const state = globalThis.window.VisionCheckR.state;
  assert.equal(state.step, 'summary'); // left there by the previous test
  backToIntro();
  completeRun({ smallestLine: true, colorAnswerFor: (p) => (p.probes === 'deutan' ? '' : p.answer) });
  clickClass('save-session');
  const raw = globalThis.window.localStorage.getItem(STORAGE_KEY);
  const saved = JSON.parse(raw);
  const entry = saved[saved.length - 1];
  assert.deepEqual(entry.modules.colorTendency, { tendency: 'deutan-leaning', confidence: 'moderate' });
  for (const leak of ['perType', 'missed', 'note', 'probes']) {
    assert.equal(raw.includes(leak), false, `serialized payload must not contain ${leak}`);
  }
  clickClass('view-saved');
  assert.match(appRoot.textContent, /colorTendency: deutan-leaning/, 'saved view surfaces the tendency');
  clickClass('delete-all');
});

// --- acuity must not depend on where the user stands ------------------------

test('acuity: the same line gives the same verdict at 1 m and at 6 m', () => {
  // Regression. The chart is drawn FOR THE MEASURED DISTANCE, then the scorer
  // was told it had been drawn for 3 m, so the distance correction was applied
  // twice and the result was right only at exactly 3.0 m — while the input
  // invites 0.5 m to 6 m. Measured before the fix, picking the 20/20 line:
  // 1 m reported 20/60 "an eye test is advised", 6 m reported 20/10, and a user
  // with genuine 20/40 vision standing at 6 m was told 20/20 "typical".
  const state = globalThis.window.VisionCheckR.state;
  const at = (distanceValue) => {
    backToIntro();
    completeRun({ distanceValue });
    return { ...state.results.acuity };
  };

  const near = at(1);
  const mid = at(3);
  const far = at(6);

  assert.equal(near.band, far.band,
    `band must not depend on distance: 1 m gave ${near.band}, 6 m gave ${far.band}`);
  assert.equal(near.snellen, far.snellen,
    `snellen must not depend on distance: 1 m gave ${near.snellen}, 6 m gave ${far.snellen}`);
  assert.equal(mid.snellen, far.snellen, '3 m must agree with the others');
  // and the reported value is the line that was actually selected
  assert.equal(near.snellen, near.designSnellen);
});

test('acuity: a line the screen cannot draw at its true size is not offered as a result', () => {
  // The chart clamps every optotype into a drawable range. Clamping DOWN is
  // safe (the letter subtends less than its label claims, so reading it only
  // understates acuity) and the row carries a "stand closer" tooltip.
  // Clamping UP is the false-reassurance direction: the row is drawn BIGGER
  // than the acuity printed on its badge, and picking it is reported as that
  // acuity. At 1 m with the default card calibration the bottom three rows all
  // fall under the floor and are painted at the same size, so a user reads
  // 20/25-sized letters and is told 20/10, "typical". A line the screen cannot
  // present honestly must not be selectable.
  backToIntro();
  clickClass('primary'); // intro -> calibrate
  findByAriaLabel('Viewing distance in metres')
    .dispatch('input', { target: { value: '1' } });
  clickClass('primary'); // calibrate -> colour
  for (let i = 0; i < PLATES.length; i++) clickClass('primary'); // -> acuity

  const state = globalThis.window.VisionCheckR.state;
  assert.equal(state.step, 'acuity');
  const ppm = pixelsPerMm(state.calibration.cardWidthPx);
  const rows = findAllByClass('snellen-line');
  assert.equal(rows.length, SNELLEN_LINES.length);

  const selectable = [];
  for (let i = 0; i < rows.length; i++) {
    if (rows[i].getAttribute('aria-disabled') === 'true') continue;
    selectable.push(i);
    const drawnPx = parseFloat(lettersIn(rows[i]).style.fontSize) * stubCapHeightPerPx;
    const truePx = snellenLetterHeightPx({
      marArcmin: SNELLEN_LINES[i].marArcmin,
      distanceM: state.calibration.distanceM,
      pixelsPerMm: ppm,
    });
    assert.ok(
      drawnPx <= truePx + 0.01,
      `line ${SNELLEN_LINES[i].snellen} is drawn ${drawnPx}px but subtends only ` +
        `${truePx.toFixed(2)}px at ${state.calibration.distanceM} m: a selectable ` +
        'line must never be enlarged past the acuity its badge claims',
    );
  }
  assert.ok(selectable.length > 0, 'some line must still be selectable');
  assert.ok(selectable.length < rows.length, '1 m must exercise the unpresentable case');
  assert.ok(findByClass('acuity-unavailable'), 'the user is told which lines are missing and why');

  // And the consequence end to end: the bottom row used to be pickable and was
  // scored "20/10, typical" off 6 px letters. It can no longer be chosen, and
  // the finest line the screen really draws scores as itself.
  rows[rows.length - 1].dispatch('click');
  assert.equal(state.acuityLineIndex, undefined, 'an unpresentable line cannot be picked');
  const finest = selectable[selectable.length - 1];
  rows[finest].dispatch('click');
  clickClass('primary'); // finish acuity
  assert.equal(state.results.acuity.snellen, SNELLEN_LINES[finest].snellen);
});

// --- the letter, not the em box, must be the height the line claims ---------

// Finish whatever run an earlier test left mid-way, then start over.
function resetToIntro() {
  const state = globalThis.window.VisionCheckR.state;
  if (state.step === 'calibrate') clickClass('ghost'); // its Back returns to the intro
  while (['color', 'acuity', 'astigmatism'].includes(state.step)) {
    clickClass(findByClass('leave-out') ? 'leave-out' : 'primary'); // no chart: the way past it
  }
  while (state.step === 'contrast') clickClass(state.contrastTrials[state.contrastIdx].gap);
  backToIntro();
}

// Walk a fresh run to the acuity screen at the given viewing distance and
// return its rows with each row's true letter height at that distance.
function openAcuityAt(distanceValue) {
  const state = globalThis.window.VisionCheckR.state;
  resetToIntro();
  clickClass('primary'); // intro -> calibrate
  findByAriaLabel('Viewing distance in metres')
    .dispatch('input', { target: { value: String(distanceValue) } });
  tickCard();
  clickClass('primary'); // calibrate -> colour
  for (let i = 0; i < PLATES.length; i++) clickClass('primary'); // -> acuity
  assert.equal(state.step, 'acuity');
  const ppm = pixelsPerMm(state.calibration.cardWidthPx);
  return findAllByClass('snellen-line').map((row, i) => ({
    row,
    snellen: SNELLEN_LINES[i].snellen,
    selectable: row.getAttribute('aria-disabled') !== 'true',
    fontPx: parseFloat(lettersIn(row).style.fontSize),
    truePx: snellenLetterHeightPx({
      marArcmin: SNELLEN_LINES[i].marArcmin,
      distanceM: state.calibration.distanceM,
      pixelsPerMm: ppm,
    }),
  }));
}

test('acuity: each line is drawn so its LETTER, not its em box, is the height the line claims', () => {
  // Regression. The rows set font-size to the target letter height, but a
  // font-size is the em box and a capital fills only part of it: 0.57 in
  // Courier New, 0.67 in Liberation Mono (measured in headless Chromium, ink
  // 108 px on a row claiming 163 px). Every letter was drawn at about 57-67%
  // of its line's height, so the "20/20" row was really 20/11-20/13 letters,
  // and someone with exactly 20/20 vision could first read the row labelled
  // 20/30 or 20/40: "mildly reduced, consider an eye test" for typical eyes.
  const rows = openAcuityAt(3);
  let exact = 0;
  for (const { row, snellen, selectable, fontPx, truePx } of rows) {
    if (!selectable) continue;
    const letterPx = fontPx * stubCapHeightPerPx;
    if (Math.abs(letterPx - truePx) < 0.01) {
      exact++;
      continue;
    }
    // The one allowed deviation: a row too wide for the screen, capped and
    // labelled, drawn smaller (never larger) than its line claims.
    assert.ok(
      letterPx < truePx && lettersIn(row).title,
      `line ${snellen}: letters are ${letterPx.toFixed(2)}px tall but the line claims ${truePx.toFixed(2)}px`,
    );
  }
  assert.ok(exact >= 8, `expected most rows at true size at 3 m, got ${exact}`);
  // The face is set inline from the same constants the measurement used, so
  // a stylesheet edit cannot draw the rows in a face that was not measured.
  assert.match(lettersIn(rows[0].row).style.fontFamily, /Courier New/);
});

test('acuity: without usable text metrics, no letter is drawn larger than its line claims', () => {
  // null: no actualBoundingBoxAscent at all. 0.2: an implausibly small cap
  // height that would inflate every font-size fivefold if trusted. 1.4: a cap
  // taller than the em box. Each must fall back to font-size = letter height,
  // which in every real face draws the letter smaller than claimed: acuity can
  // then only be understated, never flattered.
  for (const metric of [null, 0.2, 1.4]) {
    stubCapHeightPerPx = metric;
    try {
      const rows = openAcuityAt(3);
      for (const { row, snellen, selectable, fontPx, truePx } of rows) {
        if (!selectable) continue;
        assert.ok(
          fontPx <= truePx + 0.01,
          `metric ${metric}: ${snellen} font-size ${fontPx}px exceeds its ${truePx.toFixed(2)}px letter`,
        );
        // Not smaller either, unless capped: trusting the 1.4 reading would
        // draw every letter at 71% of its claim, the error this chart just fixed.
        if (!lettersIn(row).title) {
          assert.ok(
            Math.abs(fontPx - truePx) < 0.01,
            `metric ${metric}: ${snellen} font-size ${fontPx}px should fall back to ${truePx.toFixed(2)}px`,
          );
        }
      }
    } finally {
      stubCapHeightPerPx = COURIER_NEW_CAP_HEIGHT;
    }
  }
});

test('acuity: a line too big for the screen says to stand closer, one too small to stand back', () => {
  // Regression. A line whose true size does not fit on the screen is drawn
  // smaller, with a tooltip. The tooltip said "move back or lower distance",
  // but moving back makes the true size larger still: only standing closer
  // (and entering the new distance) lets the line be drawn at its true size.
  const capped = openAcuityAt(6).filter(
    ({ selectable, fontPx, truePx }) => selectable && fontPx * stubCapHeightPerPx < truePx - 0.01,
  );
  assert.ok(capped.length > 0, 'at 6 m the top lines do not fit and are drawn smaller');
  for (const { row, snellen } of capped) {
    const advice = lettersIn(row).title;
    assert.match(advice, /closer/i, `line ${snellen}: "${advice}" must say to stand closer`);
    assert.doesNotMatch(advice, /\bback\b/i, `line ${snellen}: "${advice}" must not say to move back`);
  }
  const tooSmall = openAcuityAt(1).filter(({ selectable }) => !selectable);
  assert.ok(tooSmall.length > 0, 'at 1 m the bottom lines cannot be drawn');
  for (const { row, snellen } of tooSmall) {
    assert.match(lettersIn(row).title, /further back/i, `line ${snellen} must say to stand further back`);
  }
});

test('acuity: every line shows five different Sloan letters, and the chart uses all ten', () => {
  // Regression. The letter generator multiplied in floating point, lost the
  // low bits past 2^53 and only ever drew even indices of CDHKNORSVZ, so
  // D, K, O, S and Z never appeared and lines repeated letters: the top line
  // read HVHVH, and RRCCR, HHHCR and NVNNH were on the chart. A line that
  // repeats two letters can be guessed from its first two.
  const SLOAN = 'CDHKNORSVZ';
  const rows = openAcuityAt(3);
  const seen = new Set();
  const before = rows.map(({ row }) => lettersIn(row).textContent);
  for (const [i, text] of before.entries()) {
    assert.match(text, /^[CDHKNORSVZ]{5}$/, `line ${rows[i].snellen} must show five Sloan letters`);
    assert.equal(new Set(text).size, 5, `line ${rows[i].snellen} repeats a letter: ${text}`);
    for (const ch of text) seen.add(ch);
  }
  assert.equal([...seen].sort().join(''), SLOAN, 'every Sloan letter appears somewhere on the chart');
  // Deterministic: selecting a line re-renders the chart with the same letters.
  rows[0].row.dispatch('click');
  const after = findAllByClass('snellen-line').map((row) => lettersIn(row).textContent);
  assert.deepEqual(after, before);
});

test('calibration: the viewing-distance label is attached to its input', () => {
  // The label said for="dist" but no element had that id, so clicking the
  // label did nothing and the label was tied to no control.
  resetToIntro();
  clickClass('primary'); // intro -> calibrate
  const ids = new Set();
  const labels = [];
  walk(appRoot, (n) => {
    if (n.attributes?.id) ids.add(n.attributes.id);
    if (n.tagName === 'LABEL' && n.attributes.for) labels.push(n.attributes.for);
  });
  assert.ok(labels.length > 0, 'the calibration screen has a label with a for attribute');
  for (const target of labels) assert.ok(ids.has(target), `label for="${target}" points at no element`);
  assert.equal(findByAriaLabel('Viewing distance in metres').attributes.id, 'dist');
});

// --- astigmatism: the direction buttons ---------------------------------------

test('astigmatism: each direction button names the clock hours its angle points at', () => {
  // Regression. The angles run anticlockwise from 3 o'clock, as the 0 (3-9,
  // horizontal) and 90 (12-6, vertical) buttons say, so clock hour h lies at
  // 90 - 30h degrees: 2-8 at 30, 1-7 at 60, 11-5 at 120 and 10-4 at 150. The
  // four oblique buttons had their clock hours swapped in pairs ("30 (1-7 o
  // clock)", "60 (2-8 o clock)", "120 (10-4 o clock)", "150 (11-5 o clock)"),
  // so someone who saw the 1-7 o'clock line stand out pressed "30" and was
  // told "around 30 degrees" for a line at 60.
  const state = globalThis.window.VisionCheckR.state;
  openAcuityAt(3);
  clickClass('primary'); // acuity (nothing selected) -> astigmatism
  assert.equal(state.step, 'astigmatism');

  const angleOfHour = (h) => (((90 - 30 * h) % 180) + 180) % 180;
  const toggles = findByClass('axis-grid').children;
  assert.equal(toggles.length, 6);
  const byHours = {};
  for (const button of toggles) {
    const label = button.textContent;
    const m = /^(\d+)\b.*?(\d+)-(\d+) o clock/.exec(label);
    assert.ok(m, `unexpected direction label: ${label}`);
    const [deg, h1, h2] = m.slice(1).map(Number);
    assert.equal(Math.abs(h1 - h2), 6, `${label}: the two clock hours must be opposite`);
    assert.equal(angleOfHour(h1), deg, `${label}: ${h1} o'clock lies at ${angleOfHour(h1)} degrees`);
    byHours[`${h1}-${h2}`] = button;
  }

  // The angle recorded for a pressed button is the one its clock hours name.
  byHours['1-7'].dispatch('click', { currentTarget: byHours['1-7'] });
  clickClass('primary'); // finish astigmatism -> contrast
  assert.deepEqual(state.results.astigmatism.axes, [60]);
  assert.match(state.results.astigmatism.note, /around 60 degrees/);
});

// --- keyboard focus survives a redraw ----------------------------------------

test('keyboard: focus stays on the control in use when a screen redraws, and moves to the heading of a new screen', () => {
  // Regression. render() rebuilds the screen, which removed the focused
  // control and left focus on <body>: after every plate, acuity pick and
  // contrast answer a keyboard user had to Tab back in from the top.
  const state = globalThis.window.VisionCheckR.state;
  const key = (node, k) =>
    node.dispatch('keydown', { key: k, target: node, currentTarget: node, preventDefault() {} });
  const press = (node) => { node.focus(); node.dispatch('click'); };
  const heading = () => findAllByClass('panel')[0].querySelector('h2');
  resetToIntro();

  // A new screen: focus moves to its heading, which is focusable by script only.
  press(findByClass('primary')); // intro -> calibrate
  assert.equal(document.activeElement, heading(), 'a new screen puts focus on its heading');
  assert.equal(document.activeElement.textContent, '1. Calibrate your screen');
  assert.equal(document.activeElement.getAttribute('tabindex'), '-1');
  press(findByClass('primary')); // calibrate -> colour
  assert.equal(document.activeElement, heading(), 'the colour screen puts focus on its heading');

  // The next plate: focus is back in the (new) answer box, ready to type.
  const box = findByAriaLabel('What number do you see');
  box.value = PLATES[0].answer;
  box.focus();
  key(box, 'Enter');
  assert.equal(state.colorIdx, 1);
  const nextBox = findByAriaLabel('What number do you see');
  assert.notEqual(nextBox, box, 'a new plate was drawn');
  assert.equal(document.activeElement, nextBox, 'focus is in the next plate\'s answer box');
  for (let i = 1; i < PLATES.length; i++) clickClass('primary'); // -> acuity

  // An acuity pick by keyboard: focus stays on the row just picked.
  const rows = findAllByClass('snellen-line');
  rows[3].focus();
  key(rows[3], 'Enter');
  const picked = findAllByClass('snellen-line')[3];
  assert.equal(picked.getAttribute('aria-pressed'), 'true');
  assert.equal(document.activeElement, picked, 'focus stays on the acuity row just picked');

  clickClass('primary'); // acuity -> astigmatism
  clickClass('primary'); // astigmatism -> contrast
  // A contrast answer: focus stays on the direction just pressed.
  press(findByClass('up'));
  assert.equal(state.contrastIdx, 1);
  assert.equal(document.activeElement, findByClass('up'), 'focus stays on the direction just pressed');

  // Focus the user left outside the app is not taken by a redraw.
  const outside = makeNode('button');
  body.append(outside);
  outside.focus();
  clickClass('left');
  assert.equal(state.contrastIdx, 2);
  assert.equal(document.activeElement, outside, 'focus outside the app is left alone');
  outside.remove();
});

test('keyboard: deleting a saved run does not leave focus on "Delete all saved results"', () => {
  // Regression. A redraw put focus back on whatever control sat in the same
  // position. Deleting the most recent saved run shortens the list, and the
  // control that moved into its position was "Delete all saved results": one
  // more Enter wiped every saved run, with no confirmation.
  const state = globalThis.window.VisionCheckR.state;
  const press = (node) => { node.focus(); node.dispatch('click'); };
  const savedRuns = () => JSON.parse(globalThis.window.localStorage.getItem(STORAGE_KEY) ?? '[]').length;
  resetToIntro();
  globalThis.window.localStorage.removeItem(STORAGE_KEY);

  // The first save adds a "View saved results" button after the save button;
  // focus stays on the control that was pressed.
  completeRun({ correctColor: true, smallestLine: true });
  press(findByClass('save-session'));
  assert.ok(findByClass('view-saved'), 'the redraw added a button');
  assert.equal(document.activeElement, findByClass('save-session'), 'focus stays on "Save this result"');
  clickClass('restart');
  completeRun({ correctColor: true, smallestLine: true });
  clickClass('save-session');
  assert.equal(savedRuns(), 2);

  clickClass('view-saved');
  assert.equal(state.step, 'saved');
  press(findByAriaLabel('Delete Run 2'));
  assert.equal(savedRuns(), 1);
  assert.notEqual(document.activeElement, findByClass('delete-all'),
    'focus must not land on "Delete all saved results"');
  assert.equal(document.activeElement, findAllByClass('panel')[0].querySelector('h2'),
    'with the pressed control gone, focus moves to the heading');
  clickClass('delete-all');
});

// --- saving: say what really happened ------------------------------------------

test('save: when the browser will not store the run, the page does not say it is saved', () => {
  // Regression. A failed write was swallowed and the badge still said "saved",
  // with storage blocked (private browsing, site data off) or full.
  resetToIntro();
  const store = globalThis.window.localStorage;
  const setItem = store.setItem;
  store.setItem = () => { throw new Error('QuotaExceededError'); };
  try {
    completeRun({ correctColor: true, smallestLine: true });
    clickClass('save-session');
    assert.equal(findByClass('save-confirm'), null, 'no "saved" badge when nothing was stored');
    assert.match(findByClass('save-failed').textContent, /not saved/i);
  } finally {
    store.setItem = setItem;
  }
  clickClass('save-session'); // storage works again
  assert.ok(findByClass('save-confirm'), 'a write that succeeds is confirmed');
  assert.equal(findByClass('save-failed'), null);
  store.removeItem(STORAGE_KEY);
});

test('saved results: a damaged record is skipped, not a blank page', () => {
  const store = globalThis.window.localStorage;
  const good = { schemaVersion: '1.0', label: 'Run 1', savedAt: null, modules: { acuity: { band: 'typical' } }, calibration: {} };
  store.setItem(STORAGE_KEY, JSON.stringify([good, { ...good, label: 'Run 2', modules: { acuity: null } }]));
  resetToIntro();
  clickClass('view-saved');
  assert.equal(findAllByClass('saved-item').length, 1, 'the good run is still listed');
  assert.match(appRoot.textContent, /Run 1/);
  store.removeItem(STORAGE_KEY);
});

test('saved results: two runs in the list never share a label', () => {
  // Regression. The label was the list length plus one, so saving after deleting
  // an earlier run gave a second "Run 2", and "Run 2 vs most recent" compared
  // two runs of the same name.
  const store = globalThis.window.localStorage;
  store.removeItem(STORAGE_KEY);
  resetToIntro();
  completeRun({ correctColor: true, smallestLine: true });
  clickClass('save-session');
  clickClass('save-session'); // Run 1, Run 2
  clickClass('view-saved');
  findByAriaLabel('Delete Run 1').dispatch('click');
  clickClass('saved-back');
  clickClass('save-session');
  const labels = JSON.parse(store.getItem(STORAGE_KEY)).map((run) => run.label);
  assert.deepEqual(labels, ['Run 2', 'Run 3']);
  store.removeItem(STORAGE_KEY);
});

// --- contrast: the answers must not follow a rule -------------------------------

test('contrast: the gap order cannot be carried on once the ring is too faint to see', () => {
  // Regression. The gap turned a quarter turn anticlockwise every time (right,
  // up, left, down, right, ...). Anyone who noticed that on the first rings, which
  // are easy, could answer the invisible ones too and be told "typical".
  resetToIntro();
  clickClass('primary'); // intro -> calibrate
  clickClass('primary'); // calibrate -> colour
  for (let i = 0; i < PLATES.length; i++) clickClass('primary'); // -> acuity
  clickClass('primary'); // -> astigmatism
  clickClass('primary'); // -> contrast
  const turns = ['right', 'down', 'left', 'up'];
  const gaps = globalThis.window.VisionCheckR.state.contrastTrials.map((t) => turns.indexOf(t.gap));
  assert.equal(new Set(gaps).size, 4, 'all four directions are used');
  for (let seen = 3; seen < gaps.length - 1; seen++) {
    const turn = (gaps[1] - gaps[0] + 4) % 4;
    const rules = [(i) => (gaps[0] + turn * i) % 4]; // the same turn every time
    for (let p = 1; p < seen; p++) rules.push((i) => gaps[i % p]); // repeats every p rings
    for (const rule of rules) {
      const fits = gaps.slice(0, seen).every((g, i) => rule(i) === g);
      assert.ok(!fits, `after ${seen} rings a simple rule still fits: ${gaps.map((g) => turns[g]).join(', ')}`);
    }
  }
});

// --- acuity on a phone ------------------------------------------------------------

test('acuity: on a phone every line fits the page, with fewer letters, not smaller ones', () => {
  // Regression. Five letters of the top lines are 684 px wide. On a 390 px phone
  // they ran off the panel, took the page width to 797 px and left the badge out
  // of sight. Shrinking them instead would misstate the acuity on the badge.
  const SPACING_EM = 0.72; // Courier New advance plus the 0.12 em letter-spacing
  const wide = globalThis.window.innerWidth;
  const atDesk = openAcuityAt(3).map(({ fontPx }) => fontPx);
  try {
    for (const width of [390, 320]) {
      globalThis.window.innerWidth = width;
      const rows = openAcuityAt(3);
      assert.deepEqual(rows.map(({ fontPx }) => fontPx), atDesk, 'letters keep their size');
      for (const { row, snellen, fontPx } of rows) {
        const n = lettersIn(row).textContent.length;
        assert.ok(n >= 1, `line ${snellen} shows a letter`);
        assert.ok(n * SPACING_EM * fontPx <= width - 170,
          `line ${snellen}: ${n} letters are ${Math.round(n * SPACING_EM * fontPx)}px wide on a ${width}px page`);
      }
    }
  } finally {
    globalThis.window.innerWidth = wide;
  }
});

test('both eyes: the result, the text report and the JSON report say that one weak eye can hide', async () => {
  resetToIntro();
  completeRun({ correctColor: true, smallestLine: true });
  capturedDownloads.length = 0;
  clickClass('download-text');
  clickClass('download-json');
  const [text, json] = await Promise.all(capturedDownloads.map((blob) => blob.text()));
  for (const said of [appRoot.textContent, text, json]) {
    assert.match(said, /With both eyes open, one weak eye can hide behind a good one/);
    assert.match(said, /again with one eye covered, then with the other\. If the results differ, see an optician/);
  }
});

// Ctrl and + on a computer: every CSS pixel now covers more of the screen.
function zoom(devicePixelRatio, { tellThePage = true } = {}) {
  globalThis.window.devicePixelRatio = devicePixelRatio;
  if (tellThePage) windowListeners.resize?.();
}
const chartLines = () => findAllByClass('snellen-line').length;
function pastThePlates() {
  for (let i = 0; i < PLATES.length; i++) clickClass('primary');
  assert.equal(globalThis.window.VisionCheckR.state.step, 'acuity');
}

test('acuity: a card matched before a zoom is not a match, however the page is left', () => {
  // Regression. The size was noted when Continue was pressed, not when the card
  // was matched: match, zoom to 200%, Continue, and a 20/20 line stood there
  // twice too tall, was read and was called typical.
  const state = globalThis.window.VisionCheckR.state;
  for (const tellThePage of [true, false]) {
    try {
      resetToIntro();
      clickClass('primary'); // intro -> calibrate
      tickCard();
      zoom(2, { tellThePage });
      if (tellThePage) {
        assert.equal(findByClass('card-fits').checked, false, 'the tick goes with the zoom');
        assert.match(findByClass('rescaled').textContent, /changed since you matched the card/);
      }
      clickClass('primary'); // Continue
      pastThePlates();
      assert.equal(chartLines(), 0, 'no chart at twice the size');
      zoom(1);
      assert.equal(chartLines(), SNELLEN_LINES.length, 'back at the zoom of the match there is one');
    } finally {
      zoom(1);
    }
  }
});

test('acuity: to match the card again takes more than walking past the box', () => {
  const state = globalThis.window.VisionCheckR.state;
  try {
    openAcuityAt(3)[7].row.dispatch('click');
    assert.equal(state.acuityLineIndex, 7);
    zoom(2);
    assert.equal(chartLines(), 0, 'no chart at the wrong size');
    assert.equal(state.acuityLineIndex, undefined, 'and no pick from it');

    clickClass('primary'); // Match the card again
    assert.equal(state.step, 'calibrate');
    assert.equal(state.calibration.cardWidthPx, 160, 'the box is shown as wide on the glass as it was');
    clickClass('primary'); // Back to the distance test, the box not touched
    assert.equal(state.step, 'acuity');
    assert.equal(chartLines(), 0, 'nobody said that the box fits now');

    clickClass('primary');
    tickCard();
    clickClass('primary');
    assert.equal(state.step, 'acuity');
    assert.equal(chartLines(), SNELLEN_LINES.length);
    zoom(1);
    assert.equal(chartLines(), 0, 'the new match counts, not the first one');

    openAcuityAt(3);
    zoom(2);
    clickClass('primary'); // Match the card again: the box is now 160 wide
    zoom(1); // and the zoom is undone before anybody looks at it
    clickClass('primary');
    assert.equal(state.step, 'acuity');
    assert.equal(chartLines(), 0, 'the first match does not vouch for the narrower box');
  } finally {
    zoom(1);
    resetToIntro();
    state.calibration.cardWidthPx = 320;
  }
});

test('acuity: every other change of size after the match takes the chart away, and undoing it brings it back', () => {
  const { window } = globalThis;
  const { visualViewport, screen, navigator } = window;
  const changes = {
    'two fingers on the page': [() => { visualViewport.scale = 1.5; viewportListeners.resize(); },
      () => { visualViewport.scale = 1; viewportListeners.resize(); }],
    'a page that comes back from the history at another zoom': [
      () => { window.devicePixelRatio = 1.25; windowListeners.pageshow(); },
      () => { window.devicePixelRatio = 1; windowListeners.pageshow(); }],
    'another screen with as many pixels and the same scale': [
      () => { screen.availLeft = 1920; everyHalfSecond(); }, () => { screen.availLeft = 0; everyHalfSecond(); }],
    'another resolution with the same scale': [
      () => { Object.assign(screen, { width: 1280, height: 720 }); everyHalfSecond(); },
      () => { Object.assign(screen, { width: 1920, height: 1080 }); everyHalfSecond(); }],
  };
  for (const [what, [change, undo]] of Object.entries(changes)) {
    openAcuityAt(3);
    try {
      change();
      assert.equal(chartLines(), 0, what);
    } finally {
      undo();
    }
    assert.equal(chartLines(), SNELLEN_LINES.length, `${what}, undone`);
  }
  // A Safari that keeps the zoom out of devicePixelRatio: the page gets narrower, the window does not.
  navigator.vendor = 'Apple Computer, Inc.';
  try {
    openAcuityAt(3);
    window.innerWidth = 1280 / 1.15;
    windowListeners.resize();
    assert.equal(chartLines(), 0, 'one step of zoom in an older Safari');
    window.innerWidth = 900;
    window.outerWidth = 900;
    windowListeners.resize();
    assert.equal(chartLines(), SNELLEN_LINES.length, 'a narrower window is not a zoom');
  } finally {
    navigator.vendor = 'Google Inc.';
    window.innerWidth = 1280;
    window.outerWidth = 1280;
  }
});

test('acuity: turning a phone or resizing the window leaves the chart alone', () => {
  const { window } = globalThis;
  openAcuityAt(3);
  try {
    Object.assign(window.screen, { width: 1080, height: 1920 });
    window.innerWidth = 700;
    windowListeners.resize();
    everyHalfSecond();
    assert.equal(chartLines(), SNELLEN_LINES.length);
  } finally {
    Object.assign(window.screen, { width: 1920, height: 1080 });
    window.innerWidth = 1280;
  }
});

test('acuity: a zoom that the browser did not announce still cannot give a result', () => {
  const state = globalThis.window.VisionCheckR.state;
  for (const press of [() => clickClass('primary'), () => clickClass('snellen-line')]) {
    openAcuityAt(3)[7].row.dispatch('click');
    const before = state.results.acuity;
    try {
      zoom(1.5, { tellThePage: false });
      press(); // Finish acuity test, or another line
      assert.equal(state.step, 'acuity');
      assert.equal(state.results.acuity, before);
      assert.equal(chartLines(), 0);
    } finally {
      zoom(1);
    }
  }
});

test('acuity: a pick does not outlive the width or the distance it was read at', () => {
  const state = globalThis.window.VisionCheckR.state;
  const again = {
    'the width was corrected': () => findByAriaLabel('Adjust on-screen card width to match a real card')
      .dispatch('input', { target: { value: '300' } }),
    'the distance was corrected': () => findByAriaLabel('Viewing distance in metres')
      .dispatch('input', { target: { value: '2' } }),
  };
  for (const [what, correct] of Object.entries(again)) {
    openAcuityAt(3)[7].row.dispatch('click');
    clickClass('measure-again');
    assert.equal(state.step, 'calibrate');
    const ticked = findByClass('card-fits');
    assert.equal(ticked.checked, true, 'nothing changed yet');
    correct();
    assert.equal(ticked.checked, what !== 'the width was corrected', 'another width is not matched yet');
    if (!ticked.checked) tickCard();
    clickClass('primary');
    assert.equal(state.step, 'acuity', 'straight back, not through the plates');
    assert.equal(chartLines(), SNELLEN_LINES.length);
    assert.equal(state.acuityLineIndex, undefined, what);
  }
  state.calibration.cardWidthPx = 320;
  resetToIntro();
});

test('acuity: without a card there is no chart, and the distance test is left out, not passed', () => {
  const state = globalThis.window.VisionCheckR.state;
  resetToIntro();
  clickClass('primary'); // intro -> calibrate
  tickCard(false);
  assert.equal(findByClass('primary').textContent, 'Continue without the distance test');
  clickClass('primary');
  pastThePlates();
  assert.equal(chartLines(), 0);
  assert.match(findByClass('rescaled').textContent, /has not been matched to a card/);
  clickClass('leave-out');
  clickClass('primary'); // astigmatism -> contrast
  while (state.step === 'contrast') clickClass(state.contrastTrials[state.contrastIdx].gap);
  assert.equal(state.step, 'summary');
  assert.equal(state.results.acuity.band, 'inconclusive');
  assert.ok(state.results.reliability.band !== 'reliable');
  assert.match(appRoot.textContent, /The distance test was left out/);
  assert.doesNotMatch(appRoot.textContent, /Nothing was flagged/);
});

// A browser that draws text of `asked` px at drawnPx(asked).
function withTextDrawn(drawnPx, run) {
  const make = globalThis.document.createElement;
  const ADVANCE = 0.6;
  globalThis.document.createElement = (tag) => {
    const node = make(tag);
    node.getBoundingClientRect = () => ({ width: 10 * ADVANCE * drawnPx(parseFloat(node.style.fontSize)) });
    if (tag === 'canvas') {
      const { getContext } = node;
      node.getContext = () => new Proxy(getContext(), { get: (ctx, key) => (key === 'measureText'
        ? (text) => ({ width: text.length * ADVANCE * 100, actualBoundingBoxAscent: 100 * stubCapHeightPerPx })
        : ctx[key]) });
    }
    return node;
  };
  try {
    run();
  } finally {
    globalThis.document.createElement = make;
  }
}

test('acuity: a line that the browser draws larger than asked, by a minimum font size, cannot be chosen', () => {
  const MINIMUM_PX = 24;
  withTextDrawn((asked) => Math.max(MINIMUM_PX, asked), () => {
    const lines = openAcuityAt(1);
    assert.ok(lines.some((l) => l.fontPx * 1.05 < MINIMUM_PX) && lines.some((l) => l.selectable));
    for (const line of lines) {
      if (line.fontPx * 1.05 < MINIMUM_PX) assert.equal(line.selectable, false, `${line.snellen} is drawn too large`);
    }
  });
});

test('acuity: a line may be drawn 4% larger than it says and not 6%', () => {
  const twentyTwenty = openAcuityAt(3)[7].fontPx;
  for (const [larger, selectable] of [[1.04, true], [1.06, false]]) {
    withTextDrawn((asked) => Math.max(twentyTwenty * larger, asked), () => {
      assert.equal(openAcuityAt(3)[7].selectable, selectable, `${larger} times`);
    });
  }
});

test('acuity: a zoom of the text alone makes every line too large, also one that was on show', () => {
  let text = 1;
  withTextDrawn((asked) => text * asked, () => {
    assert.ok(openAcuityAt(3)[7].selectable);
    text = 2;
    everyHalfSecond();
    const left = findAllByClass('snellen-line').filter((row) => row.getAttribute('aria-disabled') !== 'true');
    assert.equal(left.length, 0, 'the top line too, which is drawn smaller than it says until the text is zoomed');
  });
});

test('acuity: the result says how much a wrong distance or a wrongly matched card would change it', async () => {
  resetToIntro();
  completeRun({ correctColor: true, distanceValue: 3 });
  const state = globalThis.window.VisionCheckR.state;
  while (state.step === 'summary') clickClass('restart');
  openAcuityAt(3)[7].row.dispatch('click'); // the 20/20 line
  clickClass('primary'); // Finish -> astigmatism
  clickClass('primary'); // -> contrast
  while (state.step === 'contrast') clickClass(state.contrastTrials[state.contrastIdx].gap);
  capturedDownloads.length = 0;
  clickClass('download-text');
  for (const said of [appRoot.textContent, await capturedDownloads[0].text()]) {
    assert.match(said, /If you were 2\.25 m from the screen and not 3 m, the line you read stands for 20\/27 and not 20\/20; at half the distance, for 20\/40\. If the box was a tenth wider than your card, for 20\/22\./);
  }
});

test('calibration: the box gets as small as a card on a large television, so letters are not drawn too large there', () => {
  resetToIntro();
  clickClass('primary'); // intro -> calibrate
  const smallest = Number(findByAriaLabel('Adjust on-screen card width to match a real card').getAttribute('min'));
  const television75Inch = 1920 / 1660; // CSS pixels per mm across a screen 1.66 m wide
  assert.ok(pixelsPerMm(smallest) <= television75Inch, `${pixelsPerMm(smallest)} pixels per mm is the least`);
});
