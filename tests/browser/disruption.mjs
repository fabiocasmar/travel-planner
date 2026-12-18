import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { chromium, webkit } from 'playwright-core';
import { buildClient } from '../../scripts/build.mjs';
import { configureRoute } from '../../src/domain/routes.mjs';
import { addExpense, addVisit, toBackup } from '../../src/domain/trips.mjs';
import { editVisit, postponeVisit } from '../../src/domain/visits.mjs';
import { gallery, now, longerWalks, transitWalks } from '../delay-fixture.mjs';
import { dayInZone, zones } from '../disruption-zones.mjs';
import { workspace } from '../client-fixture.mjs';

function evening(substitute) {
  const { trip, book, dayId, lookout, dinner, leg } = gallery();
  let plan = configureRoute(editVisit(trip, book, { time: '18:15' }), {
    stops: [{ visitId: book, latitude: 1, longitude: 2 }],
  });
  plan = addExpense(plan, dayId, { description: 'Water', amountMinor: 215 });
  if (substitute) {
    plan = addVisit(plan, dayId, { name: 'Workshop', durationMinutes: 10, timeZone: 'UTC', mode: 'walking', estimateMinor: 500 });
    const id = plan.days[0].visits.at(-1).visitId;
    if (substitute !== 'scheduled') plan = postponeVisit(plan, id);
    plan = configureRoute(plan, { stops: [{ visitId: id, alwaysOpen: true }],
      legs: [leg(lookout, id, 5), leg(id, dinner, substitute === 'missing' ? null : 5),
        ...(substitute === 'bridge' ? [leg(lookout, dinner, null), leg(null, dinner, null)] : [])] });
  }
  return { trip: plan, book };
}

async function openDay(t, engine, { substitute = false, example, schedule } = {}) {
  const { root, dist } = workspace(t);
  await buildClient(root);
  const { trip, book } = schedule ?? (example ? dayInZone(example) : evening(substitute));
  const browser = await engine.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ offline: engine === chromium, hasTouch: true, viewport: { width: 320, height: 730 },
    timezoneId: example?.zone === 'Asia/Tokyo' ? 'Pacific/Honolulu' : 'Asia/Tokyo' });
  const page = await context.newPage();
  await context.route('**/*', route => route.request().url().startsWith('file:') ? route.continue() : route.abort());
  const errors = [];
  page.on('request', request => { if (!request.url().startsWith('file:')) errors.push('network'); });
  page.on('pageerror', error => errors.push(error.name));
  page.setDefaultTimeout(4900);
  await page.clock.install({ time: new Date(example?.now ?? now) });
  await page.goto(pathToFileURL(join(dist, 'index.html')).href);
  await page.locator('#restore-file').setInputFiles({
    name: 'trip.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(toBackup(trip))),
  });
  const tap = async name => {
    await page.getByRole('button', { name, exact: true }).tap();
    if (['Compare options', 'Comparar opciones'].includes(name)) {
      await page.getByRole('button', { name, exact: true, disabled: false }).waitFor();
    }
  };
  const saved = async () => {
    const download = page.waitForEvent('download');
    await tap('Download backup');
    return JSON.parse(readFileSync(await (await download).path(), 'utf8')).trip;
  };
  const dialog = page.getByRole('dialog', { name: 'Replan this day' });
  const review = page.getByRole('dialog', { name: 'Review changes' });
  await page.locator('select[name=day]').waitFor();
  return { page, book, dialog, review, tap, saved, errors };
}

