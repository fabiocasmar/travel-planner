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
export function hostedWeather(panel, { appendAdvice, scopedPreferences }) {
  const node = el('section', null, 'forecast-request');
  node.setAttribute('aria-label', t('Optional forecast'));
  const title = el('h3', t('Optional forecast'));
  title.tabIndex = -1;
  const status = el('p');
  status.role = 'status';
  function announce(message) {
    if (status.textContent !== message) status.textContent = message;
  }
  const body = el('div');
  node.append(title, status, body);
  const session = forecastSession((url, options) => fetch(url, options));
  const attribution = source();
  const reviewButton = button(t('Review forecast request'), review);
  const forgetButton = button(t('Forget forecast'), () => reset(t('Forecast forgotten.')));
  let stop, manual, timer, resume, generation = 0, pending = false, reviewing = false;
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
    stop = manual = resume = undefined;
    body.replaceChildren();
    announce('');
  }
  function visible() {
    if (active() && !pending && !reviewing) resume?.();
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
      announce(t('Requesting the forecast…'));
      const revoke = button(t('Revoke consent'), () => reset(t('Consent revoked. The request may already have reached Open-Meteo.')));
      body.replaceChildren(revoke);
      revoke.focus();
      const state = await result;
      if (own !== generation) return;
      if (!mounted()) return clear();
      pending = false;
      render(state === 'timeout' ? t('The forecast timed out. Try again or enter weather manually.')
        : state === 'denied' ? t('This forecast review is no longer valid. No request was sent.')
        : state === 'limited' || state === 'fresh' ? ''
        : t('Forecast unavailable. Try again or enter weather manually.'));
    }, 'primary');
    confirm.disabled = true;
    check.onchange = () => { confirm.disabled = !check.checked; };
    announce(t('Check the location and time before sharing.'));
    const actions = el('div', null, 'actions');
    actions.append(confirm, button(t('Cancel request'), () => reset(''), 'quiet'));
    body.replaceChildren(
      el('p', stop.name + ' · ' + calendarDate(target.local) + ' · ' + stop.timeZone),
      el('p', t('Open-Meteo will receive rounded coordinates ({0}, {1}), the forecast hour ({2} UTC) and the requested fields for temperature, wind and rain.',
        target.latitude, target.longitude, target.utc.replace('T', ' '))),
      el('small', t('The service also sees your IP address and may see the site origin. No account, trip name or stop name is sent. Personal, noncommercial use only.')),
      el('small', t('Permission covers one request. For up to an hour, you can use the forecast to compare routes while this panel is open. Close the panel to forget it.')),
      attribution, label, actions);
    check.focus();
  }

  function render(message = '') {
    // A rate-limit timer can fire during navigation.
    if (!mounted()) return clear();
    const focused = document.activeElement;
    const restore = body.contains(focused);
    clearTimeout(timer);
    body.replaceChildren();
    draw(message);
    // Preserve an existing action or link across background advice changes.
    if (restore) (body.contains(focused) ? focused : title).focus({ preventScroll: true });
  }

  function availability() {
    if (session.limited()) return 'limited';
    return forecastTarget(stop, Date.now()) ? 'available' : 'unavailable';
  }

  function draw(message) {
    const result = session.read(stop);
    if (result?.state === 'fresh') {
      const { entry, target } = result;
      const now = Date.now();
      // Recheck priority when a response arrives. Preferences never enter
      // the request, the provider cache or the manual weather record.
      const manualFresh = time => Boolean(manual && weatherReport(stop, manual, {}, time).fresh);
      const manualFirst = manualFresh(now);
      const preferences = !manualFirst && manual?.usePreferences ? scopedPreferences() : {};
      const report = weatherReport(stop, entry, preferences, now, manual);
      const age = el('small');
      announce(t('Forecast for {0} · {1}', calendarDate(target.local), stop.timeZone));
      body.append(age, el('p', t('Feels like ') + entry.feelsLike + t(' °C · Wind ') + entry.wind
        + t(' km/h · Rain ') + entry.rain + '%'), attribution);
      if (manualFirst) {
        body.append(el('p', t('Manual entry takes priority for clothing and pace while it is current.')));
      } else if (report.fresh) appendAdvice(body, report);
      body.append(forgetButton);
      function updateAge() {
        if (!mounted()) return clear();
        const latest = session.read(stop);
        const time = Date.now();
        if (latest?.state !== 'fresh' || weatherReport(stop, latest.entry, {}, time).fresh !== report.fresh
            || manualFresh(time) !== manualFirst) return render();
        const fetched = t('Fetched {0} min ago', latest.age);
        if (age.textContent !== fetched) age.textContent = fetched;
        const end = Math.min(latest.checkedAt, latest.target.epoch * 1000) + 3600000;
        const nextMinute = latest.checkedAt + (latest.age + 1) * 60000;
        clearTimeout(timer);
        // A local period can end within the UTC sample hour. Recheck at
        // the wall clock minute as well as at the next age change.
        const boundary = time - time % 60000 + 60000;
        timer = setTimeout(updateAge, Math.max(1, Math.min(nextMinute, end, boundary) - time));
      }
      resume = updateAge;
      return updateAge();
    }
    const mode = availability();
    resume = () => { if (availability() !== mode) render(); };
    if (result?.state === 'stale' && mode === 'available') {
      body.append(el('p', t('Forecast expired. Request another forecast or enter weather manually.')));
    }
    announce(mode === 'limited' ? t('Open-Meteo reached its request limit. Wait or enter weather manually.') : message);
    if (mode === 'limited') {
      timer = setTimeout(() => render(), 60000);
    } else if (mode === 'available') {
      if (!stop.time) body.append(el('small', t('No visit time set. The forecast uses local noon.')));
      body.append(reviewButton);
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
