import { requireFields } from './domain/validation.mjs';
import { createMemoryStorage } from './storage/memory.mjs';
import { loadExample, readTemplate } from './integrations/templates.mjs';
import { showTrips, showPreview, reportError } from './ui/views.mjs';

async function start(config) {
  requireFields(config, ['version', 'storage', 'example']);
  if (config.version !== '1' || config.storage !== 'memory' || !['true', 'false'].includes(config.example)) {
    throw new TypeError('Unsupported configuration.');
  }

  const storage = createMemoryStorage();
  const trips = await storage.listTrips();
  showTrips(trips, {
    onFile: file => preview(() => readTemplate(file)),
    onExample: config.example === 'true' ? () => preview(loadExample) : null,
  });
}

async function preview(load) {
  reportError('');
  try {
    showPreview(await load());
  } catch {
    reportError('Could not open this template. Choose an available version 1 itinerary file.');
  }
}

start(document.documentElement.dataset).catch(() => {
  reportError('Unsupported configuration. Open a supported local build of Travel Planner.');
});
