import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { buildClient } from '../../scripts/build.mjs';
import { toBackup } from '../../src/domain/trips.mjs';
import { workspace } from '../client-fixture.mjs';
import { pastTrip } from '../history-fixture.mjs';

async function setup(t, spanish) {
  const { root, dist } = workspace(t);
  await buildClient(root);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ offline: true, viewport: { width: 375, height: 812 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.name));
  page.on('request', request => { if (!request.url().startsWith('file:')) errors.push('Network request'); });
  t.after(() => assert.deepEqual(errors, []));
  page.setDefaultTimeout(4000);
  // The test clock also supplies the epoch for the undated route calendar.
  await page.clock.install({ time: new Date(0) });
  await page.goto(pathToFileURL(join(dist, 'index.html')).href);
  const click = name => page.getByRole('button', { name, exact: true }).click();
  const check = name => page.getByRole('checkbox', { name }).check();
  const source = pastTrip();
  if (spanish) source.days[0].visits[2].name = 'Old pier. Café · Save changes';
  await page.locator('#restore-file').setInputFiles({
    name: 'synthetic.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(toBackup(source))),
  });
  await click('My trips');
  await click('Save an idea');
  await page.getByLabel('Trip name').fill('Next break');
  await click('Save idea');
  const text = key => spanish ? spanish[key] : key;
  await page.getByRole('heading', { level: 1, name: 'Next break' }).waitFor();
  if (spanish) await page.locator('#language').selectOption('es');
  await click(text('Plan from a brief'));
  await page.getByLabel(text('Trip brief'), { exact: true }).fill('Two days in Bay');
  const dialog = page.getByRole('dialog', { name: text('Plan from a brief') });
  const result = dialog.locator('[aria-live=polite]');
  async function choose() {
    await click('Choose past trips');
    await check(/Canary source/);
    await check(/Typical walking/);
    await check(/Daily spending/);
  }
  return { page, click, check, result, dialog, choose };
}

test('history starts off, shares only selected fields and stops influencing drafts after revocation', async t => {
  const { page, click, check, result, dialog, choose } = await setup(t);
  assert.doesNotMatch(await dialog.innerText(), /Canary|Old pier|gallery/);
  await click('Suggest a plan');
  const first = await result.innerText();
  assert.doesNotMatch(first, /Canary|Old pier|art gallery|Public transit/);
  await choose();
  await click('Preview history');
  const summary = dialog.locator('pre');
  assert.match(await summary.innerText(), /EUR 100 to under 200/);
  assert.doesNotMatch(await summary.innerText(), /Canary|Old pier|Bay|12345|Private|gallery/);
  await click('Use this summary');
  await check(/Use transit/);
  await click('Revise plan');
  await result.getByText(/Public transit/).first().waitFor();
  assert.match(await result.innerText(), /Public transit/);
  await click('Review in planner');
  await click('Decline');
  await click('Revoke history access');
  assert.equal(await result.innerText(), '');
  await click('Revise plan');
  assert.equal(await result.innerText(), first);
  await choose();
  await check(/Unvisited place names/);
  await check(/Activity types/);
  await click('Preview history');
  await click('Use this summary');
  await check(/Add Old pier/);
  await check(/art outing/);
  await click('Revise plan');
  await result.getByText(/Old pier/).first().waitFor();
  assert.match(await result.innerText(), /Old pier/);
  assert.match(await result.innerText(), /art gallery/);
  assert.doesNotMatch(await result.innerText(), /Private garden|Canary|Public transit|undefined/);
  assert.ok(await dialog.evaluate(d => d.scrollWidth <= d.clientWidth));
  await click('Review in planner');
  await click('Approve changes');
  await dialog.waitFor({ state: 'detached' });
  await page.reload();
  await click('Next break');
  await page.getByText('Old pier', { exact: true }).first().waitFor();
  assert.doesNotMatch(await page.locator('#workspace').innerText(), /Canary|Private garden/);
  await click('Plan from a brief');
  assert.doesNotMatch(await dialog.innerText(), /Canary|Old pier|art gallery/);
});

test('history expiry during a review blocks approval and keeps manual planning available', async t => {
  const { page, click, check, dialog, choose } = await setup(t);
  await choose();
  await click('Preview history');
  await click('Use this summary');
  await check(/Use transit/);
  await click('Suggest a plan');
  await click('Review in planner');
  await page.getByRole('dialog', { name: 'Review changes' }).waitFor();
  await page.clock.fastForward(11 * 60 * 1000);
  await click('Approve changes');
  await page.getByRole('dialog', { name: 'Review changes' }).getByRole('alert').waitFor();
  await click('Decline');
  assert.match(await dialog.innerText(), /expired/);
  await click('Close');
  assert.equal(await page.locator('select[name=day]').count(), 0);
  await click('Edit trip');
  await page.getByLabel('Trip name').fill('Still editable');
  await click('Save changes');
  await page.getByRole('heading', { name: 'Still editable' }).waitFor();
});

test('Spanish brief assumptions translate each accepted history label and reason while retaining names', async t => {
  const { planner } = await import('../../src/i18n/planner.mjs');
  const { click, check, result, dialog } = await setup(t, planner);
  await click(planner['Choose past trips']);
  await check(/Canary source/);
  for (const key of ['Typical walking time between confirmed visits', 'Daily spending ranges by currency',
    'Unvisited place names and cities', 'Activity types from confirmed visits']) await check(planner[key]);
  await click(planner['Preview history']);
  await click(planner['Use this summary']);
  const labels = [planner['Use transit for shorter walks'], planner['Check daily costs before choosing paid activities'],
    planner['Include a {0} outing'].replace('{0}', planner.art), planner['Add '] + 'Old pier. Café · Save changes'];
  for (const label of labels) await check(label);
  await click(planner['Suggest a plan']);
  await result.getByText(planner.Assumptions, { exact: true }).waitFor();
  const text = await result.innerText();
  for (const part of [...labels, planner['Typical estimated walking between confirmed visits was '],
    planner['under 10 minutes'], planner['Net daily spending on days with recorded costs fell in the range '],
    planner['The most frequent recognized theme among confirmed activities was '],
    planner['This place was left unvisited. Add a new flexible stop on day one.']]) assert.ok(text.includes(part), part);
  assert.doesNotMatch(text, /Use transit|Typical estimated walking|Net daily spending|Include an art outing|This place was left|Private garden|Canary/);
  await click(planner['Review in planner']);
  await click(planner.Decline);
  await click(planner['Revoke history access']);
  assert.equal(await result.innerText(), '');
  assert.doesNotMatch(await dialog.innerText(), /Old pier/);
});
