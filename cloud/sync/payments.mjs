import { bindText, decimal, decimalInput, decimalText, money, t } from './i18n/language.mjs';

// Only the shared spending projection enters these controls. Neither account
// names nor travel order establish who paid. A review never writes a payment.
const fund = 'shared-fund';

function el(tag, text, className) {
  const node = document.createElement(tag);
  if (typeof text === 'function') bindText(node, text);
  else if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function button(label, click, primary = false) {
  const node = el('button', t(label), primary ? 'primary' : '');
  node.id = 'expense-' + label.toLowerCase().replaceAll(' ', '-');
  node.type = 'button';
  node.onclick = click;
  return node;
}

function traveler(person) {
  return person.name ? t('Traveler {0} · {1}', person.number, person.name) : t('Traveler {0}', person.number);
}

function labels(trip) {
  const people = new Map(trip.travelers.map(person => [person.id, person]));
  return id => id === fund ? t('Shared fund') : traveler(people.get(id));
}

export function paymentDetails(trip, item) {
  const details = el('div', null, 'payment-details');
  const line = el('p', null, 'line');
  line.append(el('span', item.description), el('strong', () => trip.currency && item.amountMinor != null ? money(item.amountMinor, trip.currency) : t('Unknown')));
  details.append(line);
  // An older host may return only the original receipt fields.
  if (!trip.travelers || !item.allocations) return details;
  const name = labels(trip);
  details.append(el('small', () => t('Paid by · {0}', name(item.payerId))));
  for (const share of item.allocations) {
    details.append(el('small', () => name(share.budgetOwnerId) + ' · ' + money(share.amountMinor, trip.currency)));
  }
  const benefits = (item.beneficiaryIds ?? item.allocations.map(part => part.budgetOwnerId))
    .filter(id => id !== fund);
  if (benefits.length) details.append(el('small', () => t('Benefits · {0}', benefits.map(name).join(', '))));
  details.append(el('small', () => item.reimburse ? t('Reimbursements tracked') : t('No reimbursements')));
  return details;
}

export function spendingSummary(trip, { owner = false, trigger } = {}) {
  const name = labels(trip);
  const data = trip.spending;
  const amount = value => money(value, trip.currency);
  const view = el('div', null, 'spending-summary');
  view.append(el('h2', () => t('Shared spending')),
    el('p', () => t('Paid · {0}', amount(data.paidMinor))),
    el('p', () => t(data.incomplete ? 'Forecast so far · {0}' : 'Forecast · {0}', amount(data.knownMinor))),
    el('small', () => owner
      ? t('Paid and forecast totals are before refunds. Group balances include refunds and recorded settlements.')
      : t('Payments are shown before refunds. The forecast adds route estimates. Check with the owner before settling.')));
  const people = el('details');
  people.append(el('summary', () => t('Paid and spent by traveler')));
  const row = ({ id, paidMinor, spentMinor }) => people.append(el('small',
    () => t('{0} · Paid {1} · Spent {2}', name(id), amount(paidMinor), amount(spentMinor))));
  for (const account of data.accounts) row(account);
  if (data.sharedPaidMinor || data.sharedSpentMinor) {
    row({ id: fund, paidMinor: data.sharedPaidMinor, spentMinor: data.sharedSpentMinor });
  }
  view.append(people);
  if (trip.balances) {
    view.append(el('h2', () => t(owner ? 'Group balances · {0}' : 'Estimated balances · {0}', trip.currency)));
    if (!owner) view.append(el('small', () => t('Estimate before refunds and settlements. Only the owner can confirm balances.')));
    for (const { id, balanceMinor } of trip.balances.accounts) {
      view.append(el('small', () => name(id) + ' · ' + (balanceMinor > 0 ? t('Receives {0}', amount(balanceMinor))
        : balanceMinor < 0 ? t('Pays {0}', amount(-balanceMinor)) : t('Even'))));
    }
    if (!trip.balances.plan.length) {
      view.append(el('p', () => owner ? t('All tracked balances are settled.') : t('No estimated balance.')));
    } else if (owner) view.append(el('h2', t('Settlement plan')));
  }
  for (const entry of trip.balances?.plan ?? data.debts) {
    const line = () => t('{0} owes {1} · {2}', name(entry.fromId), name(entry.toId), amount(entry.amountMinor));
    const row = el('div', null, 'line');
    row.append(el('strong', line));
    if (owner && trigger && trip.balances) {
      row.append(trigger(t('Record settlement'), {
        type: 'settlement', title: () => t('Record settlement'), entry, line,
        amount: decimal(entry.amountMinor, trip.currency), settlementId: crypto.randomUUID(),
      }, t('Record settlement · {0}', line())));
    }
    view.append(row);
  }
  if (owner && trip.settlements?.length) {
    view.append(el('h2', t('Settlement history')));
    for (const [index, item] of trip.settlements.entries()) {
      const row = el('div', null, 'line');
      const line = () => t('{0} paid {1} · {2}', name(item.fromId), name(item.toId), amount(item.amountMinor));
      row.append(el('span', line));
      if (item.reversed) row.append(el('small', t('Reversed')));
      else if (trigger) {
        row.append(trigger(t('Reverse settlement'), {
          type: 'reverseSettlement', title: () => t('Reverse settlement'), settlementId: item.settlementId, line,
        }, t('Reverse settlement · {0} · {1}', index + 1, line())));
      }
      view.append(row);
    }
  }
  return view;
}

export function expenseDraft({ trip, traveler: link, travelerVersion }, dayId, number) {
  const verified = travelerVersion && link && trip.travelers.some(person => person.id === link.id);
  return { type: 'expense', title: () => t('Add expense for day ') + number, dayId, expenseId: crypto.randomUUID(),
    currency: trip.currency, roster: trip.travelers.map(({ id, name }) => ({ id, name })),
    description: '', amount: '', payerId: verified ? link.id : '', travelerVersion: travelerVersion ?? null,
    split: 'payer', invalidShares: new Set(), equal: new Set(), exact: new Map(), benefits: new Set(), reimburse: false };
}

function toggle(parent, key, label, checked, change) {
  const wrapper = el('label', null, 'payment-toggle');
  const control = el('input');
  control.type = 'checkbox';
  control.name = key;
  control.checked = checked;
  control.onchange = () => change(control.checked);
  wrapper.append(control, el('span', label));
  parent.append(wrapper);
  return control;
}

// Only convert a decimal accepted by the language in which it was
// entered. An ambiguous grouping separator stays invalid until edited.
function ambiguous(value) {
  return value.includes(decimalText('.') === ',' ? '.' : ',');
}

export function refreshAmounts(draft) {
  const convert = value => {
    const trimmed = value.trim();
    return /^\d+[.,]\d*$/.test(trimmed) ? decimalText(trimmed.replace(',', '.')) : value;
  };
  if (!draft.invalidSeparator) draft.amount = convert(draft.amount);
  for (const [id, value] of draft.exact ?? []) if (!draft.invalidShares.has(id)) draft.exact.set(id, convert(value));
}

function edit(panel, trip, draft, input) {
  const options = trip.travelers.map(person => [person.id, traveler(person)]);
  input(t('Description'), 'description').maxLength = 300;
  const total = input(t('Amount'), 'amount');
  total.inputMode = 'decimal';
  total.addEventListener('input', () => { draft.invalidSeparator = ambiguous(total.value); });
  panel.append(el('small', t('{0} · Enter the total paid.', trip.currency)));
  const payer = input(t('Paid by'), 'payerId', 'select', [['', t('Choose who paid')], ...options, [fund, t('Shared fund')]]);
  const split = input(t('Split'), 'split', 'select',
    [['payer', t('Payer only')], ['equal', t('Equal shares')], ['exact', t('Exact amounts')]]);
  const shares = el('div');
  panel.append(shares);
  const choose = (set, id) => on => on ? set.add(id) : set.delete(id);
  function updateShares() {
    draft.split = split.value;
    shares.replaceChildren();
    if (draft.split === 'equal') {
      shares.append(el('small', t('Choose who shares the cost. Extra minor units go in traveler order.')));
      for (const [id, label] of options) {
        toggle(shares, 'equal-' + id, t('Share with {0}', label), draft.equal.has(id), choose(draft.equal, id));
      }
    } else if (draft.split === 'exact') {
      shares.append(el('small', t('Leave out a traveler by leaving the share blank.')));
      for (const [id, label] of options) {
        const row = el('label', t('Share for {0}', label));
        const control = el('input');
        control.inputMode = 'decimal';
        control.value = draft.exact.get(id) ?? '';
        control.name = 'exact-' + id;
        control.oninput = () => {
          draft.exact.set(id, control.value);
          if (ambiguous(control.value)) draft.invalidShares.add(id);
          else draft.invalidShares.delete(id);
        };
        row.append(control);
        shares.append(row);
      }
    }
  }
  split.onchange = updateShares;
  updateShares();
  const benefits = el('fieldset');
  benefits.append(el('legend', t('Who benefits?')), el('small', t('Leave unchecked to use the selected shares.')));
  for (const [id, label] of options) {
    toggle(benefits, 'benefits-' + id, t('Benefits {0}', label), draft.benefits.has(id), choose(draft.benefits, id));
  }
  panel.append(benefits);
  const repay = toggle(panel, 'reimburse', t('Track reimbursements'), draft.reimburse, on => { draft.reimburse = on; });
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
    ? [...exact].filter(([, value]) => value.trim()).map(([id, amount]) => ({ id, amount: decimalInput(amount) })) : [];
  return { expenseId, description, amount: decimalInput(amount), payerId, split, shares, beneficiaryIds: [...benefits], reimburse };
}

export function renderExpense(panel, { state, draft, client, input, stale, waiting, cancel, restart, refresh, sharedPayment, parseAmount, showDraftError }) {
  const { trip } = state;
  const offline = state.phase === 'offline';
  const controls = el('div', null, 'line');
  const changed = stale || draft.base.revision !== trip.revision || draft.travelerVersion !== (state.travelerVersion ?? null);
  if (changed) {
    // A refreshed roster can reuse IDs while a review or receipt is in
    // flight. Do not display the old assignments under the new labels.
    if (waiting) {
      panel.append(el('p', t('Waiting for confirmation…')));
      return;
    }
    if (draft.error && draft.rejected) showDraftError();
    panel.append(el('p', t('The trip or traveler link changed. Check the payer and split again.'), 'notice'));
    if (!offline && trip.days.some(day => day.dayId === draft.dayId && day.date)) {
      controls.append(button('Review latest travelers', restart, true));
    }
    controls.append(button('Cancel draft', cancel));
    panel.append(controls);
    return;
  }
  if (draft.review) {
    panel.append(el('h3', t('Review expense')),
      paymentDetails(trip, { ...draft.review.expense, ...draft.review.assignment }));
    if (draft.review.offlineInput) panel.append(el('small', t('The server will check this split before saving when you reconnect.')));
    controls.append(button('Save expense', () => client.apply(draft.review, draft.base), true),
      button('Edit expense', () => { draft.review = null; refresh(); }));
  } else {
    edit(panel, trip, draft, input);
    controls.append(button('Review expense', async () => {
      function reject(field, message, group = false) {
        draft.splitError = group;
        draft.invalidField = field;
        draft.error = message;
        refresh();
      }
      draft.invalidField = '';
      draft.splitError = false;
      draft.rejected = false;
      let total;
      if (!draft.description.trim()) return reject('description', 'Please complete this field.');
      try {
        total = parseAmount(decimalInput(draft.amount), trip.currency);
        if (draft.invalidSeparator || !total) throw new TypeError();
      } catch {
        return reject('amount', 'Check the amount and currency.');
      }
      if (draft.split === 'equal' && !draft.equal.size) {
        const first = trip.travelers[0];
        return reject(first ? 'equal-' + first.id : 'split', 'Choose at least one traveler to share the cost.', true);
      }
      if (draft.split === 'exact') {
        let allocated = 0, first;
        for (const { id } of trip.travelers) {
          const value = draft.exact.get(id);
          if (!value?.trim()) continue;
          try {
            if (draft.invalidShares.has(id)) throw new TypeError();
            first ??= id;
            allocated += parseAmount(decimalInput(value), trip.currency);
          } catch {
            return reject('exact-' + id, 'Check the amount, shares, beneficiaries and payment details.');
          }
        }
        if (allocated !== total) {
          first ??= trip.travelers[0]?.id;
          return reject(first ? 'exact-' + first : 'split', 'The shares must add up to the total paid.', true);
        }
      }
      if (!draft.payerId) return reject('payerId', 'Choose who paid.');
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
        if (error.status === 409) {
          draft.conflict = true;
          await client.refreshExpense();
        }
        else {
          draft.splitError = offline || error.status === 422;
          draft.error = draft.splitError ? 'Check the amount, shares, beneficiaries and payment details.'
            : 'Could not review this payment. Check the connection and try again.';
        }
      } finally {
        draft.loading = false;
        refresh(true);
      }
    }, true));
  }
  if (draft.error) showDraftError();
  panel.append(controls);
  if (waiting) {
    for (const control of panel.querySelectorAll('button,input,select')) control.disabled = true;
  } else {
    if (!offline && state.phase !== 'confirmed') controls.firstChild.disabled = true;
    controls.append(button('Cancel draft', cancel));
  }
}