for (const engine of [chromium, webkit]) test(engine.name() + ' offline day replanning compares all causes, declines safely and approves and undoes one route', async t => {
  const { page, book, dialog, review, tap, saved, errors } = await openDay(t, engine);
  const initial = await saved();
  await tap('Replan this day');
  const cause = dialog.getByRole('combobox', { name: 'Disruption', exact: true });
  const minutes = dialog.getByLabel('Extra time (min)');
  assert.equal(await dialog.getByLabel('I see rain at this stop').isVisible(), false);
  assert.equal(await dialog.getByLabel('Affected stop').isVisible(), false);
  await minutes.fill('140');
  await tap('Compare options');
  await dialog.getByText(/No verified alternative/).waitFor();
  assert.equal(await dialog.getByRole('button', { name: /^Review option/ }).count(), 0);
  await minutes.fill('50');
  await tap('Compare options');
  await dialog.getByText(/Start at 18:10/).first().waitFor();
  assert.match(await dialog.innerText(), /Booking · Dinner/);
  assert.doesNotMatch(await dialog.innerText(), /Private table/);
  await cause.selectOption('fatigue');
  assert.equal(await dialog.getByRole('button', { name: /^Review option/ }).count(), 0);
  await tap('Compare options');
  await dialog.getByText(/Less walking/).first().waitFor();
  await cause.selectOption('cancel');
  const affected = dialog.getByLabel('Affected stop');
  assert.doesNotMatch(await affected.innerText(), /Gallery|Dinner/);
  await affected.selectOption(book);
  await tap('Compare options');
  assert.match(await dialog.innerText(), /No reservation is canceled/);
  await tap('Review option 1');
  assert.match(await review.innerText(), /Pending · Bookshop/);
  assert.match(await review.innerText(), /Booking · Dinner/);
  await tap('Decline');
  await review.waitFor({ state: 'detached' });
  await tap('Close');
  assert.deepEqual(await saved(), initial);
  await tap('Replan this day');
  await cause.selectOption('rain');
  await affected.selectOption(book);
  await tap('Compare options');
  await dialog.getByText(/Use a fresh rain forecast/).waitFor();
  await dialog.getByLabel('I see rain at this stop').check();
  await tap('Compare options');
  await dialog.getByText('Observed rain', { exact: true }).waitFor();
  assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth));
  await tap('Review option 1');
  assert.ok(await review.evaluate(node => node.scrollWidth <= node.clientWidth));
  await tap('Approve changes');
  await dialog.waitFor({ state: 'detached' });
  const approved = await saved();
  assert.deepEqual(approved.pendingVisits.map(row => row.visitId), [book]);
  assert.deepEqual(approved.days[0].visits.map(row => row.name), ['Gallery', 'Lookout', 'Dinner']);
  assert.deepEqual(approved.expenses, initial.expenses);
  assert.deepEqual(approved.reservations, initial.reservations);
  await tap('Undo approved change');
  await tap('Undo approval');
  await page.getByRole('button', { name: 'Undo approval' }).waitFor({ state: 'detached' });
  const restored = await saved();
  assert.deepEqual(restored.days, initial.days);
  assert.deepEqual(restored.expenses, initial.expenses);
  assert.deepEqual(restored.visitFacts, initial.visitFacts);
  await page.locator('#language').selectOption('es');
  await tap('Replanificar el día');
  await page.getByLabel('Imprevisto').selectOption('fatigue');
  await tap('Comparar opciones');
  await page.getByRole('button', { name: 'Revisar opción 1' }).waitFor();
  assert.deepEqual(errors, []);
});

