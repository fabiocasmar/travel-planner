// Only the shared spending projection enters these controls. Neither account
// names nor travel order establish who paid. A review never writes a payment.
const fund = 'shared-fund';

function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function button(label, click, primary = false) {
  const node = el('button', label, primary ? 'primary' : '');
  node.type = 'button';
  node.onclick = click;
  return node;
}

function traveler(person) {
  return 'Traveler ' + person.number + (person.name ? ' · ' + person.name : '');
}

function labels(trip) {
  const people = new Map(trip.travelers.map(person => [person.id, traveler(person)]));
  people.set(fund, 'Shared fund');
  return id => people.get(id);
}

function decimal(minor, currency) {
  const digits = new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits;
  const value = String(Math.abs(minor)).padStart(digits + 1, '0');
  return (minor < 0 ? '-' : '') + (digits ? value.slice(0, -digits) + '.' + value.slice(-digits) : value);
}

export function money(minor, currency) {
  if (!currency || minor == null) return 'Unknown';
  const format = new Intl.NumberFormat('en', { style: 'currency', currency, currencyDisplay: 'code' });
  return format.format(decimal(minor, currency));
}

export function paymentDetails(trip, item) {
  const details = el('div', null, 'payment-details');
  const line = el('p', null, 'line');
  line.append(el('span', item.description), el('strong', money(item.amountMinor, trip.currency)));
  details.append(line);
  // An older host may return only the original receipt fields.
  if (!trip.travelers || !item.allocations) return details;
  const name = labels(trip);
  details.append(el('small', 'Paid by · ' + name(item.payerId)));
  for (const share of item.allocations) {
    details.append(el('small', name(share.budgetOwnerId) + ' · ' + money(share.amountMinor, trip.currency)));
  }
  const benefits = item.beneficiaryIds ?? item.allocations.map(part => part.budgetOwnerId);
  details.append(el('small', 'Benefits · ' + benefits.map(name).join(', ')),
    el('small', item.reimburse ? 'Reimbursements tracked' : 'No reimbursements'));
  return details;
}

export function spendingSummary(trip, { owner = false, begin } = {}) {
  const name = labels(trip);
  const data = trip.spending;
  const amount = value => money(value, trip.currency);
  const view = el('div', null, 'spending-summary');
  view.append(el('h2', 'Shared spending'),
    el('p', 'Paid · ' + amount(data.paidMinor)),
    el('p', (data.incomplete ? 'Forecast so far · ' : 'Forecast · ') + amount(data.knownMinor)),
    el('small', owner
      ? 'Paid and forecast totals are before refunds. Group balances include refunds and recorded settlements.'
      : 'Payments are shown before refunds. The forecast adds route estimates. Check with the owner before settling.'));
  const people = el('details');
  people.append(el('summary', 'Paid and spent by traveler'));
  const row = ({ id, paidMinor, spentMinor }) => people.append(el('small',
    name(id) + ' · Paid ' + amount(paidMinor) + ' · Spent ' + amount(spentMinor)));
  for (const account of data.accounts) row(account);
  if (data.sharedPaidMinor || data.sharedSpentMinor) {
    row({ id: fund, paidMinor: data.sharedPaidMinor, spentMinor: data.sharedSpentMinor });
  }
  view.append(people);
  if (trip.balances) {
    view.append(el('h2', (owner ? 'Group balances · ' : 'Estimated balances · ') + trip.currency));
    if (!owner) view.append(el('small', 'Estimate before refunds and settlements. Only the owner can confirm balances.'));
    for (const { id, balanceMinor } of trip.balances.accounts) {
      const status = balanceMinor > 0 ? 'Receives ' + amount(balanceMinor)
        : balanceMinor < 0 ? 'Pays ' + amount(-balanceMinor) : 'Even';
      view.append(el('small', name(id) + ' · ' + status));
    }
    if (!trip.balances.plan.length) {
      view.append(el('p', owner ? 'All tracked balances are settled.' : 'No estimated balance.'));
    } else if (owner) view.append(el('h2', 'Settlement plan'));
  }
  for (const entry of trip.balances?.plan ?? data.debts) {
    const line = name(entry.fromId) + ' owes ' + name(entry.toId) + ' · ' + amount(entry.amountMinor);
    const row = el('div', null, 'line');
    row.append(el('strong', line));
    if (owner && begin && trip.balances) {
      const record = button('Record settlement', () => begin({
        type: 'settlement', title: 'Record settlement', entry, line,
        amount: decimal(entry.amountMinor, trip.currency), settlementId: crypto.randomUUID(),
      }));
      record.setAttribute('aria-label', 'Record settlement · ' + line);
      row.append(record);
    }
    view.append(row);
  }
  if (owner && trip.settlements?.length) {
    view.append(el('h2', 'Settlement history'));
    for (const [index, item] of trip.settlements.entries()) {
      const row = el('div', null, 'line');
      const line = name(item.fromId) + ' paid ' + name(item.toId) + ' · ' + amount(item.amountMinor);
      row.append(el('span', line));
      if (item.reversed) row.append(el('small', 'Reversed'));
      else if (begin) {
        const reverse = button('Reverse settlement', () => begin({
          type: 'reverseSettlement', title: 'Reverse settlement', settlementId: item.settlementId, line,
        }));
        reverse.setAttribute('aria-label', 'Reverse settlement · ' + (index + 1) + ' · ' + line);
        row.append(reverse);
      }
      view.append(row);
    }
  }
  return view;
}

