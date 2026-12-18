import assert from 'node:assert/strict';
import test from 'node:test';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, webkit } from 'playwright-core';
import { buildClient } from '../../scripts/build.mjs';
import { focused } from '../accessibility.mjs';
import { domain } from '../../src/i18n/domain.mjs';
import { planner } from '../../src/i18n/planner.mjs';
import { exportHeader } from '../import-calendar-fixture.mjs';
import { workspace } from '../client-fixture.mjs';
import { createTrip, addVisit, toBackup } from '../../src/domain/trips.mjs';

async function fileFixture(t, engine, schedule = [[0, 'Ridge', '11:00', 'UTC'], [1, 'Harbor', '11:00', 'UTC']],
  startDate = '2031-04-18', endDate = '2031-04-19') {
  const { root, dist } = workspace(t);
  await buildClient(root);
  const browser = await engine.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 820 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => { if (!request.url().startsWith('file:')) errors.push(request.method()); });
  await page.route('**/*', route => route.request().url().startsWith('file:') ? route.continue() : route.abort());
  page.setDefaultTimeout(3500);
  await page.goto(pathToFileURL(join(dist, 'index.html')).href);
  let trip = createTrip({ title: 'Summit', startDate, endDate,
    participants: ['River'], currency: 'USD' });
  for (const [offset, name, time, timeZone] of schedule) {
    trip = addVisit(trip, trip.days[offset].dayId, { name, time, timeZone });
  }
  const button = name => page.getByRole('button', { name, exact: true });
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button('Restore backup').click()]);
  await chooser.setFiles({ name: 'plan.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(toBackup(trip))) });
  const record = ['Activity: Ridge', 'Time: 11:00', 'Date: 2031-04-18', 'Time zone: UTC', 'Guests: River',
    'Currency: USD', 'Total: 47.50', 'Deposit: 10', 'Penalty: 4', 'Cancel by: 2031-04-16 17:00',
    'Other: PRIVATE-NOTES'].join('\n');
  const batch = record + '\n---\n' + record.replace('Ridge', 'Harbor').replace('04-18', '04-19');
  const dialog = page.getByRole('dialog');
  const read = async value => {
    await button('Import reservations').click();
    await page.getByLabel('Booking file').setInputFiles({ name: 'trips.txt', mimeType: 'text/plain', buffer: Buffer.from(value) });
    await button('Read file').click();
  };
  const open = () => page.getByText('Reservations', { exact: true }).click();
  return { page, button, dialog, read, batch, open, errors };
}

for (const engine of [chromium, webkit]) test(engine.name() + ' reviews booking files locally and saves only approved rows', async t => {
  const { page, button, dialog, read, batch, open, errors } = await fileFixture(t, engine);
  await open();
  await read(batch + '\n<script>');
  await dialog.getByRole('alert').filter({ hasText: /active content/ }).waitFor();
  await button('Cancel').click();
  await read(batch);
  const first = page.getByLabel('Include entry 1');
  const second = page.getByLabel('Include entry 2');
  assert.equal(await first.isChecked(), false);
  assert.equal(await second.isChecked(), false);
  assert.doesNotMatch(await dialog.innerText(), /PRIVATE-NOTES/);
  await first.check();
  await button('Cancel').click();
  assert.equal(await button('Edit reservation').count(), 0);
  await read(batch);
  await first.check();
  await button('Review selection').click();
  assert.match(await dialog.innerText(), /47\.50/);
  const submit = button('Save selected reservations');
  assert.ok(await submit.isDisabled());
  const verified = page.getByRole('checkbox', { name: /I verified the date/ });
  await verified.check();
  assert.ok(await submit.isEnabled());
  await dialog.getByLabel('Total cost', { exact: true }).first().fill('48.50');
  assert.ok(await submit.isDisabled());
  await button('Review selection').click();
  await verified.check();
  assert.ok((await dialog.evaluate(node => node.scrollWidth <= node.clientWidth)));
  await submit.click();
  await dialog.waitFor({ state: 'hidden' });
  await focused(page.locator('#trip-bookings summary'));
  await page.reload();
  if (await button('Summit').isVisible()) await button('Summit').click();
  await open();
  await button('Edit reservation').waitFor();
  assert.equal(await button('Edit reservation').count(), 1);
  assert.match(await page.locator('body').innerText(), /48\.50/);
  await read(batch);
  await dialog.getByText(/Already reserved/).waitFor();
  assert.ok(await first.isDisabled());
  assert.ok(await second.isEnabled());
  assert.equal(await second.isChecked(), false);
  await button('Cancel').click();
  assert.deepEqual(errors, []);
});

for (const [engine, language, timezoneId] of [[chromium, 'es', 'Pacific/Auckland'], [webkit, 'en', 'Pacific/Honolulu']]) {
  test(engine.name() + ' requires a local visit choice across midnight, then rechecks the saved instant · ' + language, async t => {
    const text = key => language === 'es' ? planner[key] : key;
    const day = n => language === 'es' ? n + '/04/2031' : '2031-04-' + n;
    const { root, dist } = workspace(t);
    await buildClient(root);
    const browser = await engine.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 320, height: 720 }, hasTouch: true, timezoneId });
    await page.route('**/*', route => route.request().url().startsWith('file:') ? route.continue() : route.abort());
    const errors = [];
    page.on('pageerror', error => errors.push(error.name));
    page.on('request', req => { if (!req.url().startsWith('file:')) errors.push('Unexpected request'); });
    page.setDefaultTimeout(5000);
    await page.goto(pathToFileURL(join(dist, 'index.html')).href);
    let trip = createTrip({ title: 'Summer', startDate: '2031-04-18', endDate: '2031-04-19',
      participants: ['River'], currency: 'USD' });
    for (const [index, time, timeZone] of [[0, '18:30', 'America/New_York'], [1, '00:30', 'Europe/Madrid']]) {
      trip = addVisit(trip, trip.days[index].dayId, { name: 'Café, North', time, timeZone });
    }
    await page.locator('#restore-file').setInputFiles({
      name: 'plan.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(toBackup(trip))),
    });
    await page.getByRole('heading', { name: 'Summer', level: 1 }).waitFor();
    await page.locator('#language').selectOption(language);
    const button = key => page.getByRole('button', { name: text(key), exact: true });
    const open = async () => {
      await page.getByText(text('Reservations'), { exact: true }).click();
      await button('Import reservations').tap();
    };
    const read = async buffer => {
      await page.getByLabel(text('Booking file')).setInputFiles({ name: 'sample.ics', mimeType: 'text/calendar', buffer });
      await button('Read file').tap();
    };
    const event = ['BEGIN:VEVENT', 'SUMMARY:Café\\, North', 'DTSTART:20310418T223000Z',
      'DESCRIPTION:Total: USD 12.50\\nDeposit: USD 0\\nPenalty: USD 0\\nGuests: River\\nCancel by: 2031-04-17 22:15Z',
      'END:VEVENT'];
    const bytes = Buffer.from(['BEGIN:VCALENDAR', 'VERSION:2.0', ...event, ...event, 'END:VCALENDAR'].join('\r\n'));
    const cut = bytes.indexOf('é') + 1;
    const folded = Buffer.concat([bytes.subarray(0, cut), Buffer.from('\r\n '), bytes.subarray(cut)]);
    await open();
    await read(Buffer.from(bytes.toString().replace('Café', 'Café\\nGuests: River')));
    const invalid = text('Use a plain UTF-8 text or iCalendar file with up to 20 confirmed visits and no active content.');
    assert.equal(await page.getByRole('dialog').getByRole('alert').innerText(), invalid);
    assert.equal(await page.getByLabel(text('Booking file')).inputValue(), '');
    await read(folded);
    const dialog = page.getByRole('dialog', { name: text('Review reservations') });
    const include = n => dialog.getByLabel(text('Include entry {0}').replace('{0}', n));
    await dialog.waitFor();
    assert.ok(await include(1).isEnabled());
    assert.ok(!await include(1).isChecked() && await include(2).isDisabled());
    await include(1).check();
    const picker = dialog.getByRole('combobox', { name: text('Activity') });
    assert.equal(await picker.inputValue(), '');
    const options = await picker.locator('option').allTextContents();
    assert.equal(options.length, 3);
    for (const [i, date, zone] of [[1, day(18), 'America/New_York'], [2, day(19), 'Europe/Madrid']]) {
      for (const part of ['Café, North', date, zone]) assert.ok(options[i].includes(part), part);
    }
    const submit = button('Save selected reservations');
    const review = button('Review selection');
    await review.tap();
    assert.ok(await submit.isDisabled());
    const verified = dialog.locator('[name=verified]');
    await picker.selectOption(trip.days[0].visits[0].visitId);
    await review.tap();
    const status = dialog.getByRole('status');
    assert.ok((await status.innerText()).includes(day(18) + ' · 18:30 · America/New_York'));
    assert.ok((await status.innerText()).includes(day(17) + ' 18:15 America/New_York'));
    await verified.check();
    assert.ok(await submit.isEnabled());
    await picker.selectOption(trip.days[1].visits[0].visitId);
    assert.ok(!(await verified.isChecked()) && await submit.isDisabled());
    await review.tap();
    assert.ok((await status.innerText()).includes(day(19) + ' · 00:30 · Europe/Madrid'));
    assert.ok((await status.innerText()).includes(day(18) + ' 00:15 Europe/Madrid'));
    assert.ok((await status.innerText()).includes(language === 'es' ? '12,50' : '12.50'));
    assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth));
    const savedInNewYork = engine === chromium;
    if (savedInNewYork) {
      await picker.selectOption(trip.days[0].visits[0].visitId);
      await review.tap();
      assert.ok((await status.innerText()).includes(day(18) + ' · 18:30 · America/New_York'));
    }
    await verified.check();
    await submit.tap();
    await dialog.waitFor({ state: 'hidden' });
    await page.reload();
    await page.getByRole('button', { name: 'Summer', exact: true }).click();
    await open();
    await read(folded);
    assert.ok(await include(1).isDisabled() && await include(2).isDisabled());
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    await button('Import reservations').tap();
    const alternate = bytes.toString().replaceAll('DTSTART:20310418T223000Z', savedInNewYork
      ? 'DTSTART;TZID=Europe/Madrid:20310419T003000' : 'DTSTART;TZID=America/New_York:20310418T183000')
      .replaceAll('2031-04-17 22:15Z', savedInNewYork ? '2031-04-18 00:15' : '2031-04-17 18:15');
    await read(Buffer.from(alternate));
    await dialog.waitFor();
    assert.ok(await include(1).isDisabled() && await include(2).isDisabled());
    assert.equal(await dialog.getByText(text('Already reserved or repeated in this file.'), { exact: true }).count(), 2);
    assert.deepEqual(errors, []);
  });
}

