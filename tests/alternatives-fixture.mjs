import { emptyScenarios, upsertScenario } from '../src/domain/scenarios.mjs';
import { addExpense, addVisit, createTrip } from '../src/domain/trips.mjs';
import { setForecastSettings } from '../src/domain/forecast.mjs';

export const estimate = {
  name: 'Island retreat', destination: 'South island', window: 'Spring', startDate: '2032-05-09',
  days: 3, people: 3, pace: 'Easy', travelMinutes: 70, currency: 'KWD', budgetMinor: 50000,
  costs: { flights: null, accommodation: null, meals: null, localTransport: null, activities: null },
  bufferMinor: 500, packageMinor: 23500, conversion: null, stops: [{ day: 1, name: 'Seabirds', mode: '' }],
};

export function alternativesFixture() {
  let first = createTrip({ title: 'City break', destinations: ['Hill town'], currency: 'EUR', budgetMinor: 20000,
    participants: ['Private partner','Private friend'], startDate: '2032-04-01', endDate: '2032-04-02' });
  first = addVisit(first, first.days[0].dayId, { name: 'Gallery', note: 'Private note', estimateMinor: 1501 });
  first = addExpense(first, first.days[1].dayId, { description: 'Private purchase', amountMinor: 500 });
  first = setForecastSettings(first, { bufferMinor: 100 });
  const second = createTrip({ title: 'Mountain trail', destinations: ['North valley'], currency: 'JPY',
    participants: ['Private climber'], relativeDays: 5 });
  first.revision = 1;
  second.revision = 2;
  const list = { ...upsertScenario(emptyScenarios(first.tripId), estimate), revision: crypto.randomUUID() };
  return { first, second, list };
}
