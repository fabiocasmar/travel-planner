import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { pathToFileURL } from 'node:url';

// Exercise the editor as a component, independently of navigation.
test('phone editor previews fixed moves, completion and undo without dropping visit notes', async t => {
  const result = await build({
    stdin: {
      resolveDir: process.cwd(),
      contents: `
        import { createTrip } from './src/domain/trips.mjs';
        import { upcomingVisits } from './src/domain/visits.mjs';
        import { visitForm, renderVisitTools, renderPending } from './src/ui/visits.mjs';
        import { button, el } from './src/ui/controls.mjs';
        const panel = el('main', null, 'panel');
        document.body.replaceChildren(panel);
        function display(trip, index = 0) {
          const day = trip.days[index];
          const save = (next, position = index) => display(next, position);
          panel.replaceChildren(el('h2', day.date), button('Add activity', () => visitForm(trip, day, save)));
          for (const visit of upcomingVisits(trip, day)) {
            panel.append(el('strong', visit.name), renderVisitTools(trip, day, visit, save));
          }
          panel.append(renderPending(trip, day, save));
        }
        display(createTrip({ title:'Trip', startDate:'2033-02-03', endDate:'2033-02-04', currency:'EUR' }));
      `,
    }, bundle: true, write: false,
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 780 }, hasTouch: true, offline: true });
  page.setDefaultTimeout(2400);
  await page.goto(pathToFileURL('README.md').href);
  await page.addStyleTag({ path: 'src/ui/styles.css' });
  await page.addScriptTag({ content: result.outputFiles[0].text });
  const click = name => page.getByRole('button', { name, exact: true }).tap();
  const fill = (name, value) => page.getByLabel(name, { exact: true }).fill(value);
  const fits = async () => assert.ok(await page.evaluate(() =>
    document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll('dialog[open]')]
      .every(dialog => dialog.scrollWidth <= dialog.clientWidth)));
  await click('Add activity');
  await fill('Activity name', 'Gallery');
  await fill('Local time', '10:00');
  await fill('Duration in minutes', '35');
  await fill('Note', 'Bring card');
  await page.getByLabel('Fixed time').check();
  await fits();
  await click('Save activity');
  await click('Edit activity');
  const warning = page.locator('#activity-warning');
  assert.equal(await warning.getAttribute('role'), 'status');
  assert.equal(await warning.evaluate(node => Boolean(node.closest('[hidden]'))), false);
  assert.equal(await warning.textContent(), '');
  await warning.evaluate(node => {
    window.warningUpdates = [];
    new MutationObserver(changes => {
      for (const change of changes) window.warningUpdates.push(change.type);
    }).observe(node.parentNode, { attributes: true, attributeFilter: ['hidden'], childList: true, subtree: true });
  });
  await fill('Local time', '10:30');
  await warning.waitFor();
  assert.deepEqual(await page.evaluate(() => window.warningUpdates), ['attributes', 'childList']);
  await page.getByLabel('Confirm change').check();
  await page.getByLabel('Note', { exact: true }).pressSequentially(' by train');
  assert.deepEqual(await page.evaluate(() => window.warningUpdates), ['attributes', 'childList']);
  assert.ok(!await page.getByLabel('Confirm change').isChecked());
  await fill('Local time', '10:00');
  assert.ok(await warning.isHidden());
  await click('Cancel');
  await click('Move');
  await page.getByLabel('Move to day').selectOption({ index: 1 });
  await page.getByText(/fixed activity/i).first().waitFor();
  await page.getByLabel('Confirm change').check();
  await click('Move activity');
  await page.getByRole('heading', { name: '2033-02-04' }).waitFor();
  await click('Done today');
  assert.match(await page.getByRole('dialog').innerText(), /2033-02-04.*10:00/);
  await fill('Actual date', '2033-02-03');
  await fill('Visit note', 'Loved it');
  await fits();
  await click('Confirm visit');
  await click('Undo last change');
  await click('Undo change');
  await fits();
  assert.match(await page.locator('main').innerText(), /Loved it/);
  assert.equal(await page.getByRole('button', { name: 'Done today' }).count(), 0);
});