test('an expired manual weather reading blocks approval even when the original route remains valid', async t => {
  const { page, book, dialog, review, tap, saved, errors } = await openDay(t, chromium);
  const initial = await saved();
  await page.getByText('Weather & clothing', { exact: true }).click();
  await tap('Add weather');
  for (const [name, value] of [['age', '5.98'], ['temperature', '11'], ['wind', '20'], ['rain', '80']]) {
    await page.locator('dialog input[name=' + name + ']').fill(value);
  }
  await tap('Save weather');
  await page.getByText('Fresh manual entry', { exact: true }).waitFor();
  await tap('Replan this day');
  await dialog.getByRole('combobox', { name: 'Disruption', exact: true }).selectOption('rain');
  await dialog.getByLabel('Affected stop').selectOption(book);
  await dialog.getByLabel('Extra time (min)').fill('30');
  await tap('Compare options');
  await dialog.getByText(/Manual weather · 80%/).waitFor();
  await tap('Review option 1');
  await review.waitFor();
  await page.clock.fastForward(2 * 60000);
  await tap('Approve changes');
  await review.getByText(/fresh rain forecast/).waitFor();
  await tap('Decline');
  await tap('Close');
  await page.locator('#language').selectOption('es');
  await tap('Replanificar el día');
  await page.locator('dialog select[name=reason]').selectOption('rain');
  await page.locator('dialog select[name=target]').selectOption(book);
  await tap('Comparar opciones');
  assert.match(await page.getByRole('dialog').innerText(), /pronóstico manual está desactualizado.*Tiempo y ropa/);
  await tap('Cerrar');
  await page.locator('#language').selectOption('en');
  assert.deepEqual(await saved(), initial);
  assert.deepEqual(errors, []);
});

for (const [engine, lang] of [[chromium, 'en'], [webkit, 'es']]) test('unavailable replacement explains the missing transfer without hiding skip options · ' + lang, async t => {
  const { page, tap, book, saved, errors } = await openDay(t, engine, { substitute: 'missing' });
  const before = await saved();
  const spanish = lang === 'es';
  if (spanish) await page.locator('#language').selectOption('es');
  await tap(spanish ? 'Replanificar el día' : 'Replan this day');
  const dialog = page.getByRole('dialog');
  await dialog.locator('select[name=reason]').selectOption('cancel');
  await dialog.locator('select[name=target]').selectOption(book);
  const replacement = dialog.locator('select[name=replacement]');
  await replacement.selectOption({ label: 'Workshop' });
  await tap(spanish ? 'Comparar opciones' : 'Compare options');
  const text = await dialog.innerText();
  assert.match(text, spanish ? /No se pudo verificar un horario para Workshop/ : /No verified time for Workshop/);
  assert.match(text, spanish ? /Indica el medio de transporte y los minutos hasta Dinner/ : /Enter the travel mode and minutes to Dinner/);
  assert.doesNotMatch(text, /No verified alternative|No hay alternativas verificadas|Private table/);
  await dialog.getByRole('button', { name: spanish ? 'Revisar opción 1' : 'Review option 1' }).waitFor();
  await replacement.selectOption('');
  await tap(spanish ? 'Comparar opciones' : 'Compare options');
  assert.doesNotMatch(await dialog.innerText(), /Enter the travel mode|Indica el medio de transporte/);
  await tap(spanish ? 'Cerrar' : 'Close');
  if (spanish) await page.locator('#language').selectOption('en');
  assert.deepEqual(await saved(), before);
  assert.deepEqual(errors, []);
});

