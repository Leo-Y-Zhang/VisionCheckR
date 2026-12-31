// app.js — VisionCheckR UI controller.
// Wires the interactive DOM/canvas modules to the tested pure scoring core.
// Everything runs locally in the browser; no network calls, no storage upload.

import {
  DISCLAIMER,
  DEFAULT_DESIGN_DISTANCE_M,
  CREDIT_CARD_WIDTH_MM,
  SNELLEN_LINES,
  pixelsPerMm,
  snellenLetterHeightPx,
  acuityScore,
  ACUITY_LEFT_OUT,
  tallyColorTest,
  classifyColorTendency,
  astigmatismResult,
  contrastThreshold,
  summarize,
  assessReliability,
  buildReport,
  reportToJson,
  reportToText,
  serializeSession,
  deserializeSession,
  compareSessions,
} from './scoring.mjs';
import { buildConfusionPlateSet, gammaDecode } from './plates.mjs';

// ---------------------------------------------------------------------------
// Tiny DOM helper
// ---------------------------------------------------------------------------
function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v; // no innerHTML sink: text only
    else if (k.startsWith('on') && typeof v === 'function') {
      node.addEventListener(k.slice(2).toLowerCase(), v);
    } else if (k === 'dataset') {
      Object.assign(node.dataset, v);
    } else if (v !== null && v !== undefined) {
      node.setAttribute(k, v);
    }
  }
  for (const c of [].concat(children)) {
    if (c == null) continue;
    node.append(c.nodeType ? c : document.createTextNode(String(c)));
  }
  return node;
}

// ---------------------------------------------------------------------------
// App state (in-memory only)
// ---------------------------------------------------------------------------
const STEPS = ['intro', 'calibrate', 'color', 'acuity', 'astigmatism', 'contrast', 'summary'];

const state = {
  step: 'intro',
  calibration: {
    cardWidthPx: 320,           // adjusted by the user
    distanceM: DEFAULT_DESIGN_DISTANCE_M,
    matchedAt: null,            // pageSize() when the box was ticked as fitting the card
  },
  results: {},                  // filled per module
};

const appRoot = document.getElementById('app');
const stepper = document.getElementById('stepper');

// Everything the page can see that says how large one CSS pixel is on the glass.
// The card is matched at one size; Ctrl and +, a pinch or another screen changes
// every letter, and the numbers above would not notice. A larger page is the
// dangerous direction, and people who see badly are the ones who zoom.
function pageSize() {
  const { devicePixelRatio, visualViewport, navigator, screen = {}, outerWidth, innerWidth } = window;
  // Safari left the zoom out of devicePixelRatio for years. There a zoom shows
  // as a page that got narrower inside a window that did not.
  const frame = /^Apple/.test(navigator?.vendor) ? outerWidth / innerWidth : 1;
  return {
    scale: (devicePixelRatio || 1) * (visualViewport?.scale || 1),
    frame: Number.isFinite(frame) && frame > 0 ? frame : 1,
    // Another screen can have the same scale and larger pixels. The two sides are
    // sorted, so that turning a phone is not another screen.
    screen: [Math.max(screen.width, screen.height), Math.min(screen.width, screen.height),
      screen.availLeft, screen.availTop].join(),
  };
}

// The only way to a chart: the box was ticked as fitting the card, and the page
// has the same size now as at that moment.
function cardStillFits() {
  const then = state.calibration.matchedAt;
  if (!then) return false;
  const now = pageSize();
  return Math.abs(now.scale / then.scale - 1) <= 0.01 &&
    Math.abs(now.frame / then.frame - 1) <= 0.05 && now.screen === then.screen;
}

function ppmm() {
  return pixelsPerMm(state.calibration.cardWidthPx, CREDIT_CARD_WIDTH_MM);
}

// The session object the pure core functions consume: every module result plus
// the numeric calibration values. Judgement stays in the core; this only shapes.
function coreSession() {
  if (!state.calibration.matchedAt) return { ...state.results };
  return {
    ...state.results,
    pixelsPerMm: ppmm(),
    viewingDistanceM: state.calibration.distanceM,
  };
}

function goto(step) {
  state.step = step;
  state.justSaved = null; // null: no save tried on this screen yet
  render();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

// ---------------------------------------------------------------------------
// Local save / compare (localStorage; PII-free by construction)
// ---------------------------------------------------------------------------
// Saved payloads come from the core's serializeSession, whose whitelist copies
// only band/score primitives and numeric calibration — never names, never
// free-text input (even the label is generated). Everything stays in this
// browser's localStorage; nothing is uploaded.
const STORAGE_KEY = 'visioncheckr.savedSessions.v1';

const PRIVACY_NOTE =
  'No identity data is stored: a saved result contains only module bands, ' +
  'scores and calibration numbers, kept in this browser only. Nothing is uploaded.';

function readSavedSessions() {
  let raw = null;
  try { raw = window.localStorage.getItem(STORAGE_KEY); } catch { return []; }
  if (!raw) return [];
  let parsed;
  try { parsed = JSON.parse(raw); } catch { return []; }
  if (!Array.isArray(parsed)) return [];
  const sessions = [];
  for (const item of parsed) {
    try { sessions.push(deserializeSession(item)); } catch { /* skip corrupt entries */ }
  }
  return sessions;
}

// Returns whether the browser really stored them: setItem throws when storage
// is blocked or full, and the page must not say "saved" then.
function writeSavedSessions(sessions) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(sessions));
    return true;
  } catch { return false; }
}

function saveCurrentSession() {
  const sessions = readSavedSessions();
  // One past the highest number in use: the list length repeats a label once
  // an earlier run has been deleted.
  const last = Math.max(0, ...sessions.map((s) => Number(/^Run (\d+)$/.exec(s.label)?.[1] ?? 0)));
  const payload = serializeSession(coreSession(), {
    label: `Run ${last + 1}`,
    savedAt: new Date().toISOString(),
  });
  sessions.push(payload);
  state.justSaved = writeSavedSessions(sessions);
  render();
}

function openSaved() {
  state.savedFrom = state.step;
  state.compareIndex = null;
  goto('saved');
}

function updateStepper() {
  const idx = STEPS.indexOf(state.step);
  [...stepper.children].forEach((li, i) => {
    li.removeAttribute('aria-current');
    li.classList.remove('done');
    if (i === idx) li.setAttribute('aria-current', 'step');
    else if (i < idx) li.classList.add('done');
  });
}

