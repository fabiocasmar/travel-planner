(() => {
  if (!window.isSecureContext) return;
  const main = document.querySelector('main');
  const standalone = matchMedia('(display-mode: standalone)');
  if (!main) return;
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
  function report(checked, available) {
    outcome = checked;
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
        const record = JSON.parse(raw);
        if (!Number.isSafeInteger(record?.savedAt) || Date.now() - record.savedAt >= 86400000) {
          localStorage.removeItem(key);
          return report(!record.pending ? 'expired' : record.sealed ? 'expired-sealed' : 'expired-pending', false);
        }
        if (record.paused !== 'signin' && localStorage.getItem(key) === raw) {
          localStorage.setItem(key, JSON.stringify({ ...record, paused: 'signin' }));
        }
        return report('signin', false);
      }
      if (location.pathname !== '/planner/') return;
      const [{ deviceDays, reconcileDays }, { syncRequest }] = await Promise.all([
        import('/shared/offline.mjs'), import('/shared/client.mjs'),
      ]);
      const store = deviceDays(localStorage);
      const current = store.read();
      if (!current) return report(store.expiry() ?? 'expired', false);
      const foreign = location.hash.startsWith('#trip=') && location.hash.slice(6) !== current.snapshot.trip.tripId;
      const checked = await reconcileDays(store, syncRequest, true, foreign);
      const latest = store.read();
      if (!latest) return report(checked, false);
      if (latest.selection !== current.selection || foreign) return days.remove();
      report(checked, true);
    } catch { /* A disconnected launch can still use the saved reader. */ }
  }
  window.addEventListener('online', resumeSavedDays);
  window.addEventListener('storage', event => {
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
    if (outcome === 'signin') result.textContent = spanish
      ? 'Vuelve a iniciar sesión para sincronizar. Las visitas pendientes siguen en este dispositivo.'
      : 'Sign in again to sync saved days. Your queued visits are still on this device.';
    else if (outcome === 'different') result.textContent = spanish
      ? 'Hay otro viaje seleccionado. Abre los días guardados para continuar.'
      : 'Another trip is selected. Open saved days to resume.';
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
    else if (outcome === 'conflict') result.textContent = spanish
      ? 'El viaje cambió. Revisa las visitas pendientes.' : 'The trip changed. Check your queued visits.';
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
    const warning = unavailable ? (spanish ? 'No se pudo activar el modo sin conexión. Puedes usar el navegador.'
      : 'Offline launch is unavailable. You can still use the browser.') : '';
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
