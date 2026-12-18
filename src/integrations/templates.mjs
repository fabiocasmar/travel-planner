import { parseTemplate, validateTemplate } from '../domain/template.mjs';

export async function readTemplate(file) {
  if (file.size > 1024 * 1024) throw new RangeError('Template is too large.');
  const bytes = await file.arrayBuffer();
  return parseTemplate(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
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
    const templates = script.templates ?? [script.template];
    return templates.map(validateTemplate);
  } finally {
    script.remove();
  }
}