// ---------------------------------------------------------------------------
// Screen: intro
// ---------------------------------------------------------------------------
function screenIntro() {
  const savedCount = readSavedSessions().length;
  return el('section', { class: 'panel' }, [
    el('h2', { text: 'Welcome' }),
    el('p', { class: 'lead', text:
      'VisionCheckR runs four quick self-checks: colour vision, distance acuity, ' +
      'astigmatism, and contrast sensitivity. It takes a few minutes and stays ' +
      'entirely on your device.' }),
    el('p', { text:
      'These checks are educational only. They cannot diagnose anything and are ' +
      'no substitute for a professional eye exam. If in doubt, book an appointment ' +
      'with an optometrist or ophthalmologist.' }),
    el('ul', {}, [
      el('li', { text: 'Wear the glasses/contacts you would normally use for the task.' }),
      el('li', { text: 'Use a well-lit room and a clean screen at full brightness.' }),
      el('li', { text: 'You will calibrate your screen with a bank card first.' }),
    ]),
    el('div', { class: 'row end' }, [
      savedCount ? el('button', { class: 'ghost view-saved', onClick: openSaved },
        `View saved results (${savedCount})`) : null,
      el('button', { class: 'primary', onClick: () => goto('calibrate') }, 'Start calibration'),
    ]),
  ]);
}

// ---------------------------------------------------------------------------
// Screen: calibration
// ---------------------------------------------------------------------------
const SLIDER_MIN = 86;
const SLIDER_MAX = 640;
let shownFits = false; // what the screen on show took cardStillFits() to be

function screenCalibrate() {
  const cal = state.calibration;
  const card = el('div', { id: 'calCard' });
  const readout = el('span', { class: 'progress-mini' });
  const tick = el('input', { type: 'checkbox', id: 'cardFits', class: 'card-fits',
    onChange: (e) => {
      cal.matchedAt = e.target.checked ? pageSize() : null;
      state.acuityLineIndex = undefined; // a pick from letters of another size
      refresh();
    } });
  const next = el('button', { class: 'primary', onClick: () => {
    const toAcuity = state.backToAcuity;
    state.backToAcuity = false;
    goto(toAcuity ? 'acuity' : 'color');
  } });
  const refresh = () => {
    shownFits = cardStillFits();
    card.style.width = cal.cardWidthPx + 'px';
    readout.textContent = `${cal.cardWidthPx} px wide  =>  ${ppmm().toFixed(2)} px/mm`;
    tick.checked = shownFits;
    next.textContent = state.backToAcuity ? 'Back to the distance test'
      : shownFits ? 'Continue to colour test' : 'Continue without the distance test';
  };
  refresh();

  const slider = el('input', {
    type: 'range', min: String(SLIDER_MIN), max: String(SLIDER_MAX), step: '1',
    value: String(cal.cardWidthPx),
    'aria-label': 'Adjust on-screen card width to match a real card',
    onInput: (e) => {
      cal.cardWidthPx = Number(e.target.value);
      cal.matchedAt = null; // another width has to be ticked again
      state.acuityLineIndex = undefined;
      refresh();
    },
  });

  const distInput = el('input', {
    id: 'dist', type: 'number', min: '0.5', max: '6', step: '0.1',
    value: String(cal.distanceM),
    'aria-label': 'Viewing distance in metres',
    onInput: (e) => {
      const v = Number(e.target.value);
      if (Number.isFinite(v) && v > 0 && v !== cal.distanceM) {
        cal.distanceM = v;
        state.acuityLineIndex = undefined;
      }
    },
  });

  return el('section', { class: 'panel' }, [
    el('h2', { text: '1. Calibrate your screen' }),
    el('p', { text:
      'Hold a standard bank/credit card (85.6 mm wide) flat against the screen and ' +
      'drag the slider until the blue box is exactly the same width as the card. ' +
      'This lets the acuity test size letters correctly. On a phone, turn it ' +
      'sideways first: a card is wider than the upright screen. If the box cannot ' +
      'reach the size of the card, change the zoom of the page until it can, and ' +
      'then leave the zoom alone.' }),
    cal.matchedAt && !shownFits ? el('p', { class: 'rescaled', role: 'status', text:
      'The size of this page has changed since you matched the card. Hold the card ' +
      'against the box again.' }) : null,
    el('div', { class: 'field' }, [card]),
    el('div', { class: 'field' }, [
      el('label', { text: 'Card width' }), slider, el('div', {}, [readout]),
    ]),
    el('div', { class: 'field tick' }, [
      tick, el('label', { for: 'cardFits', text: 'My card and the blue box are exactly the same width' }),
    ]),
    el('div', { class: 'field' }, [
      el('label', { for: 'dist', text: 'Viewing distance for the acuity test (metres)' }),
      distInput,
      el('div', { class: 'hint', text:
        'Recommended: about 3 m (10 ft). Measure the distance from your eyes to the ' +
        'screen and enter it here. The default chart is designed for ' +
        `${DEFAULT_DESIGN_DISTANCE_M} m.` }),
    ]),
    el('div', { class: 'row' }, [
      el('button', { class: 'ghost', onClick: () => { state.backToAcuity = false; goto('intro'); } }, 'Back'),
      el('span', { class: 'spacer' }),
      next,
    ]),
  ]);
}

// ---------------------------------------------------------------------------
// Module: colour vision (deterministic confusion-line plates on canvas)
// ---------------------------------------------------------------------------
// The plates come precomputed from the pure plates.mjs generator: figure and
// ground colours sit on the protan/deutan/tritan confusion lines at matched
// luminance, the dot layout is seeded (no Math.random anywhere), and each
// non-control plate is tagged with the type it probes so the tested core's
// classifyColorTendency can read the response pattern. This function only
// paints the precomputed dots. Educational approximation only.
const COLOR_PLATES = buildConfusionPlateSet();

function drawPlate(canvas, plate) {
  const size = canvas.width;
  const ctx = canvas.getContext('2d');
  const cx = size / 2, cy = size / 2, R = size / 2 - 3;

  ctx.clearRect(0, 0, size, size);
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, size / 2 - 2, 0, Math.PI * 2);
  ctx.clip();
  ctx.fillStyle = plate.background;
  ctx.fillRect(0, 0, size, size);
  for (const dot of plate.dots) {
    ctx.beginPath();
    ctx.arc(dot.x * size, dot.y * size, Math.max(1, dot.r * size), 0, Math.PI * 2);
    ctx.fillStyle = dot.color;
    ctx.fill();
  }
  ctx.restore();
  ctx.beginPath();
  ctx.arc(cx, cy, R, 0, Math.PI * 2);
  ctx.lineWidth = 2;
  ctx.strokeStyle = '#8a7a5c';
  ctx.stroke();
}