for (const engine of [chromium, webkit]) {
  test(engine.name() + ' restores the original import button after Cancel and Escape', async t => {
    const { page, button, dialog, read, batch, open, errors } = await fileFixture(t, engine);
    await open();
    const opener = button('Import reservations');
    for (const cancel of [true, false]) {
      await read(batch);
      await dialog.getByLabel('Include entry 1').check();
      if (cancel) await button('Cancel').click();
      else await page.keyboard.press('Escape');
      await focused(opener);
      assert.ok(await opener.evaluate(button => {
        const rect = button.getBoundingClientRect();
        return rect.top >= 0 && rect.bottom <= innerHeight;
      }));
      assert.equal(await button('Edit reservation').count(), 0);
    }
    assert.deepEqual(errors, []);
  });

  test(engine.name() + ' keeps Save disabled until a changed selection is reviewed and verified again', async t => {
    const { button, dialog, read, batch, open, errors } = await fileFixture(t, engine);
    await open();
    await read(batch);
    await dialog.getByLabel('Include entry 1').check();
    const review = button('Review selection');
    const verified = dialog.locator('[name=verified]');
    const submit = button('Save selected reservations');
    await review.click();
    await verified.check();
    // Simulate a changed value that did not dispatch an input event.
    await dialog.locator('[name=entry-0-total]').evaluate(node => { node.value = '48.50'; });
    await submit.click();
    const warning = dialog.getByRole('alert');
    await focused(warning);
    assert.equal(await warning.innerText(), 'Review your selection again.');
    assert.ok(await verified.isDisabled() && !(await verified.isChecked()));
    assert.ok(await submit.isDisabled());
    assert.equal(await button('Edit reservation').count(), 0);
    await review.click();
    assert.ok(await warning.isHidden());
    assert.match(await dialog.getByRole('status').innerText(), /48\.50/);
    assert.ok(await submit.isDisabled());
    await verified.check();
    assert.ok(await submit.isEnabled());
    await submit.click();
    await dialog.waitFor({ state: 'hidden' });
    assert.deepEqual(errors, []);
  });
}

