import fs from 'node:fs';

const config = JSON.parse(fs.readFileSync(new URL('../data/config.json', import.meta.url)));

export function sendWhatsApp(customer, templateName, settings = config.whatsapp) {
  const template = settings.templates[templateName];
  if (!template) return { sent: false, reason: 'UNKNOWN_TEMPLATE' };
  if (template.status !== 'APPROVED') {
    return { sent: false, reason: 'TEMPLATE_NOT_APPROVED', templateStatus: template.status };
  }
  if (!customer.whatsappOptIn) return { sent: false, reason: 'NO_OPT_IN' };
  return { sent: true };
}
