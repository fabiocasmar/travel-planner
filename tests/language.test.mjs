import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, readdirSync } from 'node:fs';
import { explicitKeys, messages } from './message-keys.mjs';
import { categoryLabels } from '../src/domain/scenarios.mjs';
import { preferenceLabels } from '../src/domain/preferences.mjs';
import { reservationConflict } from '../src/domain/reserved-stops.mjs';
import { routeStatuses } from '../src/domain/routes.mjs';
import { quoteStatus, taxChoices } from '../src/domain/quotes.mjs';
import { directions, modes } from '../src/domain/transport.mjs';
import { periods, garments } from '../src/domain/weather.mjs';
import { shared } from '../src/i18n/shared.mjs';
import { parseAmount, stages, expenseCategories } from '../src/domain/trips.mjs';
import { planner } from '../src/i18n/planner.mjs';
import { t, feedback, chooseLanguage, calendarDate, decimal, money, decimalInput } from '../src/i18n/language.mjs';

test('unknown locale and missing messages fall back to English without inherited keys', () => {
  chooseLanguage('unknown', planner);
  assert.equal(t('My trips'), 'My trips');
  chooseLanguage('es', planner);
  assert.notEqual(t('My trips'), 'My trips');
  assert.equal(t('New message {0}', '$&'), 'New message $&');
  assert.equal(t('constructor'), 'constructor');
});

test('date labels never shift and decimal input preserves exact currency precision', () => {
  chooseLanguage('es', planner);
  assert.equal(calendarDate('2031-01-02'), '02/01/2031');
  for (const [currency, minor, value] of [
    ['JPY', 123, '123'], ['EUR', 123, '1,23'], ['KWD', 123, '0,123'], ['EUR', 9007199254740991, '90071992547409,91'],
  ]) {
    assert.equal(decimal(minor, currency), value);
    assert.equal(parseAmount(decimalInput(value), currency), minor);
    assert.equal(money(minor, currency).replace(/[^\d,]/g, ''), value);
  }
  for (const value of ['12,3.4', '12,345', '1,2,3', '1 234,56']) assert.throws(() => parseAmount(decimalInput(value), 'EUR'));
  assert.throws(() => parseAmount(decimalInput('12.34'), 'EUR'));
  for (const value of ['1.234', '1.234,5', '1.234,500', '1,234,500', '1.234.500']) {
    assert.throws(() => parseAmount(decimalInput(value), 'KWD'), value);
  }
  assert.equal(parseAmount(decimalInput('1234,500'), 'KWD'), 1234500);
  assert.throws(() => parseAmount('12,34', 'EUR'));
  chooseLanguage('en', planner);
  assert.equal(decimal(123, 'EUR'), '1.23');
  assert.throws(() => parseAmount(decimalInput('1,234'), 'EUR'));
});

test('all explicit planner message keys and placeholders have a translation', () => {
  const source = new URL('../src/', import.meta.url);
  const files = ['app.mjs', ...readdirSync(new URL('ui/', source)).filter(name =>
    name.endsWith('.mjs') && !['hosted.mjs', 'hosted-weather.mjs', 'cloud-usage.mjs', 'draft-fields.mjs', 'cloud-trash.mjs', 'itineraries.mjs', 'drafts.mjs', 'owner-conflicts.mjs', 'owner-assistant.mjs'].includes(name)).map(name => 'ui/' + name)];
  for (const file of files) {
    const text = readFileSync(new URL(file, source), 'utf8');
    for (const key of explicitKeys(text)) {
      assert.ok(Object.hasOwn(planner, key) && planner[key].trim(), file + ' lacks ' + key);
    }
  }
  for (const [key, translation] of Object.entries(planner)) {
    assert.deepEqual(translation.match(/\{\d+\}/g)?.sort(), key.match(/\{\d+\}/g)?.sort(), key);
  }
});

test('closed dynamic vocabularies have translations in both planner and shared catalogs', () => {
  const keys = ['Paid', 'Part paid', 'Unpaid', 'Refunded', 'No charge',
    ...modes.flatMap(mode => [mode.id, mode.label]), ...stages, ...expenseCategories,
    ...garments, ...periods.flatMap(period => [period, period[0].toUpperCase() + period.slice(1)])];
  for (const messages of [planner, shared]) {
    assert.deepEqual(keys.filter(key => !Object.hasOwn(messages, key) || !messages[key].trim()), []);
  }
});

