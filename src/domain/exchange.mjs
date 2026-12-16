const currencies = new Set(Intl.supportedValuesOf('currency'));

function scale(currency) {
  if (!currencies.has(currency)) throw new TypeError('Choose a valid currency.');
  const digits = new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits;
  return 10n ** BigInt(digits);
}

// The traveler quotes target major units for one source major unit. Round once,
// after converting the full total, using integer arithmetic throughout.
export function convertMinor(value, currency, quote) {
  if (!Number.isSafeInteger(value) || value < 0) throw new TypeError('Check the amount to convert.');
  if (typeof quote.rate !== 'string' || !/^\d{1,12}(\.\d{1,12})?$/.test(quote.rate) || Number(quote.rate) <= 0) {
    throw new TypeError('Enter a positive exchange rate with up to 12 decimal places.');
  }
  const [whole, fraction = ''] = quote.rate.split('.');
  const numerator = BigInt(value) * BigInt(whole + fraction) * scale(quote.currency);
  const denominator = scale(currency) * (10n ** BigInt(fraction.length));
  const result = Number((numerator * 2n + denominator) / (2n * denominator));
  if (!Number.isSafeInteger(result)) throw new TypeError('Converted total is too large.');
  return result;
}