for (const [engine, rest, reason] of [[chromium, 15, 'cancel'], [chromium, 90, 'cancel'], [webkit, 90, 'rain']]) {
  test('a Pending replacement with protected rest must fit before dinner · ' + reason + ' · ' + rest, async t => {
    const { page, book, tap, saved, errors, review } = await openDay(t, engine, { substitute: 'scheduled' });
    const workshop = (await saved()).days[0].visits.find(stop => stop.name === 'Workshop').visitId;
    const row = page.locator('li[data-visit-id="' + workshop + '"]');
    await row.getByRole('button', { name: 'Stop details' }).tap();
    await page.getByLabel('Protected rest after (min)').fill(String(rest));
    await tap('Save stop details');
    await row.getByText(new RegExp(rest + ' min rest')).waitFor();

    // The break protects a scheduled stop against being skipped.
    await tap('Replan this day');
    const dialog = page.getByRole('dialog', { name: /^(Replan this day|Replanificar el día)$/ });
    await dialog.locator('select[name=reason]').selectOption(reason);
    assert.doesNotMatch(await dialog.getByLabel('Affected stop').innerText(), /Workshop|Dinner|Gallery/);
    await tap('Close');
    await page.locator('button[aria-describedby="activity-' + workshop + '"]').filter({ hasText: 'Postpone' }).tap();
    await tap('Save for later');
    await page.getByRole('button', { name: 'Where else does it fit?' }).waitFor();
    const before = await saved();
    assert.deepEqual(before.pendingVisits.map(stop => stop.visitId), [workshop]);
    const rule = trip => trip.routeData.stops.find(stop => stop.visitId === workshop);
    assert.equal(rule(before).breakMinutes, rest);

    const spanish = reason === 'rain';
    if (spanish) await page.locator('#language').selectOption('es');
    await tap(spanish ? 'Replanificar el día' : 'Replan this day');
    await dialog.locator('select[name=reason]').selectOption(reason);
    await dialog.locator('select[name=target]').selectOption(book);
    if (spanish) await dialog.getByLabel('Está lloviendo en esta parada').check();
    const picker = dialog.getByLabel(spanish ? 'Sustitución desde Pendientes' : 'Replacement from Pending');
    assert.ok(await picker.isVisible(), 'A saved break hid the only Pending replacement');
    await picker.selectOption({ label: 'Workshop' });
    await tap(spanish ? 'Comparar opciones' : 'Compare options');
    assert.equal(await picker.inputValue(), workshop);
    if (rest === 90) {
      const text = await dialog.innerText();
      assert.match(text, spanish ? /Llegada tarde a Dinner/ : /Late for Dinner/);
      assert.doesNotMatch(text, /From Pending · Workshop|De Pendientes · Workshop/);
      await dialog.getByRole('button', { name: spanish ? 'Revisar opción 1' : 'Review option 1' }).waitFor();
      await tap(spanish ? 'Cerrar' : 'Close');
      if (spanish) await page.locator('#language').selectOption('en');
      assert.deepEqual(await saved(), before);
    } else {
      await tap('Review option 1');
      await review.getByText('From Pending · Workshop', { exact: true }).waitFor();
      assert.match(await review.innerText(), /15 min rest/);
      await tap('Approve changes');
      await dialog.waitFor({ state: 'detached' });
      const after = await saved();
      assert.deepEqual(after.days[0].visits.map(stop => stop.name), ['Gallery', 'Lookout', 'Workshop', 'Dinner']);
      assert.deepEqual(after.pendingVisits.map(stop => stop.visitId), [book]);
      assert.deepEqual(rule(after), rule(before));
      assert.deepEqual(after.reservations, before.reservations);
      assert.deepEqual(after.visitFacts, before.visitFacts);
      assert.deepEqual(after.expenses, before.expenses);
      await tap('Undo approved change');
      await tap('Undo approval');
      await page.getByRole('button', { name: 'Undo approval' }).waitFor({ state: 'detached' });
      const restored = await saved();
      assert.deepEqual(restored.pendingVisits, before.pendingVisits);
      assert.deepEqual(rule(restored), rule(before));
    }
    assert.deepEqual(errors, []);
  });
}

for (const substitute of ['direct', 'bridge']) test('a replacement from Pending preserves finished stops and undo · ' + substitute, async t => {
  const { page, book, dialog, review, tap, saved, errors } = await openDay(t, chromium, { substitute });
  const before = await saved();
  await tap('Replan this day');
  await dialog.getByRole('combobox', { name: 'Disruption', exact: true }).selectOption('cancel');
  await dialog.getByLabel('Affected stop').selectOption(book);
  await dialog.getByLabel('Replacement from Pending').selectOption({ label: 'Workshop' });
  await tap('Compare options');
  assert.match(await dialog.innerText(), /From Pending · Workshop/);
  assert.doesNotMatch(await dialog.innerText(), /No verified time for Workshop|Enter the travel mode and minutes to Dinner/);
  assert.match(await dialog.innerText(), /Day forecast.*→/);
  await tap('Review option 1');
  await review.getByText('From Pending · Workshop', { exact: true }).waitFor();
  await tap('Approve changes');
  await dialog.waitFor({ state: 'detached' });
  const after = await saved();
  assert.deepEqual(after.days[0].visits.map(row => row.name), ['Gallery', 'Lookout', 'Workshop', 'Dinner']);
  assert.deepEqual(after.days[1], before.days[1]);
  assert.deepEqual(after.expenses, before.expenses);
  assert.deepEqual(after.visitFacts, before.visitFacts);
  await tap('Undo approved change');
  await tap('Undo approval');
  await page.getByRole('button', { name: 'Undo approval' }).waitFor({ state: 'detached' });
  const rollback = await saved();
  assert.deepEqual(rollback.days, before.days);
  assert.deepEqual(rollback.pendingVisits, before.pendingVisits);
  assert.deepEqual(errors, []);
});