test('Spanish file errors identify empty entries, large entries and hidden cancellations', async t => {
  const { page, button, dialog, batch, errors } = await fileFixture(t, chromium);
  await page.locator('#language').selectOption('es');
  await page.getByText(planner.Reservations, { exact: true }).click();
  await button(planner['Import reservations']).click();
  for (const [value, message] of [
    [batch + '\n---\n', 'Remove empty entries and place --- only between reservations.'],
    [batch + '\nNotes: ' + 'x'.repeat(16384), 'Keep each reservation in the file to 16,384 characters or fewer.'],
    [batch.replace('Guests: River', 'Guests: River\u2028Status: Cancelled'),
      'Use a plain UTF-8 text or iCalendar file with up to 20 confirmed visits and no active content.'],
  ]) {
    const file = dialog.getByLabel(planner['Booking file']);
    await file.setInputFiles({ name: 'batch.txt', mimeType: 'text/plain', buffer: Buffer.from(value) });
    await button(planner['Read file']).click();
    await focused(dialog.getByRole('alert'));
    assert.equal(await dialog.getByRole('alert').innerText(), planner[message]);
    assert.equal(await file.inputValue(), '');
    assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth));
  }
  assert.deepEqual(errors, []);
});

for (const [engine, language] of [[chromium, 'es'], [webkit, 'en']]) {
  test(engine.name() + ' offers only safe zones and requires an explicit activity for an unmatched title · ' + language, async t => {
    const text = key => language === 'es' ? planner[key] ?? domain[key] : key;
    const { page, button, dialog, errors } = await fileFixture(t, engine, [
      [0, 'Brunch', '11:00', 'America/New_York'], [0, 'Tower', '06:30', 'Europe/Madrid'],
    ], '2030-11-03', '2030-11-03');
    await page.locator('#language').selectOption(language);
    await page.getByText(text('Reservations'), { exact: true }).click();
    await button(text('Import reservations')).click();
    const read = async label => {
      const data = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', 'SUMMARY:' + label, 'DTSTART:20301103T053000Z',
        'DESCRIPTION:Guests: River\\nTotal: USD 5\\nDeposit: USD 0\\nPenalty: USD 0\\nCancel by: 2030-11-03 04:30Z',
        'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
      await dialog.getByLabel(text('Booking file')).setInputFiles({ name: 'visits.ics', mimeType: 'text/calendar',
        buffer: Buffer.from(data) });
      await button(text('Read file')).click();
    };
    await read('Brunch');
    await focused(dialog.getByRole('alert'));
    assert.equal(await dialog.getByRole('alert').innerText(),
      text('Check the date, local time, time zone and cancellation deadline. Ambiguous times cannot be imported.'));
    await read('Tower tickets');
    await dialog.locator('[name=entry-0-selected]').check();
    const picker = dialog.getByRole('combobox', { name: text('Activity') });
    assert.deepEqual(await picker.locator('option').allTextContents(), [text('Choose an activity'), 'Tower']);
    assert.equal(await picker.inputValue(), '');
    const review = button(text('Review selection'));
    const submit = button(text('Save selected reservations'));
    await review.click();
    assert.ok(await submit.isDisabled());
    await picker.selectOption({ label: 'Tower' });
    await review.click();
    const date = language === 'es' ? '03/11/2030' : '2030-11-03';
    const status = await dialog.getByRole('status').innerText();
    assert.ok(status.includes('Tower · ' + date + ' · 06:30 · Europe/Madrid'));
    assert.ok(status.includes(date + ' 05:30 Europe/Madrid'));
    assert.ok(await submit.isDisabled());
    await dialog.locator('[name=verified]').check();
    await submit.click();
    await focused(page.locator('#trip-bookings summary'));
    await page.getByText(text('Reservations'), { exact: true }).click();
    assert.equal(await button(text('Edit reservation')).count(), 1);
    assert.deepEqual(errors, []);
  });

  test(engine.name() + ' previews a named-zone calendar and UTC text on the activities’ local days · ' + language, async t => {
    const text = key => language === 'es' ? planner[key] : key;
    const { page, button, dialog, errors } = await fileFixture(t, engine, [
      [0, 'Morning', '09:00', 'America/New_York'], [0, 'Night', '22:45', ''], [1, 'Show', '00:30', 'Europe/Madrid'],
    ]);
    await page.locator('#language').selectOption(language);
    await page.getByText(text('Reservations'), { exact: true }).click();
    const calendar = ['BEGIN:VCALENDAR', 'VERSION:2.0', ...exportHeader, 'BEGIN:VEVENT',
      'SUMMARY;LANGUAGE=en:Show', 'UID:sample-ticket', 'DTSTAMP:20300101T100000Z',
      'DTSTART;TZID="America/New_York":20310418T183000', 'DURATION:PT45M',
      'DESCRIPTION:Guests: River\\nTotal: USD 5\\nDeposit: USD 0\\nPenalty: USD 0\\nCancel by: 2031-04-17 18:15',
      'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
    const plain = ['Activity: Night', 'Date: 2031-04-19', 'Time: 02:45', 'Time zone: UTC', 'Guests: River',
      'Total: USD 8', 'Deposit: USD 0', 'Penalty: USD 0', 'Cancel by: 2031-04-19 01:45'].join('\n');
    const date = day => language === 'es' ? day + '/04/2031' : '2031-04-' + day;
    for (const [name, value, activity, day, time, zone, deadline] of [
      ['show.ics', calendar, 'Show', 19, '00:30', 'Europe/Madrid', '00:15'],
      ['night.txt', plain, 'Night', 18, '22:45', 'America/New_York', '21:45'],
    ]) {
      await button(text('Import reservations')).click();
      if (name.endsWith('.ics')) {
        await dialog.getByLabel(text('Booking file')).setInputFiles({ name, mimeType: 'text/calendar',
          buffer: Buffer.from(value.replace('END:VTIMEZONE', 'TZURL:https://example.invalid/zone\r\nEND:VTIMEZONE')) });
        await button(text('Read file')).click();
        await focused(dialog.getByRole('alert'));
        assert.equal(await dialog.getByRole('alert').innerText(), text('Use single timed events. Remove recurring events, alarms, links, attachments and unsupported calendar properties or parameters.'));
      }
      await dialog.getByLabel(text('Booking file')).setInputFiles({ name, buffer: Buffer.from(value),
        mimeType: name.endsWith('.ics') ? 'text/calendar' : 'text/plain' });
      await button(text('Read file')).click();
      await dialog.locator('[name=entry-0-selected]').check();
      const warning = dialog.getByText(text('Calendar times use this device’s time zone rules. Embedded offsets and rules are ignored. Verify each local time and deadline.'), { exact: true });
      assert.equal(await warning.count(), name.endsWith('.ics') ? 1 : 0);
      const options = dialog.locator('[name=entry-0-visit]');
      assert.equal(await options.locator('option:checked').innerText(), activity);
      assert.equal(await options.locator('option').count(), 2);
      await button(text('Review selection')).click();
      const status = await dialog.getByRole('status').innerText();
      assert.ok(status.includes([activity, date(day), time, zone].join(' · ')));
      assert.ok(status.includes([date(18), deadline, zone].join(' ')));
      assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth));
      await dialog.locator('[name=verified]').check();
      await button(text('Save selected reservations')).click();
      await focused(page.locator('#trip-bookings summary'));
      await page.getByText(text('Reservations'), { exact: true }).click();
      assert.ok((await page.locator('#trip-bookings').innerText()).includes([date(day), time, zone].join(' · ')));
    }
    assert.equal(await button(text('Edit reservation')).count(), 2);
    assert.deepEqual(errors, []);
  });
}