function screenColor() {
  const idx = state.colorIdx ?? 0;
  state.colorIdx = idx;
  state.colorResponses = state.colorResponses ?? [];

  const size = Math.min(300, Math.floor((window.innerWidth || 360) * 0.8));
  const canvas = el('canvas', { width: String(size), height: String(size),
    role: 'img', 'aria-label': 'Colour vision plate' });

  const input = el('input', { type: 'text', inputmode: 'numeric',
    autocomplete: 'off', placeholder: 'digits you see, or leave blank',
    'aria-label': 'What number do you see',
    value: state.colorResponses[idx] ?? '' });

  const submit = (val) => {
    state.colorResponses[idx] = val;
    if (idx + 1 < COLOR_PLATES.length) {
      state.colorIdx = idx + 1;
      render();
    } else {
      // Both judgements come from the tested core: the pass/fail tally and the
      // per-type tendency read from the confusion-line plate tags.
      state.results.color = tallyColorTest(COLOR_PLATES, state.colorResponses);
      state.results.colorTendency = classifyColorTendency(COLOR_PLATES, state.colorResponses);
      goto('acuity');
    }
  };

  const section = el('section', { class: 'panel' }, [
    el('h2', { text: '2. Colour vision' }),
    el('p', { text:
      'Read the number hidden in the dot pattern. If you cannot see a number, ' +
      'leave the box blank and continue. (These plates are generated along ' +
      'colour-confusion lines as an educational approximation - they are not a ' +
      'certified Ishihara test.)' }),
    el('div', { class: 'canvas-frame' }, [canvas]),
    el('div', { class: 'field' }, [
      el('label', { text: `Plate ${idx + 1} of ${COLOR_PLATES.length}` }),
      input,
    ]),
    el('div', { class: 'row' }, [
      el('button', { class: 'ghost', onClick: () => submit('') }, 'I see nothing'),
      el('span', { class: 'spacer' }),
      el('button', { class: 'primary',
        onClick: () => submit(input.value) },
        idx + 1 < COLOR_PLATES.length ? 'Next plate' : 'Finish colour test'),
    ]),
  ]);

  // Draw after the canvas is in the DOM.
  queueMicrotask(() => drawPlate(canvas, COLOR_PLATES[idx]));
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(input.value); });
  return section;
}

// ---------------------------------------------------------------------------
// Module: visual acuity (Snellen-style, calibrated)
// ---------------------------------------------------------------------------
// The optotype face. It is set on each row inline, from here, so the face the
// rows are drawn in is by construction the face measured below.
const OPTOTYPE_FONT_FAMILY = '"Courier New", monospace';
const OPTOTYPE_FONT_WEIGHT = '700';

// A CSS font-size sets the EM BOX, not the letter. A capital is a fraction of
// it that depends on the face the browser resolves: about 0.57 for Courier New,
// 0.67 for Liberation Mono, 0.73 for DejaVu Sans Mono. The acuity chart needs
// the LETTER to be the height snellenLetterHeightPx computes, so this measures
// the cap height of the resolved face per pixel of font-size, and each row's
// font-size is the target letter height divided by it.
//
// Without text metrics (or with an implausible reading) it returns 1, which
// sets the font-size to the target height itself. That draws every letter
// SMALLER than its badge, so it can only understate acuity, never flatter it.
function optotypeCapHeightPerPx() {
  let ratio = NaN;
  try {
    const ctx = document.createElement('canvas').getContext('2d');
    ctx.font = `${OPTOTYPE_FONT_WEIGHT} 100px ${OPTOTYPE_FONT_FAMILY}`;
    ratio = ctx.measureText('H').actualBoundingBoxAscent / 100;
  } catch { /* no canvas text metrics: fall through to the safe default */ }
  return Number.isFinite(ratio) && ratio >= 0.5 && ratio <= 1 ? ratio : 1;
}

// How much larger than asked the browser draws text of this size; 1 is as asked.
// A minimum font size is a setting that people who see badly use, and it makes
// the finest lines larger than their badge claims. The probe is compared with
// canvas text at 100 px, which such a setting leaves alone. A zoom of the text
// alone shows here too, and only here.
function drawnToAsked(fontPx) {
  let ratio = NaN;
  try {
    const text = 'HHHHHHHHHH';
    const ctx = document.createElement('canvas').getContext('2d');
    ctx.font = `${OPTOTYPE_FONT_WEIGHT} 100px ${OPTOTYPE_FONT_FAMILY}`;
    const probe = el('span', { class: 'size-probe', text });
    probe.style.fontFamily = OPTOTYPE_FONT_FAMILY;
    probe.style.fontWeight = OPTOTYPE_FONT_WEIGHT;
    probe.style.fontSize = fontPx + 'px';
    document.body.append(probe);
    ratio = probe.getBoundingClientRect().width / (ctx.measureText(text).width * fontPx / 100);
    probe.remove();
  } catch { /* nothing to measure with: trust the size that was asked for */ }
  return Number.isFinite(ratio) && ratio > 0 ? ratio : 1;
}

const SLOAN = 'CDHKNORSVZ';
function sloanLetters(seed, count) {
  // Deterministic pseudo-random letters per line so re-renders are stable,
  // drawn without replacement so no letter repeats within a line. Math.imul
  // keeps the LCG in exact 32-bit integer arithmetic: a plain `*` overflows
  // 2^53 and drops the low bits, which left every index the chart drew even,
  // so D, K, O, S and Z never appeared and the top line read HVHVH.
  let x = seed * 2654435761 % 2 ** 31;
  const pool = [...SLOAN];
  let out = '';
  for (let i = 0; i < count && pool.length > 0; i++) {
    x = (Math.imul(x, 1103515245) + 12345) & 0x7fffffff;
    out += pool.splice((x >>> 16) % pool.length, 1)[0];
  }
  return out;
}

// The finest line on show and how much larger than asked it was drawn. Finer
// lines suffer first from a minimum font size, and all alike from a text zoom.
let shownText = null;
function chartIsStale() {
  if (cardStillFits() !== shownFits) return true;
  return shownText !== null && Math.abs(drawnToAsked(shownText.fontPx) / shownText.drawn - 1) > 0.01;
}

// From the distance test to the card and the distance, and then back here. After
// a zoom on one screen the new width fits already; it still has to be held
// against the card and ticked.
function measureAgain() {
  const { matchedAt, cardWidthPx } = state.calibration;
  if (matchedAt && !cardStillFits()) {
    const width = Math.round(cardWidthPx * matchedAt.scale / pageSize().scale);
    state.calibration.cardWidthPx = Math.max(SLIDER_MIN, Math.min(SLIDER_MAX, width));
    state.calibration.matchedAt = null;
  }
  state.backToAcuity = true;
  goto('calibrate');
}

