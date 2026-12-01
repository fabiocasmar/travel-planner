export function toCents(value) {
  const text = String(value).trim().replace(',', '.');
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(text)) throw new Error('Enter a positive amount with at most two decimal places.');
  const [whole, fraction = ''] = text.split('.');
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  if (!Number.isSafeInteger(cents) || cents <= 0 || cents > 100000000) throw new Error('Enter an amount greater than zero and no more than USD 1,000,000.');
  return cents;
}
export function totals(expenses, personalAllowanceCents = 25000) {
  const personalAccount = () => ({
    budgetCents: personalAllowanceCents,
    spentCents: 0,
    remainingCents: personalAllowanceCents,
  });
  const result = {total:0, tripTotal:0, personalTotal:0, categories:{food:0,tickets:0,transport:0,shopping:0,other:0}, days:{}, tripDays:{}, personalDays:{me:{},partner:{}}, personalExpenses:{me:[],partner:[]}, personal:{me:personalAccount(),partner:personalAccount()}, paid:{me:0,partner:0,shared:0}, balanceCents:0};
  for (const x of expenses) {
    if (!Number.isSafeInteger(x.amountCents) || x.amountCents <= 0) continue;
    result.total += x.amountCents;
    result.categories[x.category] = (result.categories[x.category] || 0) + x.amountCents;
    result.days[x.day] = (result.days[x.day] || 0) + x.amountCents;
    result.paid[x.payer] = (result.paid[x.payer] || 0) + x.amountCents;
    // A shared fund can pay for a
    // person's purchase without consuming the shared travel allowance.
    const budget = x.budget === 'me' || x.budget === 'partner' ? x.budget : 'trip';
    if (budget === 'trip') {
      result.tripTotal += x.amountCents;
      result.tripDays[x.day] = (result.tripDays[x.day] || 0) + x.amountCents;
      if (x.shared && x.payer === 'me') result.balanceCents += x.amountCents / 2;
      if (x.shared && x.payer === 'partner') result.balanceCents -= x.amountCents / 2;
    } else {
      result.personalTotal += x.amountCents;
      result.personalExpenses[budget].push(x);
      result.personal[budget].spentCents += x.amountCents;
      result.personal[budget].remainingCents -= x.amountCents;
      result.personalDays[budget][x.day] = (result.personalDays[budget][x.day] || 0) + x.amountCents;
    }
  }
  result.balanceCents = Math.round(result.balanceCents);
  return result;
}