for (const example of zones.filter(row => row.zone !== 'UTC' && row.start !== '00:20')) {
  test('replanning follows the trip clock across device zones · ' + example.at, async t => {
    const engine = example.zone === 'Asia/Tokyo' || example.ambiguous === '01:15' ? webkit : chromium;
    const { dialog, review, tap, saved, errors } = await openDay(t, engine, { example });
    await tap('Replan this day');
    await dialog.getByRole('combobox', { name: 'Disruption', exact: true }).selectOption('cancel');
    await dialog.getByLabel('Replacement from Pending').selectOption({ label: 'Studio' });
    const local = dialog.getByLabel('Local time');
    const extra = dialog.getByLabel('Extra time (min)');
    await extra.fill('0');
    await local.fill('00:00');
    await tap('Compare options');
    await dialog.getByText(/departure time has passed/).waitFor();
    assert.equal(await dialog.getByRole('button', { name: /^Review option/ }).count(), 0);
    if (example.ambiguous) {
      await local.fill(example.ambiguous);
      await tap('Compare options');
      await dialog.getByText(/missing or repeated local time/).waitFor();
    }
    await local.fill(example.baseTime);
    await extra.fill(String(example.delayMinutes));
    await tap('Compare options');
    await dialog.getByText('From Pending · Studio', { exact: true }).waitFor();
    await tap('Review option 1');
    await review.getByText('Start at ' + example.start + ' · ' + example.zone, { exact: true }).waitFor();
    await tap('Approve changes');
    await dialog.waitFor({ state: 'detached' });
    const current = await saved();
    assert.equal(current.routeData.days[0].startTime, example.start);
    assert.deepEqual(current.days[0].visits.map(row => row.name), ['Studio', 'Dinner']);
    assert.deepEqual(errors, []);
  });
}

for (const configured of [true, false]) test('day replanning uses the current trip time and allows a careful review · saved start ' + configured, async t => {
  const sample = zones.find(item => item.zone === 'Asia/Tokyo' && item.start === '18:10');
  const example = { ...sample, baseTime: configured ? '17:00' : '', now: '2034-06-01T08:25:00Z' };
  const { page, dialog, review, tap, saved, errors } = await openDay(t, configured ? chromium : webkit, { example });
  await tap('Replan this day');
  assert.equal(await dialog.getByLabel('Local time').inputValue(), '17:25');
  await tap('Compare options');
  await dialog.getByText('Start at 17:45 · Asia/Tokyo', { exact: true }).waitFor();
  await tap('Review option 1');
  await review.waitFor();
  await page.clock.fastForward(125000);
  await tap('Approve changes');
  await dialog.waitFor({ state: 'detached' });
  const updated = await saved();
  assert.equal(updated.routeData.days[0].startTime, '17:45');
  assert.equal(updated.proposalReceipts.length, 1);
  assert.deepEqual(errors, []);
});