function screenAcuity() {
  shownFits = cardStillFits();
  shownText = null;
  if (!shownFits) {
    state.acuityLineIndex = undefined;
    const changed = Boolean(state.calibration.matchedAt);
    return el('section', { class: 'panel' }, [
      el('h2', { text: '3. Visual acuity (distance)' }),
      el('p', { class: 'rescaled', text: changed
        ? 'The size of this page has changed since you matched the card: it was zoomed, ' +
          'or moved to another screen. The letters would now have the wrong size, so ' +
          'there is no chart. Match the card again, or put the zoom back as it was.'
        : 'The blue box has not been matched to a card, so the page does not know how ' +
          'large its letters are on your screen, and there is no chart.' }),
      el('div', { class: 'row' }, [
        el('button', { class: 'ghost', onClick: () => goto('color') }, 'Back'),
        el('button', { class: 'ghost leave-out', onClick: () => {
          state.results.acuity = { ...ACUITY_LEFT_OUT };
          goto('astigmatism');
        } }, 'Leave this test out'),
        el('span', { class: 'spacer' }),
        el('button', { class: 'primary', onClick: measureAgain },
          changed ? 'Match the card again' : 'Match the card'),
      ]),
    ]);
  }
  const ppm = ppmm();
  const distanceM = state.calibration.distanceM;

  // Both clamps below keep a row on screen, but they are not symmetric.
  // Clamping DOWN (the font-size cap) is safe: the letter subtends LESS than the
  // acuity on its badge, so reading it can only understate the result, and the
  // row carries a "stand closer" tooltip. Clamping UP is the false-reassurance
  // direction: the row is painted LARGER than its badge claims, so picking it
  // reports an acuity that was never presented. At 1 m with the default card
  // calibration the 20/20, 20/15 and 20/10 rows all fall under the floor and
  // are painted at the same 6 px, so a user reading 20/25-sized letters was
  // told "20/10, typical". A line this screen cannot present at its true size
  // is therefore shown greyed out but cannot be chosen.
  //
  // The floor is on the LETTER (cap) height. The cap is on the font-size,
  // because that is what sets a row's width: five letters of a 0.6 em
  // monospace advance plus 0.12 em spacing are 3.6 em, so at 190 px a row and
  // its badge still fit the 860 px panel.
  const MIN_LETTER_PX = 6;
  const MAX_FONT_PX = 190;
  // On a narrower page the big lines show fewer letters, as on a printed chart:
  // five of them ran off a phone, and shrinking them would misstate the badge.
  // 170 px is the rest of the row: page, panel and row padding, gap and badge.
  const LETTER_EM = 0.72;
  const roomPx = Math.min(860, window.innerWidth || 860) - 170;
  const capPerPx = optotypeCapHeightPerPx();
  const heightPx = SNELLEN_LINES.map((line) =>
    snellenLetterHeightPx({ marArcmin: line.marArcmin, distanceM, pixelsPerMm: ppm }));
  const trueSize = heightPx.map((h) => {
    const wanted = h / capPerPx;
    const asked = Math.min(wanted, MAX_FONT_PX);
    return h >= MIN_LETTER_PX && asked * drawnToAsked(asked) < 1.05 * wanted;
  });
  const presentable = (i) => trueSize[i];
  const finestPx = Math.min((heightPx[trueSize.lastIndexOf(true)] ?? heightPx[0]) / capPerPx, MAX_FONT_PX);
  shownText = { fontPx: finestPx, drawn: drawnToAsked(finestPx) };
  // A pick can stop being presentable if the distance changed after it was made.
  if (Number.isInteger(state.acuityLineIndex) && !presentable(state.acuityLineIndex)) {
    state.acuityLineIndex = undefined;
  }
  const tooFine = heightPx.filter((_, i) => !presentable(i)).length;

  const pick = (i) => {
    if (!chartIsStale()) state.acuityLineIndex = i;
    render();
  };
  const rows = SNELLEN_LINES.map((line, i) => {
    const hpx = heightPx[i];
    const usable = presentable(i);
    const selected = state.acuityLineIndex === i;
    const fontPx = hpx / capPerPx;
    const clamped = Math.max(MIN_LETTER_PX / capPerPx, Math.min(fontPx, MAX_FONT_PX)); // keep on-screen
    const count = Math.max(1, Math.min(5, Math.floor(roomPx / (clamped * LETTER_EM))));
    const letters = el('span', { class: 'letters' }, sloanLetters(i + 1, count));
    letters.style.fontFamily = OPTOTYPE_FONT_FAMILY;
    letters.style.fontWeight = OPTOTYPE_FONT_WEIGHT;
    letters.style.fontSize = clamped + 'px';
    const rowEl = el('div', {
      class: 'snellen-line' + (usable ? '' : ' unavailable') + (selected ? ' selected' : ''),
      role: 'button', tabindex: usable ? '0' : '-1',
      'aria-disabled': usable ? null : 'true',
      'aria-pressed': String(selected),
      'aria-label': usable
        ? `Line ${line.snellen}, select if this is the smallest line you can read`
        : `Line ${line.snellen} cannot be drawn at its true size at this distance and calibration, so it cannot be selected`,
      onClick: usable ? () => pick(i) : undefined,
      onKeydown: usable
        ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(i); } }
        : undefined,
    }, [
      letters,
      el('span', { class: 'pick badge' + (selected ? ' good' : ''),
        text: !usable ? `${line.snellen} n/a` : selected ? 'selected' : line.snellen }),
    ]);
    if (fontPx > MAX_FONT_PX) letters.title = 'Too big to draw at its true size on this screen, so it is drawn smaller; stand closer and re-enter the distance to test this line.';
    if (!usable) letters.title = 'Too small to draw at its true size on this screen; stand further back to test this line.';
    return rowEl;
  });

  const finish = () => {
    if (chartIsStale()) { render(); return; }
    const li = Number.isInteger(state.acuityLineIndex) ? state.acuityLineIndex : -1;
    // The chart above is drawn FOR THE MEASURED DISTANCE: snellenLetterHeightPx
    // is given `distanceM`, so a 20/20 row already subtends exactly 1 arcmin per
    // stroke wherever the user is standing. Passing the 3 m design distance here
    // made acuityMetrics apply a SECOND correction of design/actual on top of
    // that, so the result was wrong for everyone not at exactly 3.0 m — while
    // the distance input invites 0.5 m to 6 m. At 1 m, 20/20 vision was reported
    // 20/60 "an eye test is advised"; at 6 m, 20/40 vision was reported 20/20
    // "typical", which is the false-reassurance direction and the one that
    // matters. Design and actual are the same thing here, so the scale is 1 and
    // the correction is applied exactly once, in the drawing.
    state.results.acuity = acuityScore({
      lineIndex: li,
      actualDistanceM: distanceM,
      designDistanceM: distanceM,
    });
    goto('astigmatism');
  };

  return el('section', { class: 'panel' }, [
    el('h2', { text: '3. Visual acuity (distance)' }),
    el('p', { text:
      `Stand about ${distanceM} m from the screen (as calibrated). Keep both eyes ` +
      'open and click the smallest line whose letters you can read clearly. With both ' +
      'open, one weak eye can go unnoticed. To compare them, do the test again with one ' +
      'eye covered, then with the other.' }),
    el('div', { class: 'field' }, rows),
    el('p', { class: 'hint', text:
      'Letters are sized from your card calibration and distance. If nothing is ' +
      'readable, just continue and it will be recorded as inconclusive.' }),
    tooFine ? el('p', { class: 'hint acuity-unavailable', text:
      `${tooFine} of the ${SNELLEN_LINES.length} lines are marked n/a: at ` +
      `${distanceM} m your screen cannot draw them at their true size, so this ` +
      'check cannot measure past the smallest selectable line. Stand further ' +
      'back and re-enter the distance to test finer detail. If your browser is set ' +
      'to enlarge text, that alone can be the reason.' }) : null,
    el('div', { class: 'row' }, [
      el('button', { class: 'ghost', onClick: () => goto('color') }, 'Back'),
      el('button', { class: 'ghost',
        onClick: () => { state.acuityLineIndex = undefined; render(); } }, 'Clear selection'),
      el('button', { class: 'ghost measure-again', onClick: measureAgain }, 'Change the distance or the card'),
      el('span', { class: 'spacer' }),
      el('button', { class: 'primary', onClick: finish }, 'Finish acuity test'),
    ]),
  ]);
}

