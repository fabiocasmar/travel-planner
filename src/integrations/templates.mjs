import { validateCopy } from '../domain/copy-template.mjs';
import { validateTemplate } from '../domain/template.mjs';

export async function readTemplate(file) {
  if (file.size > 1024 * 1024) throw new RangeError('Template is too large.');
  return validateCopy(JSON.parse(await file.text()));
}

export async function loadExample() {
  const script = document.createElement('script');
  script.src = './example.js';
  try {
    await new Promise((resolve, reject) => {
      script.onload = resolve;
      script.onerror = reject;
      document.head.append(script);
    });
    return validateTemplate(script.template);
  } finally {
    script.remove();
  }
}