export function expenseDraft({ trip, traveler: link, travelerVersion }, dayId, number) {
  const verified = travelerVersion && link && trip.travelers.some(person => person.id === link.id);
  return { type: 'expense', title: 'Day ' + number, dayId, expenseId: crypto.randomUUID(),
    description: '', amount: '', payerId: verified ? link.id : '', travelerVersion: travelerVersion ?? null,
    split: 'payer', equal: new Set(), exact: new Map(), benefits: new Set(), reimburse: false };
}

function toggle(parent, label, checked, change) {
  const wrapper = el('label', null, 'payment-toggle');
  const control = el('input');
  control.type = 'checkbox';
  control.checked = checked;
  control.onchange = () => change(control.checked);
  wrapper.append(control, el('span', label));
  parent.append(wrapper);
  return control;
}

function edit(panel, trip, draft, input) {
  const options = trip.travelers.map(person => [person.id, traveler(person)]);
  input('Description', 'description').maxLength = 300;
  input('Amount', 'amount').inputMode = 'decimal';
  panel.append(el('small', trip.currency + ' · Enter the total paid.'));
  const payer = input('Paid by', 'payerId', 'select', [['', 'Choose who paid'], ...options, [fund, 'Shared fund']]);
  const split = input('Split', 'split', 'select',
    [['payer', 'Payer only'], ['equal', 'Equal shares'], ['exact', 'Exact amounts']]);
  const shares = el('div');
  panel.append(shares);
  const choose = (set, id) => on => on ? set.add(id) : set.delete(id);
  function updateShares() {
    draft.split = split.value;
    shares.replaceChildren();
    if (draft.split === 'equal') {
      shares.append(el('small', 'Choose who shares the cost. Extra minor units go in traveler order.'));
      for (const [id, label] of options) {
        toggle(shares, 'Share with ' + label, draft.equal.has(id), choose(draft.equal, id));
      }
    } else if (draft.split === 'exact') {
      shares.append(el('small', 'Leave out a traveler by leaving the share blank.'));
      for (const [id, label] of options) {
        const row = el('label', 'Share for ' + label);
        const control = el('input');
        control.inputMode = 'decimal';
        control.value = draft.exact.get(id) ?? '';
        control.oninput = () => draft.exact.set(id, control.value);
        row.append(control);
        shares.append(row);
      }
    }
  }
  split.onchange = updateShares;
  updateShares();
  const benefits = el('fieldset');
  benefits.append(el('legend', 'Who benefits?'), el('small', 'Leave unchecked to use the selected shares.'));
  for (const [id, label] of options) {
    toggle(benefits, 'Benefits ' + label, draft.benefits.has(id), choose(draft.benefits, id));
  }
  panel.append(benefits);
  const repay = toggle(panel, 'Track reimbursements', draft.reimburse, on => { draft.reimburse = on; });
  payer.onchange = () => {
    draft.payerId = payer.value;
    repay.disabled = payer.value === fund;
    if (repay.disabled) repay.checked = draft.reimburse = false;
  };
  payer.onchange();
}

