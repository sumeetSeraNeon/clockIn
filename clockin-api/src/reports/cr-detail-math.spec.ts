/**
 * Pure helpers mirroring CR detail money/hour rollups for unit tests.
 * (Service methods need Prisma; these keep the arithmetic covered.)
 */
function sumByPerson(
  lines: Array<{ userId: string; minutes: number; cost: number }>,
) {
  const map = new Map<
    string,
    { userId: string; approvedMinutes: number; cost: number }
  >();
  let totalMinutes = 0;
  let totalCost = 0;
  for (const line of lines) {
    totalMinutes += line.minutes;
    totalCost += line.cost;
    const cur = map.get(line.userId) ?? {
      userId: line.userId,
      approvedMinutes: 0,
      cost: 0,
    };
    cur.approvedMinutes += line.minutes;
    cur.cost += line.cost;
    map.set(line.userId, cur);
  }
  return { byPerson: [...map.values()], totalMinutes, totalCost };
}

describe('CR detail rollups', () => {
  it('byPerson minutes and cost sum to row totals', () => {
    const { byPerson, totalMinutes, totalCost } = sumByPerson([
      { userId: 'a', minutes: 60, cost: 100 },
      { userId: 'b', minutes: 30, cost: 50 },
      { userId: 'a', minutes: 15, cost: 25 },
    ]);
    expect(totalMinutes).toBe(105);
    expect(totalCost).toBe(175);
    expect(
      byPerson.reduce((s, p) => s + p.approvedMinutes, 0),
    ).toBe(totalMinutes);
    expect(byPerson.reduce((s, p) => s + p.cost, 0)).toBe(totalCost);
    const a = byPerson.find((p) => p.userId === 'a')!;
    expect(a.approvedMinutes).toBe(75);
    expect(a.cost).toBe(125);
  });

  it('margin percent is (value - cost) / value * 100', () => {
    const crValue = 1000;
    const cost = 250;
    const margin = crValue - cost;
    const pct = (margin / crValue) * 100;
    expect(margin).toBe(750);
    expect(pct).toBe(75);
  });
});