test('preference removal uses a localized whole question and a distinct action label', () => {
  const question = '{0}? Copies on other trips will stay unchanged.';
  for (const action of ['Delete profile', 'Delete trip preferences']) {
    chooseLanguage('es', planner);
    assert.doesNotMatch(t(action), /[¿?]/);
    assert.ok(t(question, t(action)).startsWith('¿' + t(action) + '? '));
    chooseLanguage('en', planner);
    assert.equal(t(question, t(action)), action + '? Copies on other trips will stay unchanged.');
  }
});

test('only known transport IDs are translated, including in shared reviews', async () => {
  const { travelMode } = await import('../src/i18n/language.mjs');
  for (const catalog of [planner, shared]) {
    chooseLanguage('es', catalog);
    for (const { id } of modes) assert.equal(travelMode(id), t(id));
    for (const label of ['Paid', 'Rest', 'Save', 'Custom ferry', '']) assert.equal(travelMode(label), label);
  }
});

test('message checks include double-quoted calls, static templates and untriggered feedback', () => {
  assert.deepEqual(explicitKeys('t("Confirm") + show( `Updated`)'), ['Confirm', 'Updated']);
  assert.deepEqual(messages('check(valid, "Choose a route"); throw new Error("try again");'),
    ['Choose a route', 'try again']);
  assert.deepEqual(messages('check(valid, "Choose a route."); throw new Error(\'Try again.\');'),
    ['Choose a route.', 'Try again.']);
});

test('domain checks and browser prompts have translated feedback, including default errors', () => {
  const source = new URL('../src/domain/', import.meta.url);
  for (const catalog of [planner, shared]) {
    chooseLanguage('es', catalog);
    for (const file of readdirSync(source).filter(file => file.endsWith('.mjs') && file !== 'owner-conflicts.mjs')) {
      for (const text of messages(readFileSync(new URL(file, source), 'utf8'))) {
        const sample = text.replace('${digits}', '3');
        assert.notEqual(feedback(sample), sample, file + ' lacks ' + text);
      }
    }
    const language = readFileSync(new URL('../src/i18n/language.mjs', import.meta.url), 'utf8');
    for (const key of messages(language)) assert.ok(catalog[key]?.trim(), key);
    assert.ok(catalog['Please complete this field.']?.trim());
    for (const alert of [
      'This activity overlaps Café.',
      'Shortening would remove activities or expenses on day(s) 4. Fixed stops include Café. Keep these days or move the affected items first.',
    ]) {
      assert.notEqual(feedback(alert), alert);
      assert.match(feedback(alert), /Café/);
    }
  }
});

test('quote fields, route states, directions and booking warnings use catalog keys', () => {
  const fields = ['flights', 'accommodation'].flatMap(category => quoteStatus({ totalMinor: null }, category).missing);
  const plannerOnly = [...fields, ...Object.values(categoryLabels), ...Object.values(preferenceLabels)];
  for (const key of plannerOnly) assert.ok(planner[key]?.trim(), key);

  const links = ['', ...modes.map(mode => mode.id)].flatMap(mode =>
    [directions({ mode }), directions({ mode, origin: 'A', destination: 'B' })]);
  const visitId = 'stop';
  const record = { visitId, status: 'confirmed', date: '2030-08-01' };
  const warnings = [[], [{ visits: [{ visitId }] }]].map(days => reservationConflict({ days }, record));
  const keys = [...Object.values(routeStatuses), ...taxChoices, ...warnings,
    ...links.flatMap(link => [link.label, link.warning].filter(Boolean))];
  for (const catalog of [planner, shared]) {
    for (const key of keys) assert.ok(catalog[key]?.trim(), key);
  }
});

test('scenario assumption prefixes translate without changing the attached values', () => {
  chooseLanguage('es', planner);
  for (const prefix of ['Planned pace · ', 'Estimated travel time · ']) {
    assert.equal(feedback(prefix + 'Café · 25 min'), planner[prefix] + 'Café · 25 min');
  }
  chooseLanguage('en', planner);
  assert.equal(feedback('Planned pace · Café'), 'Planned pace · Café');
});