// ---------------------------------------------------------------------------
// Module: astigmatism fan / dial
// ---------------------------------------------------------------------------
// Angles run anticlockwise from 3 o'clock (0 horizontal, 90 vertical), so
// clock hour h lies at 90 - 30h degrees: the 2-8 line is at 30, not 1-7.
const AXIS_OPTIONS = [
  { deg: 0, label: '0 / 180 (horizontal, 3-9 o clock)' },
  { deg: 30, label: '30 (2-8 o clock)' },
  { deg: 60, label: '60 (1-7 o clock)' },
  { deg: 90, label: '90 (vertical, 12-6 o clock)' },
  { deg: 120, label: '120 (11-5 o clock)' },
  { deg: 150, label: '150 (10-4 o clock)' },
];

function drawFan(canvas) {
  const size = canvas.width;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, size, size);
  ctx.fillStyle = '#f4f6f8';
  ctx.fillRect(0, 0, size, size);
  const cx = size / 2, cy = size / 2, R = size / 2 - 8;
  ctx.strokeStyle = '#111';
  ctx.lineWidth = Math.max(2, size * 0.008);
  for (let a = 0; a < 180; a += 15) {
    const rad = (a * Math.PI) / 180;
    ctx.beginPath();
    ctx.moveTo(cx - Math.cos(rad) * R, cy - Math.sin(rad) * R);
    ctx.lineTo(cx + Math.cos(rad) * R, cy + Math.sin(rad) * R);
    ctx.stroke();
  }
  ctx.beginPath();
  ctx.arc(cx, cy, size * 0.03, 0, Math.PI * 2);
  ctx.fillStyle = '#f4f6f8';
  ctx.fill();
  ctx.strokeStyle = '#111';
  ctx.stroke();
}

function screenAstigmatism() {
  state.astigSelected = state.astigSelected ?? new Set();
  const size = Math.min(300, Math.floor((window.innerWidth || 360) * 0.8));
  const canvas = el('canvas', { width: String(size), height: String(size),
    role: 'img', 'aria-label': 'Astigmatism fan chart of radiating lines' });

  const toggles = AXIS_OPTIONS.map((opt) =>
    el('button', {
      'aria-pressed': String(state.astigSelected.has(opt.deg)),
      onClick: (e) => {
        if (state.astigSelected.has(opt.deg)) state.astigSelected.delete(opt.deg);
        else state.astigSelected.add(opt.deg);
        e.currentTarget.setAttribute('aria-pressed', String(state.astigSelected.has(opt.deg)));
      },
    }, opt.label));

  const finish = () => {
    state.results.astigmatism = astigmatismResult([...state.astigSelected]);
    goto('contrast');
  };

  const section = el('section', { class: 'panel' }, [
    el('h2', { text: '4. Astigmatism fan' }),
    el('p', { text:
      'Look at the centre of the fan (one eye at a time). If all lines look ' +
      'equally black and sharp, do not select anything. If some directions look ' +
      'darker, bolder, or sharper than others, toggle those directions below.' }),
    el('div', { class: 'canvas-frame' }, [canvas]),
    el('p', { class: 'hint', text: 'Select every direction that stands out (or none):' }),
    el('div', { class: 'axis-grid' }, toggles),
    el('div', { class: 'row' }, [
      el('button', { class: 'ghost', onClick: () => goto('acuity') }, 'Back'),
      el('span', { class: 'spacer' }),
      el('button', { class: 'primary', onClick: finish }, 'Finish astigmatism test'),
    ]),
  ]);

  queueMicrotask(() => drawFan(canvas));
  return section;
}

// ---------------------------------------------------------------------------
// Module: contrast sensitivity (Landolt C at decreasing contrast)
// ---------------------------------------------------------------------------
// The background the Landolt C is drawn on, as an sRGB code value.
//
// Raised from 128. Michelson contrast is defined on LUMINANCE, and this module
// used to compute it on gamma-encoded code values, which overstated sensitivity
// by a uniform factor of 2.16 (+0.334 logCS) across the whole ladder: the
// faintest step believed it was logCS 1.926 and was truly 1.592.
//
// Correcting the formula alone was not enough, because at background 128 the
// integer offsets step straight OVER the "typical" threshold of logCS 1.8 -
// offset 2 gives 1.769 and offset 1 gives 2.072, with nothing in between. A
// perfect run could not have reached "typical" at all, and the only rung above
// the threshold was a one-code-value ring most displays will not render
// faithfully. At a brighter background the same one-code step is a smaller
// RELATIVE luminance step, so the rungs land where they are needed: at 225 the
// two faintest are logCS 1.82 and 2.00, both real 2- and 3-code rings.
const CONTRAST_BG = 225;