test('a second local tab postponing the affected stop clears observed rain and refreshes both choices', async t => {
  const { page, tap, book, dialog, review, errors, saved } = await openDay(t, chromium);
  const original = await saved();
  await tap('Replan this day');
  const cause = dialog.locator('select[name=reason]');
  const affected = dialog.getByLabel('Affected stop');
  await cause.selectOption('rain');
  await affected.selectOption(book);
  await dialog.getByLabel('I see rain at this stop').check();
  await tap('Compare options');
  await dialog.getByText('Observed rain', { exact: true }).waitFor();

  const other = await page.context().newPage();
  other.setDefaultTimeout(4900);
  await other.goto(page.url());
  await other.getByRole('button', { name: original.title, exact: true }).tap();
  await other.locator('button[aria-describedby="activity-' + book + '"]').filter({ hasText: 'Postpone' }).tap();
  await other.getByRole('button', { name: 'Save for later' }).tap();
  await other.getByRole('button', { name: 'Where else does it fit?' }).waitFor();
  await other.close();
  await tap('Compare options');
  await dialog.getByText(/Check the affected stop/).waitFor();
  assert.equal(await affected.inputValue(), '');
  assert.doesNotMatch(await affected.innerText(), /Bookshop/);
  assert.match(await dialog.getByLabel('Replacement from Pending').innerText(), /Bookshop/);
  assert.equal(await dialog.getByLabel('I see rain at this stop').isChecked(), false);
  assert.equal(await dialog.getByRole('button', { name: /^Review option/ }).count(), 0);
  await cause.selectOption('cancel');
  await affected.selectOption({ label: 'Lookout' });
  await tap('Compare options');
  await tap('Review option 1');
  await review.getByText(/Pending · Lookout/).waitFor();
  await tap('Approve changes');
  await dialog.waitFor({ state: 'detached' });
  const final = await saved();
  assert.deepEqual(final.pendingVisits.map(row => row.name).sort(), ['Bookshop', 'Lookout']);
  assert.deepEqual(final.expenses, original.expenses);
  assert.deepEqual(final.reservations, original.reservations);
  assert.deepEqual(errors, []);
});

test('Spanish rain guidance identifies a current manual override below the threshold', async t => {
  const { page, tap, book, errors } = await openDay(t, chromium);
  await page.getByText('Weather & clothing', { exact: true }).click();
  await tap('Add weather');
  for (const [name, value] of [['age', '0'], ['temperature', '11'], ['wind', '20'], ['rain', '5']]) {
    await page.locator('dialog input[name=' + name + ']').fill(value);
  }
  await tap('Save weather');
  await page.getByText('Fresh manual entry', { exact: true }).waitFor();
  await page.locator('#language').selectOption('es');
  await tap('Replanificar el día');
  await page.locator('dialog select[name=reason]').selectOption('rain');
  await page.locator('dialog select[name=target]').selectOption(book);
  await tap('Comparar opciones');
  const notice = page.getByRole('dialog').getByRole('alert');
  await notice.waitFor();
  assert.match(await notice.innerText(), /pronóstico manual.*40%.*Tiempo y ropa/);
  assert.deepEqual(errors, []);
});

