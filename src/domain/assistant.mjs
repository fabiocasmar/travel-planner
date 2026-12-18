// Discovery is read from the same origin. These checks never follow an
// issuer address or transmit a prompt, a credential or any itinerary data.
export function assistantCapabilities(origin, metadata) {
  const site = new URL(origin);
  const issuer = metadata?.authorization_servers;
  const scopes = metadata?.scopes_supported;
  const methods = metadata?.bearer_methods_supported;
  const server = Array.isArray(issuer) && issuer.length === 1 && typeof issuer[0] === 'string'
    ? new URL(issuer[0]) : null;
  if (site.protocol !== 'https:' || origin !== site.origin || metadata?.resource !== origin + '/mcp'
      || !server || server.protocol !== 'https:' || server.username || server.password || server.search || server.hash
      || !Array.isArray(methods) || !methods.includes('header')
      || !Array.isArray(scopes) || !scopes.includes('trip:read')) {
    throw new Error();
  }
  return { proposals: scopes.includes('trip:propose') };
}

export function selectedAssistantTrip(state, trip) {
  return state?.role === 'owner' && typeof state.scope === 'string' && /^[a-f0-9]{64}$/.test(state.scope)
    && Array.isArray(state.features) && state.features.includes('remoteMcp')
    && state.trip?.tripId === trip.tripId && state.trip.revision === trip.revision;
}
