export function isConnectionError(error) {
  const code = String(error?.code ?? '').replace(/^(firestore|auth)\//, '');
  return ['unavailable', 'deadline-exceeded', 'network-request-failed', 'CONNECTION_UNAVAILABLE'].includes(code)
    || /failed to get document because the client is offline|failed to fetch|networkerror|load failed/i.test(error?.message ?? '');
}