for (const [engine, spanish] of [[chromium, false], [webkit, true]]) {
  test(engine.name() + ' identifies unknown walking times in comparison and review at 320px', async t => {
    const schedule = transitWalks({ original: spanish ? null : 5, direct: null });
    const { page, tap, book, saved, errors } = await openDay(t, engine, { schedule });
    const initial = await saved();
    if (spanish) await page.locator('#language').selectOption('es');
    await tap(spanish ? 'Replanificar el día' : 'Replan this day');
    const dialog = page.getByRole('dialog');
    const cause = dialog.getByLabel(spanish ? 'Imprevisto' : 'Disruption');
    const compare = () => tap(spanish ? 'Comparar opciones' : 'Compare options');
    const result = dialog.locator('[aria-live=polite]');
    await cause.selectOption('fatigue');
    await dialog.getByLabel(spanish ? 'Tiempo adicional (min)' : 'Extra time (min)').fill('0');
    await compare();
    assert.equal(await dialog.getByRole('button', { name: /^(Review option|Revisar opción)/ }).count(), 0);
    assert.match(await result.innerText(), spanish ? /minutos a pie/ : /walking minutes/);
    if (spanish) assert.match(await result.innerText(), /Se desconoce el tiempo a pie de la ruta original/);
    assert.doesNotMatch(await result.innerText(), /Choose Delay|Elige Retraso/);

    await cause.selectOption('cancel');
    await dialog.getByLabel(spanish ? 'Parada afectada' : 'Affected stop').selectOption(book);
    await compare();
    const unknown = spanish ? /Tiempo a pie desconocido/ : /Walking time unknown/;
    assert.match(await result.innerText(), unknown);
    assert.doesNotMatch(await result.innerText(), /(?:null|15|0) min (?:a pie|walking)/);
    assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth));
    await tap(spanish ? 'Revisar opción 1' : 'Review option 1');
    const review = page.getByRole('dialog', { name: spanish ? 'Revisar cambios' : 'Review changes' });
    assert.match(await review.innerText(), unknown);
    assert.ok(await review.evaluate(node => node.scrollWidth <= node.clientWidth));
    await tap(spanish ? 'Rechazar' : 'Decline');
    await review.waitFor({ state: 'detached' });
    await tap(spanish ? 'Cerrar' : 'Close');
    if (spanish) await page.locator('#language').selectOption('en');
    assert.deepEqual(await saved(), initial);
    assert.deepEqual(errors, []);
  });

  test(engine.name() + ' explains a fatigue comparison with only longer verified walks at 320px', async t => {
    const { page, tap, saved, errors } = await openDay(t, engine, { schedule: longerWalks(spanish ? null : 20) });
    const initial = await saved();
    if (spanish) await page.locator('#language').selectOption('es');
    await tap(spanish ? 'Replanificar el día' : 'Replan this day');
    const dialog = page.getByRole('dialog');
    const cause = dialog.getByLabel(spanish ? 'Imprevisto' : 'Disruption');
    const extra = dialog.getByLabel(spanish ? 'Tiempo adicional (min)' : 'Extra time (min)');
    const compare = () => tap(spanish ? 'Comparar opciones' : 'Compare options');
    const options = dialog.getByRole('button', { name: /^(Review option|Revisar opción)/ });
    const result = dialog.locator('[aria-live=polite]');
    await cause.selectOption('fatigue');
    await extra.fill('0');
    await compare();
    const text = await result.innerText();
    const hint = spanish ? /al menos 25 min a pie.*15 min en la ruta original.*Elige Retraso/ :
      /at least 20 min.*15 min on the original route.*Choose Delay/;
    assert.match(text, hint);
    assert.doesNotMatch(text, /No verified alternative|No hay alternativas verificadas|Private table/);
    assert.match(text, /(?:Booking|Reserva) · Dinner/);
    if (spanish) assert.match(text, /Indica el medio de transporte y los minutos hasta Dinner/);
    assert.equal(await options.count(), 0);
    assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth));

    await cause.selectOption('delay');
    assert.equal(await result.innerText(), '');
    await compare();
    assert.ok(await options.count() > 0);
    assert.doesNotMatch(await result.innerText(), hint);

    await cause.selectOption('fatigue');
    await extra.fill('85');
    await compare();
    const late = await result.innerText();
    assert.match(late, spanish ? /al menos 30 min a pie.*15 min en la ruta original/ : /at least 30 min.*15 min on the original route/);
    assert.match(late, spanish ? /Llegada tarde a Dinner/ : /Late for Dinner/);
    assert.equal(await options.count(), 0);

    await extra.fill('140');
    await compare();
    assert.match(await result.innerText(), spanish ? /No hay alternativas verificadas/ : /No verified alternative/);
    assert.doesNotMatch(await result.innerText(), /Choose Delay|Elige Retraso/);
    assert.equal(await options.count(), 0);
    await tap(spanish ? 'Cerrar' : 'Close');
    if (spanish) await page.locator('#language').selectOption('en');
    assert.deepEqual(await saved(), initial);
    assert.deepEqual(errors, []);
  });
}
