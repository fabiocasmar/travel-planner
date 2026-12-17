import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, readdirSync } from 'node:fs';
import { parseAmount } from '../src/domain/trips.mjs';
import { planner } from '../src/i18n/planner.mjs';
import { t, chooseLanguage, calendarDate, decimal, money, decimalInput } from '../src/i18n/language.mjs';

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
  assert.equal(parseAmount(decimalInput('12.34'), 'EUR'), 1234);
  assert.throws(() => parseAmount('12,34', 'EUR'));
  chooseLanguage('en', planner);
  assert.equal(decimal(123, 'EUR'), '1.23');
  assert.throws(() => parseAmount(decimalInput('1,234'), 'EUR'));
});

test('all explicit planner message keys and placeholders have a translation', () => {
  const source = new URL('../src/', import.meta.url);
  const files = ['app.mjs', ...readdirSync(new URL('ui/', source)).filter(name =>
    name.endsWith('.mjs') && !['hosted.mjs', 'cloud-usage.mjs'].includes(name)).map(name => 'ui/' + name)];
  for (const file of files) {
    const text = readFileSync(new URL(file, source), 'utf8');
    for (const [, key] of text.matchAll(/\bt\('([^']+)'/g)) {
      assert.ok(Object.hasOwn(planner, key) && planner[key].trim(), file + ' lacks ' + key);
    }
  }
  for (const [key, translation] of Object.entries(planner)) {
    assert.deepEqual(translation.match(/\{\d+\}/g)?.sort(), key.match(/\{\d+\}/g)?.sort(), key);
  }
});
