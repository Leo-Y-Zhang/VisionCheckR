// tooling.test.mjs
// Baseline re-affirm: the pure scoring core imports cleanly and the canonical
// DISCLAIMER stays HONEST (educational / non-diagnostic). This is a cheap guard
// so a doc/wording drift that weakens the honesty framing fails the suite.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { DISCLAIMER } from '../scoring.mjs';

const read = (name) => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');

test('baseline: the scoring core is importable and DISCLAIMER is a non-empty string', () => {
  assert.equal(typeof DISCLAIMER, 'string');
  assert.ok(DISCLAIMER.length > 0);
});

test('honesty: the canonical DISCLAIMER stays educational and non-diagnostic', () => {
  const d = DISCLAIMER.toLowerCase();
  assert.ok(d.includes('not a medical device'), 'must disclaim medical-device status');
  assert.ok(d.includes('professional'), 'must point to a professional eye exam');
  assert.ok(
    d.includes('educational') || d.includes('screening'),
    'must frame results as educational / screening',
  );
});

// The disclaimer is only protective if a reader meets it BEFORE using the tool.
// These two guards pin its placement so a later layout or docs edit cannot quietly
// demote it to a footer, where someone could take a screening result for an exam.

test('placement: index.html shows the not-a-medical-device notice above the app, not in the footer', () => {
  const html = read('index.html');
  const mainAt = html.indexOf('<main');
  const footerAt = html.indexOf('<footer');
  assert.ok(mainAt > 0, 'index.html must have a <main> app region');

  const noticeAt = html.toLowerCase().indexOf('not a medical device');
  assert.ok(noticeAt > 0, 'index.html must carry the not-a-medical-device notice');
  assert.ok(
    noticeAt < mainAt,
    'the notice must appear before the interactive app, not after it',
  );
  if (footerAt > 0) {
    assert.ok(noticeAt < footerAt, 'the notice must not be buried in the footer');
  }

  const head = html.slice(0, noticeAt).toLowerCase();
  assert.ok(head.includes('<body'), 'the notice must be rendered body content, not only a meta tag');

  const notice = html.slice(noticeAt, noticeAt + 700).toLowerCase();
  assert.ok(
    notice.includes('optometrist') || notice.includes('ophthalmologist'),
    'the notice must point at a qualified professional',
  );
  assert.ok(
    notice.includes('cannot diagnose') || notice.includes('not a substitute'),
    'the notice must deny diagnostic power',
  );
});

// index.html loads app.js as a module script, and a browser fetches module
// scripts in CORS mode, which a file:// document with its opaque origin cannot
// satisfy. The README used to open with "double-click index.html", which renders
// the shell and leaves the app blank underneath. This is the cheap guard; the
// honest one needs a headless browser, and there are no dependencies here to run
// one.

test('runnability: while app.js is a module script, the Quickstart serves over HTTP', () => {
  const html = read('index.html');
  if (!/<script[^>]*type="module"/.test(html)) return; // bundled one day: no longer applies

  const readme = read('README.md');
  const start = readme.indexOf('## Quickstart');
  assert.ok(start > 0, 'README must have a Quickstart section');
  const section = readme.slice(start, readme.indexOf('\n## ', start + 3));

  const firstBlock = section.match(/```[a-z]*\n([\s\S]*?)```/);
  assert.ok(firstBlock, 'the Quickstart must show a command block');
  assert.match(
    firstBlock[1],
    /http\.server|npx serve|http-server/,
    'the first Quickstart command must start a static server, not open the file',
  );
  assert.doesNotMatch(
    section,
    /open `?index\.html`? in any modern browser/i,
    'the Quickstart must not tell the reader to open index.html directly',
  );
});

test('placement: the README carries the disclaimer in its first screenful', () => {
  const firstScreenful = read('README.md').split(/\r?\n/).slice(0, 25).join('\n').toLowerCase();
  assert.ok(
    firstScreenful.includes('not a medical device'),
    'README must disclaim medical-device status within the first 25 lines',
  );
  assert.ok(
    firstScreenful.includes('optometrist') || firstScreenful.includes('ophthalmologist'),
    'README must point at a qualified professional in the first 25 lines',
  );
});

// The page says "no network calls". The policy makes the browser refuse them; the
// scan is for what a policy does not cover, such as sending the page elsewhere.

test('privacy: the page has a policy that lets the browser load its own scripts and styles and nothing else', () => {
  const html = read('index.html');
  const policies = [...html.matchAll(/<meta http-equiv="Content-Security-Policy" content="(.*?)"/g)];
  assert.equal(policies.length, 1);
  assert.ok(policies[0].index < html.search(/<(link|script|style)/), 'the policy must stand before anything it rules');
  assert.deepEqual(policies[0][1].split('; '), [
    "default-src 'none'", "script-src 'self'", "style-src 'self'", "base-uri 'none'", "form-action 'none'",
  ]);
  assert.doesNotMatch(html, /\sstyle=/, 'the policy would drop an inline style');
});

test('privacy: nothing in the page or its scripts can make a request', () => {
  const request = /\b(fetch|XMLHttpRequest|sendBeacon|WebSocket|WebTransport|EventSource|RTCPeerConnection|Worker|Image|location)\b|\bimport\(|(https?:|wss?:|["'`(])\/\/\w/;
  for (const name of ['index.html', 'app.js', 'scoring.mjs', 'plates.mjs', 'styles.css']) {
    const found = read(name).split('\n').filter((line) => request.test(line));
    assert.deepEqual(found, [], name);
  }
});
