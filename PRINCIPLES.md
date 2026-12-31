# Principles
Checked: 2026-12-31

One page for the next person who changes this code, and for anyone asked to explain it.

## Product principles
- Four quick looks at your own eyesight in a browser: colour, distance, astigmatism, contrast. It is for learning. It
  finds no illness and does not replace an eye exam.
- The best possible result says what you read or saw. It never says that your eyes are normal, typical or healthy.
- With or without a flag, the summary sends you to a professional.
- A run that cannot be trusted is called partial or unreliable, with the reason beside it.
- Answers stay in the browser. No account, no upload, no counting of visitors. Saving a run is your choice, and you can
  delete it.
- Left out on purpose: one eye at a time, a glasses prescription, the name of a disease.

## Design principles
- Every verdict is made in one file without a page, a clock or chance, `scoring.mjs`. `app.js` draws and passes on.
- A wrong input is an error, not a guess: the functions that score, save and compare throw on it, `scoring.mjs`.
  `test/hostile.test.mjs` tries them.
- When a letter cannot be drawn at its true size, too small is allowed and too large is not. Too small can only make a
  result look worse than the eye is, `app.js` (`presentable`).
- The place and size of the dots on a colour plate are drawn before the digit is looked at, `plates.mjs`.
- Only listed fields are saved. A new field stays out until somebody adds it to the list, `serializeSession` in
  `scoring.mjs`.
- Text goes onto the page as text, never as HTML, `el` in `app.js`.

## Threat model
Worth protecting: a person who should see an optician and might not go after a good result here. Second: the results
themselves, which say something about a person's health. Harm needs no attacker, a wrong size or a kind sentence is
enough. Left out on purpose: a changed browser, and somebody who cheats in their own test.

| What could go wrong | What stops it | Proof |
| :-- | :-- | :-- |
| Somebody who should see an optician reads a good result as an all-clear and does not go | The best notes say what was read, not how the eyes are. The summary recommends an eye exam even when nothing is flagged | `test/wording.test.mjs::a summary with nothing flagged still recommends an eye test and calls nothing typical`, `test/wording.test.mjs::distance acuity, the result most like reassurance, says what it does not show` |
| The words "not a medical device" slip to the foot of the page and nobody reads them before the test | They must stand in the page above the test and name a professional | `test/tooling.test.mjs::placement: index.html shows the not-a-medical-device notice above the app, not in the footer` |
| A small line is drawn larger than it claims, so a weak eye "reads 20/20" | A line that the screen cannot draw small enough cannot be chosen | `test/app.smoke.test.mjs::acuity: a line the screen cannot draw at its true size is not offered as a result` |
| The page is zoomed after the card was matched, or the browser has a minimum font size, both likely with weak eyes, and every letter is larger than its line says | There is a chart only while the page has the size it had when the visitor ticked that the card fits; a zoom, a pinch, another screen or a page back from the history takes it away. Every line is measured as it is really drawn, and one that is over 5% too large cannot be chosen. An older Safari keeps the zoom out of `devicePixelRatio`; there the page is compared with its window, which was tested with a stub and not in that Safari. Not seen: a screen of another size put in the place of the first, with the same number of pixels, scale and position | `test/app.smoke.test.mjs::acuity: a card matched before a zoom is not a match, however the page is left`, `test/app.smoke.test.mjs::acuity: every other change of size after the match takes the chart away, and undoing it brings it back`, `test/app.smoke.test.mjs::acuity: a line may be drawn 4% larger than it says and not 6%` |
| Nobody matched a card at all, and the chart is drawn for a screen that the page only guessed | No tick, no chart. The distance test is left out and the run is not called reliable | `test/app.smoke.test.mjs::acuity: without a card there is no chart, and the distance test is left out, not passed` |
| The distance is counted twice, so the same eye gets another result at 6 m than at 1 m | The chart is drawn for the typed distance, and the verdict must be the same at 1, 3 and 6 m | `test/app.smoke.test.mjs::acuity: the same line gives the same verdict at 1 m and at 6 m` |
| A colour-blind visitor finds the digit by the size, place or brightness of the dots and is told that all plates were read | Two plates with one seed have the same dots whatever the digit, and figure and ground are equally bright to the viewer the plate is for | `test/plates.test.mjs::anti-leak: same seed and dotCount give identical geometry whatever the digit or kind`, `test/plates.test.mjs::anti-leak: every cone the probed viewer still has catches the same from figure and ground` |
| Saved runs on a shared computer tell the next person, or another page at the same web address, who had which result | Only bands, scores and calibration numbers are kept, under a made-up label such as "Run 1", with the time. The next person can still read them until they are deleted | `test/app.smoke.test.mjs::save this result: a PII-free whitelisted payload lands in localStorage with a visible no-identity note` |
| The card is set wrongly or the distance is typed wrongly, but both look possible: at half the typed distance every letter is twice as large to the eye, and the result is too good | The page cannot see either. The result, on the page, in print and in the report, says what the same line stands for from three quarters and from half of the typed distance, and with a box a tenth wider than the card. Only impossible numbers are refused (outside 1 to 30 pixels per mm and 0.2 to 6 m) | `test/app.smoke.test.mjs::acuity: the result says how much a wrong distance or a wrongly matched card would change it` |
| One weak eye hides behind a good one, because the distance test is read with both eyes open | The result, the printed page and the report say so, and to repeat the test with one eye covered, then with the other | `test/app.smoke.test.mjs::both eyes: the result, the text report and the JSON report say that one weak eye can hide` |
| A later change sends answers to a server while the page still says "no network calls" | A content security policy lets the browser load the page's own scripts and styles and nothing else, and no script may contain a way to make a request or to leave the page | `test/tooling.test.mjs::privacy: the page has a policy that lets the browser load its own scripts and styles and nothing else`, `test/tooling.test.mjs::privacy: nothing in the page or its scripts can make a request` |
