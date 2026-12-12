// Collection dashboard metrics.
export function collectionSummary(payments, date) {
  const counted = payments.filter((p) => p.status !== 'FAILED' && p.paidAt.slice(0, 10) === date);
  return {
    date,
    count: counted.length,
    total: counted.reduce((sum, p) => sum + p.amount, 0),
  };
}