// High -> low contrast. Re-derived at CONTRAST_BG so the TRUE luminance logCS
// values reproduce the ladder this test was always meant to present:
//   0.27  0.56  0.81  1.08  1.29  1.52  1.82  2.00
// which is, to two decimals, what the old ladder BELIEVED it was presenting.
// The band thresholds are therefore unchanged; only the stimulus now matches
// them.
const CONTRAST_OFFSETS = [95, 50, 29, 16, 10, 6, 3, 2];
// The same order every run, but following no rule. It used to turn a quarter
// turn each time, so anyone who noticed that on the first, easy rings could
// answer the invisible ones too and score "typical".
const GAP_ORDER = ['right', 'down', 'up', 'left', 'down', 'left', 'right', 'up'];

function michelson(offset) {
  // Michelson on LUMINANCE: (Lmax - Lmin) / (Lmax + Lmin), decoding both code
  // values through the sRGB EOTF first. Computing this on code values instead
  // is what overstated every reported contrast sensitivity.
  const bg = gammaDecode(CONTRAST_BG / 255);
  const ring = gammaDecode(Math.max(0, CONTRAST_BG - offset) / 255);
  return (bg - ring) / (bg + ring);
}

function buildContrastTrials() {
  return CONTRAST_OFFSETS.map((offset, i) => ({
    offset,
    contrast: michelson(offset),
    gap: GAP_ORDER[i],
  }));
}

function drawLandolt(canvas, offset, gapDir) {
  const size = canvas.width;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = `rgb(${CONTRAST_BG},${CONTRAST_BG},${CONTRAST_BG})`;
  ctx.fillRect(0, 0, size, size);
  const cx = size / 2, cy = size / 2;
  const outer = size * 0.32, inner = size * 0.18;
  const lum = Math.max(0, CONTRAST_BG - offset);
  ctx.fillStyle = `rgb(${lum},${lum},${lum})`;
  // Ring = outer disc minus inner disc minus a gap wedge.
  ctx.beginPath();
  ctx.arc(cx, cy, outer, 0, Math.PI * 2);
  ctx.arc(cx, cy, inner, 0, Math.PI * 2, true);
  ctx.fill('evenodd');
  // Punch the gap by painting background over a wedge.
  const dirAngle = { right: 0, down: Math.PI / 2, left: Math.PI, up: -Math.PI / 2 }[gapDir];
  const half = 0.32; // radians half-width of gap
  ctx.fillStyle = `rgb(${CONTRAST_BG},${CONTRAST_BG},${CONTRAST_BG})`;
  ctx.beginPath();
  ctx.moveTo(cx, cy);
  ctx.arc(cx, cy, outer + 2, dirAngle - half, dirAngle + half);
  ctx.closePath();
  ctx.fill();
}

function screenContrast() {
  state.contrastTrials = state.contrastTrials ?? buildContrastTrials();
  state.contrastIdx = state.contrastIdx ?? 0;
  state.contrastAnswers = state.contrastAnswers ?? [];
  const idx = state.contrastIdx;
  const trial = state.contrastTrials[idx];

  const size = Math.min(280, Math.floor((window.innerWidth || 360) * 0.75));
  const canvas = el('canvas', { width: String(size), height: String(size),
    role: 'img', 'aria-label': 'Contrast target: a ring with a gap' });

  const answer = (dir) => {
    const correct = dir === trial.gap;
    state.contrastAnswers[idx] = { contrast: trial.contrast, correct };
    if (idx + 1 < state.contrastTrials.length) {
      state.contrastIdx = idx + 1;
      render();
    } else {
      // Trials are already ordered high -> low contrast.
      state.results.contrast = contrastThreshold(state.contrastAnswers);
      goto('summary');
    }
  };

  const pad = el('div', { class: 'dpad' }, [
    el('button', { class: 'up', 'aria-label': 'gap points up', onClick: () => answer('up') }, '▲'),
    el('button', { class: 'left', 'aria-label': 'gap points left', onClick: () => answer('left') }, '◀'),
    el('button', { class: 'right', 'aria-label': 'gap points right', onClick: () => answer('right') }, '▶'),
    el('button', { class: 'down', 'aria-label': 'gap points down', onClick: () => answer('down') }, '▼'),
  ]);

  const section = el('section', { class: 'panel' }, [
    el('h2', { text: '5. Contrast sensitivity' }),
    el('p', { text:
      'A faint ring has a gap on one side. Pick the direction of the gap. The ring ' +
      'gets fainter each time. If you cannot tell, make your best guess.' }),
    el('div', { class: 'canvas-frame' }, [canvas]),
    el('div', { class: 'progress-mini', text: `Target ${idx + 1} of ${state.contrastTrials.length}` }),
    pad,
    el('div', { class: 'row' }, [
      el('button', { class: 'ghost', onClick: () => goto('astigmatism') }, 'Back'),
    ]),
  ]);

  queueMicrotask(() => drawLandolt(canvas, trial.offset, trial.gap));
  return section;
}

// ---------------------------------------------------------------------------
// Screen: summary
// ---------------------------------------------------------------------------
// The core calls the unflagged band 'typical'. Shown to a stranger, that word is
// a verdict on their eyesight, which a browser check cannot give.
function bandLabel(band) {
  return band === 'typical' ? 'nothing flagged' : band ?? 'n/a';
}

function bandBadge(band) {
  const good = band === 'typical';
  return el('span', { class: 'badge ' + (good ? 'good' : 'flag'), text: bandLabel(band) });
}

