const string = { type: 'string' };
const id = { ...string, description: 'Opaque identifier returned by this session.' };
const integer = { type: 'integer', minimum: 0 };
const object = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
export const tools = [
  {
    name: 'get_trip_context',
    description: 'Read only the traveler-approved trip fields. Keep the returned baseRevision and aliases for preview.',
    inputSchema: object({}),
  },
  {
    name: 'preview_trip_changes',
    description: 'Preview exactly one of brief, operations or recovery. Use only aliases from get_trip_context. No writes.',
    inputSchema: object({
      baseRevision: id,
      brief: object({ text: string, days: integer, refinement: string }, ['text']),
      operations: { type: 'array', minItems: 1, maxItems: 50, items: {
        type: 'object',
        description: 'Use moveVisit with visitId, dayId, optional index. Or postponeVisit with visitId, editVisit with visitId and changes, extendDays with count, addVisit with zero-based offset and visit. Visit fields include name, city, time, mode, durationMinutes, estimateMinor, meal and incoming travelMinutes, walkingMinutes, fareMinor or breakMinutes for additions.',
        properties: { type: { enum: ['moveVisit', 'postponeVisit', 'editVisit', 'extendDays', 'addVisit'] } },
        required: ['type'],
      } },
      recovery: object({ visitId: id, breakMinutes: integer, preference: { enum: ['earliest', 'walking', 'slack'] } }, ['visitId']),
    }, ['baseRevision']),
  },
  {
    name: 'submit_trip_proposal',
    description: 'Send one unchanged preview for review. The planner alone can approve or undo. Use a new idempotency key per proposal.',
    inputSchema: object({ baseRevision: id, candidateId: id, idempotencyKey: string }, ['baseRevision', 'candidateId', 'idempotencyKey']),
  },
];
export const protocols = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
