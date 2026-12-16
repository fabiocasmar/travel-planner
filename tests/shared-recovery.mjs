import assert from 'node:assert/strict';
import { addVisit, addExpense, createTrip } from '../src/domain/trips.mjs';
import { confirmVisit } from '../src/domain/visits.mjs';
import { makeProposal, previewProposal, approveProposal, undoProposal } from '../src/domain/proposals.mjs';

// The adapter supplies persistence. Execute the same real review, later fact,
// payment and undo on both storage paths with no cloud dependency in the client.
export async function runRecoveryContract(save) {
  let plan = createTrip({ title: 'Recovery', currency: 'EUR', startDate: '2034-06-01', endDate: '2034-06-02' });
  const [a, b] = plan.days;
  plan = addVisit(plan, a.dayId, { name: 'Harbor', durationMinutes: 20, estimateMinor: 500 });
  const { visitId } = plan.days[0].visits[0];
  const base = await save(plan);
  const proposal = makeProposal(base, [{ type: 'moveVisit', visitId, dayId: b.dayId }], 'move');
  const options = { canEdit: true, now: Date.now() };
  const preview = await previewProposal(base, proposal, options);
  const approved = await save(await approveProposal(base, preview, options), base, { type: 'approve', preview });
  assert.equal(approved.days[1].visits[0].visitId, visitId);
  const actualDate = b.date;
  const done = await save(confirmVisit(approved, visitId, { actualDate }), approved, { type: 'complete', visitId, actualDate });
  const expense = { expenseId: 'fare', description: 'Ferry', amountMinor: 75 };
  const paid = await save(addExpense(done, b.dayId, expense), done, { type: 'expense', dayId: b.dayId, expense });
  const restored = await save(undoProposal(paid, options), paid, { type: 'undo' });
  assert.equal(restored.days[0].visits[0].visitId, visitId);
  assert.equal(restored.days[1].visits.length, 0);
  assert.equal(restored.routeRevision, base.routeRevision + 2);
  assert.equal(restored.factsRevision, base.factsRevision + 1);
  assert.deepEqual(restored.visitFacts, done.visitFacts);
  assert.deepEqual(restored.expenses, paid.expenses);
}