function requestFor(draft) {
  const { expenseId, description, amount, payerId, split, reimburse, equal, exact, benefits } = draft;
  const shares = split === 'equal' ? [...equal].map(id => ({ id })) : split === 'exact'
    ? [...exact].filter(([, value]) => value.trim()).map(([id, amount]) => ({ id, amount })) : [];
  return { expenseId, description, amount, payerId, split, shares, beneficiaryIds: [...benefits], reimburse };
}

export function renderExpense(panel, { state, draft, client, input, stale, waiting, cancel, restart, refresh, sharedPayment }) {
  const { trip } = state;
  const offline = state.phase === 'offline';
  const controls = el('div', null, 'line');
  const changed = stale || draft.travelerVersion !== (state.travelerVersion ?? null);
  if (changed && !waiting) {
    panel.append(el('p', 'The trip or traveler link changed. Check the payer and split again.', 'notice'));
    if (!offline && trip.days.some(day => day.dayId === draft.dayId && day.date)) {
      controls.append(button('Review latest travelers', restart, true));
    }
    controls.append(button('Cancel draft', cancel));
    panel.append(controls);
    return;
  }
  if (draft.review) {
    panel.append(el('h3', 'Review expense'),
      paymentDetails(trip, { ...draft.review.expense, ...draft.review.assignment }));
    if (draft.review.offlineInput) panel.append(el('small', 'The server will check this split before saving when you reconnect.'));
    controls.append(button('Save expense', () => client.apply(draft.review, draft.base), true),
      button('Edit expense', () => { draft.review = null; refresh(); }));
  } else {
    edit(panel, trip, draft, input);
    controls.append(button('Review expense', async () => {
      if (!draft.payerId) {
        draft.error = 'Choose who paid.';
        return refresh();
      }
      draft.loading = true;
      draft.error = '';
      refresh();
      try {
        const input = { dayId: draft.dayId, base: draft.base, travelerVersion: draft.travelerVersion, expense: requestFor(draft) };
        if (offline) {
          const { expenseId, description, amountMinor, ...assignment } = sharedPayment(trip.currency, trip.travelers, input.expense);
          draft.review = { type: 'expense', dayId: draft.dayId, expense: { expenseId, description, amountMinor },
            assignment, offlineInput: input };
        } else draft.review = (await client.reviewExpense(input)).operation;
      } catch (error) {
        if (error.status === 409) draft.conflict = true;
        else draft.error = offline || error.status === 422
          ? 'Check the amount, shares, beneficiaries and payment details.'
          : 'Could not review this payment. Check the connection and try again.';
      } finally {
        draft.loading = false;
        refresh();
      }
    }, true));
  }
  if (draft.error) {
    const message = el('p', draft.error, 'notice');
    message.role = 'alert';
    panel.append(message);
  }
  panel.append(controls);
  if (waiting) {
    for (const control of panel.querySelectorAll('button,input,select')) control.disabled = true;
  } else {
    if (!offline && state.phase !== 'confirmed') controls.firstChild.disabled = true;
    controls.append(button('Cancel draft', cancel));
  }
}
