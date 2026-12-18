(() => {
  if (!window.isSecureContext) return;
  const main = document.querySelector('main');
  const standalone = matchMedia('(display-mode: standalone)');
  if (!main) return;
  // Older cached readers remove the selection without knowing about the
  // optional timing entry. A current login or planner page can retire it.
  function forgetOrphans() {
    for (const key of ['travel-planner:single-day:v1', 'travel-planner:selected-days:v2']) {
      try {
        if (localStorage.getItem(key + ':approach') !== null && localStorage.getItem(key) === null) {
          localStorage.removeItem(key + ':approach');
        }
      } catch { /* The planner remains usable when device storage is blocked. */ }
    }
  }
  forgetOrphans();
  // The host returns the root sign-in page only without a live session.
  // Reopening the installed icon online goes to the planner, which must
  // reconcile even when the traveler does not reopen the shared page.
  const days = document.createElement('div');
  const result = document.createElement('p');
  result.setAttribute('role', 'status');
  const link = document.createElement('a');
  link.href = '/shared/saved.html';
  days.append(result, link);
  let outcome;
  function report(checked, available, pending) {
    outcome = checked === 'signin' && !pending ? 'signin-empty' : checked;
    link.hidden = !available;
    if (!days.isConnected) main.prepend(days);
    render();
  }
  async function resumeSavedDays() {
    try {
      const key = 'travel-planner:selected-days:v2';
      const raw = localStorage.getItem(key);
      if (!raw) return;
      if (location.pathname === '/') {
        // A login screen alone cannot establish loss of membership.
        // Keep the exact batch hidden until this scope is verified again.
        // A just-revoked membership redirects to the same screen. The
        // protected probe can still distinguish that case from expiry.
        const saved = JSON.parse(raw);
        const { scope, role, trip } = saved.snapshot ?? {};
        let revoked = false, updated = saved.paused === 'permissions';
        if (typeof scope === 'string' && /^[a-f0-9]{64}$/.test(scope) && typeof trip?.tripId === 'string'
            && /^[a-zA-Z0-9_-]{1,100}$/.test(trip.tripId) && ['owner', 'editor', 'viewer'].includes(role)
            && Number.isSafeInteger(saved.savedAt) && Date.now() - saved.savedAt < 86400000) {
          try {
            const response = await fetch('/planner/api', {
              method: 'POST', credentials: 'same-origin', redirect: 'error', cache: 'no-store',
              headers: { 'Content-Type': 'application/json', 'X-Planner-Access': 'saved-days' },
              body: JSON.stringify({ action: 'savedAccess', tripId: trip.tripId, scope, role,
                continuity: typeof saved.snapshot.continuity === 'string' && /^[a-f0-9]{64}$/.test(saved.snapshot.continuity)
                  ? saved.snapshot.continuity : undefined }),
              signal: AbortSignal.timeout(8000),
            });
            revoked = response.status === 403;
            if (response.status === 409) updated = true;
          } catch { /* No proof of revocation. Keep the selection hidden. */ }
        }
        const pause = () => {
          const record = JSON.parse(localStorage.getItem(key));
          if (!record || record.selection !== saved.selection) return;
          const now = Date.now();
          const stamp = JSON.parse(localStorage.getItem(key + ':clock') ?? 'null');
          const previous = stamp?.[0] === record.savedAt && Number.isSafeInteger(stamp[1])
            ? Math.max(record.savedAt, stamp[1]) : record.savedAt;
          const backwards = previous - now > 300000;
          if (revoked || backwards || !Number.isSafeInteger(record.savedAt) || now - record.savedAt >= 86400000) {
            localStorage.removeItem(key);
            try { localStorage.removeItem(key + ':approach'); } catch { /* Optional display estimates. */ }
            localStorage.removeItem(key + ':clock');
            if (window.caches) void caches.delete('travel-planner-reader-v2').catch(() => {});
            if (revoked) return report(record.sealed ? 'denied-sealed' : 'denied', false);
            if (backwards) return report('clock', false);
            return report(!record.pending ? 'expired' : record.sealed ? 'expired-sealed' : 'expired-pending', false);
          }
          if (now > previous) {
            try { localStorage.setItem(key + ':clock', JSON.stringify([record.savedAt, now])); }
            catch { /* Keep the queued visits private if storage is full. */ }
          }
          const paused = updated ? 'permissions' : ['different', 'elsewhere'].includes(record.paused) ? record.paused : 'signin';
          if (record.paused !== paused && navigator.locks) {
            localStorage.setItem(key, JSON.stringify({ ...record, paused }));
          }
          return report(paused === 'permissions' ? paused : 'signin', false, record.pending);
        };
        if (navigator.locks) await navigator.locks.request(key, pause);
        else pause();
        return;
      }
      if (location.pathname !== '/planner/') return;
      const [{ deviceDays, reconcileDays }, { syncRequest }] = await Promise.all([
        import('/shared/offline.mjs'), import('/shared/client.mjs'),
      ]);
      const store = deviceDays(localStorage);
      const current = store.read();
      if (!current) return report(store.expiry() ?? 'expired', false);
      const foreign = location.hash.startsWith('#trip=') && location.hash.slice(6) !== current.snapshot.trip.tripId;
      const review = {};
      const checked = await reconcileDays(store, syncRequest, true, foreign, review);
      const latest = store.read();
      if (!latest) return report(checked === 'absent' ? store.expiry() ?? 'expired' : checked, false);
      if (latest.selection !== current.selection || foreign) return days.remove();
      const changedGrant = review.offer && review.offer.scope !== current.snapshot.scope;
      report(checked === 'conflict' && changedGrant ? 'review-permissions' : checked, true, latest.pending);
    } catch { /* A disconnected launch can still use the saved reader. */ }
  }
  window.addEventListener('online', resumeSavedDays);
  window.addEventListener('storage', event => {
    if (event.newValue === null && ['travel-planner:single-day:v1', 'travel-planner:selected-days:v2'].includes(event.key)) {
      forgetOrphans();
    }
    if (!event.key || event.key === 'travel-planner:selected-days:v2') days.remove();
  });
  let invitation, installed = false;
  const details = document.createElement('details');
  const label = document.createElement('summary');
  const instructions = document.createElement('p');
  const install = document.createElement('button');
  const status = document.createElement('p');
  status.setAttribute('role', 'status');
  status.setAttribute('aria-atomic', 'true');
  install.type = 'button';
  details.append(label, instructions);
  details.className = 'note';
  let unavailable = false;
  function render() {
    const spanish = /^es(-|$)/i.test(document.documentElement.lang || navigator.language);
    link.textContent = spanish ? 'Abrir días guardados' : 'Open saved days';
    if (outcome === 'permissions') result.textContent = spanish
      ? 'Cambiaron los permisos. Vuelve a iniciar sesión para comprobar las visitas guardadas.'
      : 'Permissions changed. Sign in again to check the saved visits.';
    else if (outcome === 'signin-empty') result.textContent = spanish
      ? 'Vuelve a iniciar sesión para comprobar los días guardados.'
      : 'Sign in again to check saved days.';
    else if (outcome === 'signin') result.textContent = spanish
      ? 'Vuelve a iniciar sesión para sincronizar. Las visitas pendientes siguen en este dispositivo.'
      : 'Sign in again to sync saved days. Your queued visits are still on this device.';
    else if (outcome === 'clock') result.textContent = spanish
      ? 'El reloj del dispositivo se atrasó. Se eliminaron la copia y las visitas sin enviar. Las visitas enviadas podrían estar guardadas.'
      : 'The device clock moved back. Saved days and unsent visits were removed. Sent visits may already be saved.';
    else if (outcome === 'different' || outcome === 'elsewhere') result.textContent = spanish
      ? 'Hay otro viaje seleccionado. Abre los días guardados para continuar.'
      : 'Another trip is selected. Open saved days to resume.';
    else if (outcome === 'denied-sealed') result.textContent = spanish
      ? 'El acceso terminó. Es posible que las visitas enviadas ya estén guardadas en el viaje.'
      : 'Access ended. Sent visits may already be saved on the trip.';
    else if (outcome === 'unavailable') result.textContent = spanish
      ? 'No se puede guardar el viaje actualizado sin conexión. Se eliminó la copia local.'
      : 'The updated trip cannot be saved offline. The local copy was removed.';
    else if (outcome === 'confirmed-unavailable') result.textContent = spanish
      ? 'Visitas confirmadas. No se puede guardar el viaje actualizado sin conexión. Se eliminó la copia local.'
      : 'Visits confirmed. The updated trip cannot be saved offline. The local copy was removed.';
    else if (outcome === 'denied') result.textContent = spanish
      ? 'El acceso terminó. Se eliminaron los días guardados y las visitas sin enviar.'
      : 'Access ended. Saved days and unsent visits were removed.';
    else if (outcome === 'removed') result.textContent = spanish
      ? 'Las fechas guardadas cambiaron. Se eliminó la copia local.'
      : 'The saved dates changed. The local copy was removed.';
    else if (outcome === 'confirmed-removed') result.textContent = spanish
      ? 'Visitas confirmadas. Se eliminó la copia local porque cambiaron las fechas guardadas.'
      : 'Visits confirmed. The saved dates changed, so the local copy was removed.';
    else if (outcome === 'expired-pending') result.textContent = spanish
      ? 'Las visitas sin enviar vencieron. Revisa el viaje antes de registrarlas de nuevo.'
      : 'Unsent visits expired. Check the live trip before recording them again.';
    else if (outcome === 'expired-sealed') result.textContent = spanish
      ? 'Los días guardados vencieron. Es posible que las visitas enviadas ya estén guardadas. Revisa el viaje.'
      : 'Saved days expired. Sent visits may already be saved. Check the live trip.';
    else if (outcome === 'expired') result.textContent = spanish
      ? 'Ya no hay días guardados vigentes en este dispositivo.' : 'No unexpired saved days on this device.';
    else if (outcome === 'confirmed') result.textContent = spanish ? 'Visitas confirmadas' : 'Visits confirmed';
    else if (outcome === 'review-permissions') result.textContent = spanish
      ? 'Cambiaron los permisos. Revisa las visitas guardadas antes de enviarlas.'
      : 'Permissions changed. Review the saved visits before sending.';
    else if (outcome === 'conflict') result.textContent = spanish
      ? 'El viaje cambió. Revisa las visitas pendientes.' : 'The trip changed. Check your queued visits.';
    else if (outcome === 'unchecked') result.textContent = spanish
      ? 'No se pudieron comprobar los días guardados. Vuelve a intentarlo cuando tengas conexión.'
      : 'Could not check saved days. Try again when connected.';
    else if (outcome === 'waiting') result.textContent = spanish
      ? 'No se pudo confirmar la sincronización.' : 'Sync could not be confirmed.';
    else result.textContent = '';
    details.hidden = installed || standalone.matches || Boolean(navigator.standalone);
    label.textContent = spanish ? 'Instalar Travel Planner' : 'Install Travel Planner';
    instructions.textContent = spanish
      ? 'En Safari, toca Compartir, elige Agregar a inicio y activa Abrir como app web. En Chrome, abre el menú y elige Instalar aplicación o Agregar a la pantalla principal. Al abrir la app, inicia sesión si se solicita.'
      : 'In Safari, tap Share, choose Add to Home Screen and turn on Open as Web App. In Chrome, open the menu and choose Install app or Add to Home screen. Sign in when prompted after launch.';
    install.textContent = spanish ? 'Instalar aplicación' : 'Install app';
    if (invitation && !details.hidden) {
      if (!install.isConnected) details.before(install);
    } else install.remove();
    const fallback = details.hidden
      ? (spanish ? 'No se pudo activar el modo sin conexión. Usa la aplicación en línea.'
        : 'Offline launch is unavailable. Use the app online.')
      : (spanish ? 'No se pudo activar el modo sin conexión. Puedes usar el navegador.'
        : 'Offline launch is unavailable. You can still use the browser.');
    const warning = unavailable ? fallback : '';
    if (status.textContent !== warning) status.textContent = warning;
  }
  addEventListener('beforeinstallprompt', event => {
    if (details.hidden || !details.isConnected || typeof event.prompt !== 'function') return;
    event.preventDefault();
    invitation = event;
    render();
  });
  install.onclick = async () => {
    const current = invitation;
    if (!current) return;
    invitation = null;
    render();
    try {
      await current.prompt();
      await current.userChoice;
    } catch { /* The browser menu instructions remain available. */ }
    if (!details.hidden && document.activeElement === document.body) label.focus();
  };
  addEventListener('appinstalled', () => { installed = true; invitation = null; render(); });
  standalone.addEventListener('change', render);
  new MutationObserver(render).observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
  async function register() {
    try {
      const worker = navigator.serviceWorker;
      if (worker?.register) {
        await worker.register('/install-worker.js', { scope: '/', updateViaCache: 'none' });
        return;
      }
    } catch { /* A blocked worker has the same fallback as a missing API. */ }
    unavailable = true;
    render();
  }
  main.append(details, status);
  render();
  void register();
  void resumeSavedDays();
})();
