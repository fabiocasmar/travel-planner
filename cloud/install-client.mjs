(() => {
  if (!window.isSecureContext || !('serviceWorker' in navigator)) return;
  const main = document.querySelector('main');
  const standalone = matchMedia('(display-mode: standalone)');
  if (!main) return;
  let invitation, installed = false;
  const details = document.createElement('details');
  const label = document.createElement('summary');
  const instructions = document.createElement('p');
  const install = document.createElement('button');
  const status = document.createElement('p');
  status.role = 'status';
  install.type = 'button';
  details.append(label, instructions, install, status);
  details.className = 'note';
  let unavailable = false;
  function render() {
    const spanish = /^es(-|$)/i.test(document.documentElement.lang || navigator.language);
    details.hidden = installed || standalone.matches || Boolean(navigator.standalone);
    label.textContent = spanish ? 'Instalar Travel Planner' : 'Install Travel Planner';
    instructions.textContent = spanish
      ? 'En Safari, toca Compartir, elige Agregar a inicio y activa Abrir como app web. En Chrome, abre el menú y elige Instalar aplicación o Agregar a la pantalla principal. Al abrir la app, inicia sesión si se solicita.'
      : 'In Safari, tap Share, choose Add to Home Screen and turn on Open as Web App. In Chrome, open the menu and choose Install app or Add to Home screen. Sign in when prompted after launch.';
    install.textContent = spanish ? 'Instalar aplicación' : 'Install app';
    install.hidden = !invitation || unavailable;
    status.textContent = unavailable ? (spanish ? 'No se pudo activar el modo sin conexión. Puedes usar el navegador.'
      : 'Offline launch is unavailable. You can still use the browser.') : '';
  }
  addEventListener('beforeinstallprompt', event => {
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
    } catch { label.focus(); }
    if (!installed && !details.hidden) label.focus();
  };
  addEventListener('appinstalled', () => { installed = true; render(); });
  standalone.addEventListener('change', render);
  new MutationObserver(render).observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
  render();
  main.append(details);
  navigator.serviceWorker.register('/install-worker.js', { scope: '/', updateViaCache: 'none' })
    .catch(() => { unavailable = true; render(); });
})();
