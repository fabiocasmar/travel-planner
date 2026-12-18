import { calendarDate, t } from '../i18n/language.mjs';
import { forecastTarget, weatherReport } from '../domain/weather.mjs';
import { forecastSession } from '../storage/weather.mjs';
import { button, el } from './controls.mjs';

function credit(label, href) {
  const link = el('a', label);
  link.href = href;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  return link;
}

function source() {
  const line = el('small');
  line.append(credit('Open-Meteo', 'https://open-meteo.com/'), ' · ',
    credit('CC BY 4.0', 'https://creativecommons.org/licenses/by/4.0/'), ' · ',
    t('Travel Planner converts the time and adapts the forecast into clothing and pace suggestions.'));
  return line;
}

// This capability is loaded only by the authenticated owner bundle.
// Closing the panel, changing stops or leaving the trip cancels consent.
export function hostedWeather(panel) {
  const node = el('section', null, 'forecast-request');
  node.setAttribute('aria-label', t('Optional forecast'));
  const title = el('h3', t('Optional forecast'));
  title.tabIndex = -1;
  const status = el('p');
  status.role = 'status';
  const body = el('div');
  node.append(title, status, body);
  const session = forecastSession((url, options) => fetch(url, options));
  let stop, manual, timer, generation = 0, pending = false, reviewing = false;
  const mounted = () => panel.isConnected && panel.open;
  const observer = new MutationObserver(() => {
    if (!mounted()) clear();
  });

  function clear() {
    generation++;
    clearTimeout(timer);
    session.forget();
    observer.disconnect();
    removeEventListener('pagehide', clear);
    document.removeEventListener('visibilitychange', visible);
    pending = reviewing = false;
    stop = manual = undefined;
    body.replaceChildren();
    status.textContent = '';
  }
  function visible() {
    if (!document.hidden && stop && !pending && session.read(stop)) display(stop, manual);
  }
  function active() {
    return stop && mounted() && !document.hidden;
  }
  function reset(message) {
    generation++;
    pending = reviewing = false;
    session.forget();
    render(message);
    title.focus();
  }

  function review() {
    if (!active() || pending || reviewing) return;
    const target = session.review(stop);
    if (!target) return render();
    reviewing = true;
    const check = el('input');
    check.type = 'checkbox';
    const label = el('label', null, 'choice');
    label.append(check, t('Allow one request to Open-Meteo'));
    const confirm = button(t('Get forecast'), async event => {
      if (!event.isTrusted || !active() || pending || !check.checked || confirm.disabled) return;
      const own = ++generation;
      reviewing = false;
      pending = true;
      confirm.disabled = true;
      const result = session.send(stop, target);
      status.textContent = t('Requesting the forecast…');
      const revoke = button(t('Revoke consent'), () => reset(t('Consent revoked. The request may already have reached Open-Meteo.')));
      body.replaceChildren(revoke);
      revoke.focus();
      const state = await result;
      if (own !== generation) return;
      if (!mounted()) return clear();
      const focused = document.activeElement === revoke;
      pending = false;
      render(state === 'timeout' ? t('The forecast timed out. Try again or enter weather manually.')
        : state === 'limited' || state === 'fresh' ? ''
        : t('Forecast unavailable. Try again or enter weather manually.'));
      if (focused) title.focus();
    }, 'primary');
    confirm.disabled = true;
    check.onchange = () => { confirm.disabled = !check.checked; };
    status.textContent = t('Check the location and time before sharing.');
    const actions = el('div', null, 'actions');
    actions.append(confirm, button(t('Cancel request'), () => reset(''), 'quiet'));
    body.replaceChildren(
      el('p', stop.name + ' · ' + calendarDate(target.local) + ' · ' + stop.timeZone),
      el('p', t('Open-Meteo will receive rounded coordinates ({0}, {1}), the forecast hour ({2} UTC) and the requested fields for temperature, wind and rain.',
        target.latitude, target.longitude, target.utc.replace('T', ' '))),
      el('small', t('The service also sees your IP address and may see the site origin. No account, trip name or stop name is sent. Personal, noncommercial use only.')),
      el('small', t('Permission covers one request. For up to an hour, you can use the forecast to compare routes while this panel is open. Close the panel to forget it.')),
      source(), label, actions);
    check.focus();
  }

  function render(message = '') {
    // A rate-limit timer can fire during navigation.
    if (!mounted()) return clear();
    clearTimeout(timer);
    body.replaceChildren();
    status.textContent = message;
    const result = session.read(stop);
    if (result?.state === 'fresh') {
      const { entry, target } = result;
      const now = Date.now();
      const report = weatherReport(stop, entry, {}, now);
      const age = el('small');
      status.textContent = t('Forecast for {0} · {1}', calendarDate(target.local), stop.timeZone);
      body.append(age, el('p', t('Feels like ') + entry.feelsLike + t(' °C · Wind ') + entry.wind
        + t(' km/h · Rain ') + entry.rain + '%'), source());
      // The manual reading can expire while the request is in flight.
      if (manual && weatherReport(stop, manual, {}, now).fresh) {
        body.append(el('p', t('Manual entry takes priority for clothing and pace while it is current.')));
      } else if (report.fresh) body.append(el('p', t('Consider packing · ') + report.consider.map(key => t(key)).join(', ')),
        el('small', t(report.pace)));
      body.append(button(t('Forget forecast'), () => reset(t('Forecast forgotten.'))));
      function updateAge() {
        if (!mounted()) return clear();
        const latest = session.read(stop);
        if (latest?.state !== 'fresh') return render();
        age.textContent = t('Fetched {0} min ago', latest.age);
        const end = Math.min(latest.checkedAt, latest.target.epoch * 1000) + 3600000;
        timer = setTimeout(updateAge, Math.max(1, Math.min(60000, end - Date.now())));
      }
      return updateAge();
    }
    if (result?.state === 'stale') {
      body.append(el('p', t('Forecast expired. Request another forecast or enter weather manually.')));
    }
    if (session.limited()) {
      status.textContent = t('Open-Meteo reached its request limit. Wait or enter weather manually.');
      timer = setTimeout(() => render(), 60000);
    } else if (forecastTarget(stop, Date.now())) {
      if (!stop.time) body.append(el('small', t('No visit time set. The forecast uses local noon.')));
      body.append(button(t('Review forecast request'), review));
    } else {
      body.append(el('p', t('No forecast for this hour. Check the stop time and the next seven UTC dates, or enter weather manually.')));
    }
  }

  function display(next, entry) {
    if (!mounted()) return clear();
    if (next !== stop) {
      clear();
      stop = next;
      // Navigation can detach an entire section with the panel inside.
      // Observe only while the panel is open and disconnect in clear().
      observer.observe(document, { childList: true, subtree: true });
      addEventListener('pagehide', clear);
      document.addEventListener('visibilitychange', visible);
    }
    manual = entry;
    // Updating manual advice must preserve an open review for the same stop.
    if (!pending && !reviewing) render();
  }
  function planning(next) {
    if (!panel.open || !panel.isConnected || pending || next.visitId !== stop?.visitId) return null;
    const result = session.read(next);
    if (result?.state !== 'fresh') return null;
    // Keep the original stop so the comparison can independently check it.
    return { source: 'online', stop, entry: result.entry, name: 'Open-Meteo', credit: source,
      expiresAt: Math.min(result.checkedAt, result.target.epoch * 1000) + 3600000 };
  }
  return { node, display, clear, planning };
}