// ---------------------------------------------------------------------------
// Report download
// ---------------------------------------------------------------------------
// The report content comes entirely from the tested deterministic core; the UI
// injects the one impure input (the current time) as a parameter and hands the
// rendered bytes to a Blob. The file downloads straight from this tab —
// nothing is uploaded anywhere.
function downloadReport(format) {
  const report = buildReport(coreSession(), { generatedAt: new Date().toISOString() });
  const isJson = format === 'json';
  const content = isJson ? reportToJson(report) : reportToText(report);
  const blob = new Blob([content], { type: isJson ? 'application/json' : 'text/plain' });
  const url = URL.createObjectURL(blob);
  const a = el('a', { href: url, download: isJson ? 'visioncheckr-report.json' : 'visioncheckr-report.txt' });
  appRoot.append(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

// Render the core's whole-run reliability verdict. The judgement (band, issues,
// note) all comes from assessReliability; this only displays it. A partial or
// unreliable run is honestly presented as inconclusive, with the reasons.
function reliabilityPanel(rel) {
  const issues = rel.issues.map((issue) =>
    el('li', { text: `${issue.module}: ${issue.reason}` }));
  return el('div', {
    class: 'reliability ' + rel.band,
    role: 'note',
    'aria-label': 'Run reliability',
  }, [
    el('div', { class: 'row' }, [
      el('strong', { text: 'Run reliability' }),
      el('span', {
        class: 'badge ' + (rel.band === 'reliable' ? 'good' : 'flag'),
        text: rel.band,
      }),
    ]),
    rel.band === 'reliable' ? null : el('p', { class: 'reliability-verdict', text:
      rel.band === 'unreliable'
        ? 'Treat this whole run as inconclusive: the module results below should not be relied on.'
        : 'Treat the flagged checks below as inconclusive.' }),
    el('p', { text: rel.note }),
    issues.length ? el('ul', { class: 'reliability-issues' }, issues) : null,
  ]);
}

// Render the colour-vision tendency read-out from the core's
// classifyColorTendency. All judgement (tendency, confidence, per-type tallies,
// the not-a-diagnosis note) comes from the core; this only displays it, and an
// inconclusive read stays honestly inconclusive.
function tendencyLine(ln, ct) {
  const tendency = ct?.tendency ?? 'inconclusive';
  const clear = tendency === 'none';
  const perType = ct?.perType ?? {};
  const breakdown = ['protan', 'deutan', 'tritan']
    .map((t) => `${t} ${perType[t]?.missed ?? 0}/${perType[t]?.total ?? 0}`)
    .join(', ');
  const withConfidence = tendency.endsWith('-leaning') || tendency === 'mixed'
    ? ` Confidence: ${ct?.confidence ?? 'low'} - only a leaning, never a diagnosis.`
    : '';
  return el('div', { class: 'result-line tendency-line' + (clear ? '' : ' flag') }, [
    el('div', { class: 'row' }, [
      el('strong', { text: ln.module }), ' ',
      el('span', { class: 'badge tendency-badge ' + (clear ? 'good' : 'flag'), text: tendency }),
    ]),
    el('div', { text: ln.text }),
    el('div', { class: 'hint', text:
      `Confusion-line plates missed: ${breakdown}.${withConfidence}` }),
  ]);
}

function screenSummary() {
  state.results.reliability = assessReliability(coreSession());
  const s = summarize(coreSession());
  const savedCount = readSavedSessions().length;

  const lines = s.lines.filter((ln) => ln.module !== 'Reliability').map((ln) => {
    const r = state.results;
    // Handled first: 'Colour-vision tendency' also startsWith('Colour') and must
    // not inherit the colour tally's band.
    if (ln.module === 'Colour-vision tendency') return tendencyLine(ln, r.colorTendency);
    let band = 'n/a';
    if (ln.module.startsWith('Visual')) band = r.acuity?.band;
    else if (ln.module.startsWith('Colour')) band = r.color?.band;
    else if (ln.module.startsWith('Astig')) band = r.astigmatism?.band;
    else if (ln.module.startsWith('Contrast')) band = r.contrast?.band;
    const flagged = band && band !== 'typical';
    return el('div', { class: 'result-line' + (flagged ? ' flag' : '') }, [
      el('div', { class: 'row' }, [
        el('strong', { text: ln.module }), ' ', bandBadge(band),
      ]),
      el('div', { text: ln.text }),
    ]);
  });

  const detail = [];
  if (state.results.acuity?.readable) {
    detail.push(`Acuity estimate: ${state.results.acuity.snellen} (logMAR ${state.results.acuity.logMAR}).`);
  }
  if (state.results.color) {
    detail.push(`Colour plates read correctly: ${state.results.color.correct}/${state.results.color.total}.`);
  }
  if (state.results.contrast?.thresholdContrast != null) {
    detail.push(`Contrast threshold ~${state.results.contrast.thresholdPercent}% (log CS ${state.results.contrast.logCS}).`);
  }

  return el('section', { class: 'panel' }, [
    el('h2', { text: '6. Your summary (educational, not a diagnosis)' }),
    el('div', { class: 'headline', text: s.headline }),
    reliabilityPanel(state.results.reliability),
    ...lines,
    detail.length ? el('p', { class: 'hint', text: detail.join('  ') }) : null,
    el('div', { class: 'field download-block' }, [
      el('h3', { text: 'Download my report' }),
      el('div', { class: 'row' }, [
        el('button', { class: 'download-text', onClick: () => downloadReport('text') }, 'Download as text'),
        el('button', { class: 'download-json', onClick: () => downloadReport('json') }, 'Download as JSON'),
      ]),
      el('p', { class: 'hint', text:
        'The report is generated on your device and downloads straight from this ' +
        'tab. It embeds the educational disclaimer; nothing is uploaded.' }),
    ]),
    el('div', { class: 'field save-block' }, [
      el('h3', { text: 'Save and compare on this device' }),
      el('div', { class: 'row' }, [
        el('button', { class: 'save-session', onClick: saveCurrentSession }, 'Save this result'),
        state.justSaved ? el('span', { class: 'badge good save-confirm', text: 'saved' }) : null,
        state.justSaved === false ? el('span', { class: 'badge flag save-failed',
          text: 'not saved: this browser is blocking storage or it is full' }) : null,
        savedCount ? el('button', { class: 'ghost view-saved', onClick: openSaved },
          `View saved results (${savedCount})`) : null,
      ]),
      el('p', { class: 'hint', text: PRIVACY_NOTE }),
    ]),
    el('div', { class: 'disclaimer', role: 'note' }, [
      el('strong', { text: 'Important: ' }),
      s.recommendation + ' ' + s.disclaimer,
    ]),
    el('div', { class: 'row' }, [
      el('button', { class: 'ghost restart', onClick: restart }, 'Start over'),
      el('span', { class: 'spacer' }),
      el('button', { class: 'primary', onClick: () => window.print() }, 'Print / save my results'),
    ]),
  ]);
}

// ---------------------------------------------------------------------------
// Screen: saved results + comparison (local only)
// ---------------------------------------------------------------------------
function screenSaved() {
  const sessions = readSavedSessions();
  const newestIndex = sessions.length - 1;

  const items = sessions.map((sess, i) => {
    const bands = Object.entries(sess.modules)
      .map(([name, fields]) => `${name}: ${bandLabel(fields.band ?? fields.tendency)}`)
      .join('  ');
    const label = sess.label ?? `Saved run ${i + 1}`;
    return el('div', { class: 'saved-item' }, [
      el('div', { class: 'row' }, [
        el('strong', { text: label }),
        el('span', { class: 'progress-mini', text: sess.savedAt ?? 'time not recorded' }),
        i === newestIndex ? el('span', { class: 'badge good', text: 'most recent' }) : null,
      ]),
      el('div', { class: 'hint', text: bands }),
      el('div', { class: 'row' }, [
        i !== newestIndex ? el('button', {
          class: 'compare-session',
          'aria-label': `Compare ${label} with the most recent saved run`,
          onClick: () => { state.compareIndex = i; render(); },
        }, 'Compare with most recent') : null,
        el('button', {
          class: 'ghost delete-session',
          'aria-label': `Delete ${label}`,
          onClick: () => {
            sessions.splice(i, 1);
            writeSavedSessions(sessions);
            state.compareIndex = null;
            render();
          },
        }, 'Delete'),
      ]),
    ]);
  });

  // Comparison view: the selected earlier run against the most recent one. The
  // trend judgement comes entirely from the core's compareSessions.
  let comparison = null;
  if (
    state.compareIndex != null &&
    state.compareIndex !== newestIndex &&
    sessions[state.compareIndex] &&
    sessions.length >= 2
  ) {
    const prev = sessions[state.compareIndex];
    const cmp = compareSessions(prev, sessions[newestIndex]);
    comparison = el('div', { class: 'comparison', role: 'note', 'aria-label': 'Comparison of two saved runs' }, [
      el('h3', { text: `Comparison: ${prev.label ?? 'earlier run'} vs most recent` }),
      cmp.changes.length
        ? el('ul', { class: 'comparison-changes' }, cmp.changes.map((c) =>
            el('li', { class: 'change-' + c.direction,
              text: `${c.module}: ${c.from} -> ${c.to} (${c.direction})` })))
        : el('p', { text: 'These two runs had no comparable module bands.' }),
      el('p', { class: 'hint', text: cmp.note }),
    ]);
  }

  return el('section', { class: 'panel' }, [
    el('h2', { text: 'Saved results (this device only)' }),
    el('p', { class: 'hint', text: PRIVACY_NOTE }),
    sessions.length
      ? el('div', {}, items)
      : el('p', { class: 'saved-empty', text:
          'No saved results yet. Finish a run and save it from the summary screen.' }),
    comparison,
    el('div', { class: 'row' }, [
      el('button', { class: 'ghost saved-back', onClick: () => goto(state.savedFrom ?? 'intro') }, 'Back'),
      el('span', { class: 'spacer' }),
      sessions.length ? el('button', {
        class: 'ghost delete-all',
        onClick: () => {
          writeSavedSessions([]);
          state.compareIndex = null;
          render();
        },
      }, 'Delete all saved results') : null,
    ]),
  ]);
}

function restart() {
  state.step = 'intro';
  state.backToAcuity = false;
  state.results = {};
  state.colorIdx = 0;
  state.colorResponses = [];
  state.acuityLineIndex = undefined;
  state.astigSelected = new Set();
  state.contrastTrials = null;
  state.contrastIdx = 0;
  state.contrastAnswers = [];
  state.justSaved = null;
  state.compareIndex = null;
  render();
}

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------
// render() rebuilds the whole screen, which removes the focused control, and
// the browser then drops keyboard focus to <body>. After every plate, acuity
// pick or contrast answer a keyboard user had to Tab back in from the top of
// the page, and a screen reader was left on nothing. So when focus was in the
// app, a redraw of the same screen puts it back on the control in the same
// place (the answer box for the next plate, the row just picked, the direction
// just pressed), and a move to another screen puts it on that screen's
// heading, which also announces the new step. Focus the user left outside
// the app, or that was never set (the first render), is not taken.
const FOCUSABLE = 'button, input, [tabindex="0"]';
let renderedStep = null;

// A control's name as the app labels it, which is what a screen reader reads.
function controlName(node) {
  return node.getAttribute('aria-label') ?? node.textContent;
}

function restoreFocus(screen, { wasInApp, index, name, sameStep }) {
  if (!wasInApp) return;
  // The control in the same place, but only if it is the same control. When a
  // redraw removes the one that was pressed, another moves into its place:
  // after deleting the most recent saved run that was "Delete all saved
  // results", one Enter away from wiping every run.
  const control = sameStep && index >= 0 ? screen.querySelectorAll(FOCUSABLE)[index] : null;
  if (control && controlName(control) === name) {
    control.focus();
    return;
  }
  const heading = screen.querySelector('h2');
  if (!heading) return;
  heading.setAttribute('tabindex', '-1'); // focusable by script, not in the Tab order
  heading.focus({ preventScroll: true }); // goto() scrolls to the top itself
}

function render() {
  const active = document.activeElement;
  const wasInApp = Boolean(active) && active !== appRoot && appRoot.contains(active);
  const index = wasInApp ? [...appRoot.querySelectorAll(FOCUSABLE)].indexOf(active) : -1;
  const focus = {
    wasInApp,
    index,
    name: index >= 0 ? controlName(active) : null,
    sameStep: state.step === renderedStep,
  };
  updateStepper();
  appRoot.replaceChildren();
  let screen;
  switch (state.step) {
    case 'intro': screen = screenIntro(); break;
    case 'calibrate': screen = screenCalibrate(); break;
    case 'color': screen = screenColor(); break;
    case 'acuity': screen = screenAcuity(); break;
    case 'astigmatism': screen = screenAstigmatism(); break;
    case 'contrast': screen = screenContrast(); break;
    case 'summary': screen = screenSummary(); break;
    case 'saved': screen = screenSaved(); break;
    default: screen = screenIntro();
  }
  appRoot.append(screen);
  renderedStep = state.step;
  restoreFocus(screen, focus);
}

// Expose a tiny bit for manual/debug use without leaking internals.
window.VisionCheckR = { state, DISCLAIMER };

// A change of size on the distance test takes the chart away at once, and brings
// it back when it is undone; on the card screen it takes the tick away. A pinch
// only shows on the visual viewport. pageshow is a page that comes back from the
// history as it was left. Nothing announces a window dragged to another screen of
// the same scale, or a zoom of the text alone, so the page also looks twice a second.
function checkSize() {
  if (state.step === 'acuity' ? chartIsStale()
    : state.step === 'calibrate' && cardStillFits() !== shownFits) render();
}
window.addEventListener?.('resize', checkSize);
window.addEventListener?.('pageshow', checkSize);
window.visualViewport?.addEventListener('resize', checkSize);
window.setInterval?.(checkSize, 500);

render();
