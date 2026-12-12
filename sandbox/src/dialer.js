import fs from 'node:fs';

const config = JSON.parse(fs.readFileSync(new URL('../data/config.json', import.meta.url)));

const minutes = (hhmm) => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};

// time is local IST "HH:MM"
export function canCall(time, settings = config.dialer) {
  const now = minutes(time);
  if (now < minutes(settings.callWindowStart) || now >= minutes(settings.callWindowEnd)) {
    return {
      allowed: false,
      reason: 'OUTSIDE_PERMITTED_WINDOW',
      window: `${settings.callWindowStart}-${settings.callWindowEnd} IST`,
    };
  }
  return { allowed: true };
}

export function buildQueue(accounts, customers) {
  return accounts
    .map((a) => ({ ...a, phone: customers.find((c) => c.id === a.customerId)?.phone }))
    .filter((a) => a.phone)
    .sort((a, b) => b.overdueDays - a.overdueDays);
}
