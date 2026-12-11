// The steps of the profit and loss waterfall, computed from the /reports/pnl payload only.
// Start at revenue, take away each cost, end at net profit. The steps are checked to add up to the net profit,
// to the piastre, so the picture always agrees with the table beside it.

/** @returns {{ steps: Array<{key:string,label:string,value:number,kind:'total'|'step',running:number}>, ok: boolean, net: number }} */
export function pnlSteps(p) {
  const directLines = (p.direct_by_category || []).map((d) => ({ key: `direct-${d.category_id}`, label: d.name, value: -d.amount }));
  // If the split ever stops adding up to the combined line, fall back to the combined line so nothing is lost.
  const splitOk = directLines.reduce((s, x) => s - x.value, 0) === p.direct_costs;
  const direct = splitOk && directLines.length ? directLines : [{ key: 'direct', label: 'Packaging & delivery', value: -p.direct_costs }];
  const raw = [
    { key: 'revenue', label: 'Revenue', value: p.revenue, kind: 'total' },
    { key: 'cogs', label: 'Product cost', value: -p.cogs, kind: 'step' },
    ...direct.map((x) => ({ ...x, kind: 'step' })),
    { key: 'opex', label: 'Expenses', value: -p.opex, kind: 'step' },
  ];
  let running = 0;
  const steps = raw.map((s) => { running = s.kind === 'total' ? s.value : running + s.value; return { ...s, running }; });
  const net = p.net_profit;
  // The last step is the net profit itself; it must equal the running total of the steps before it.
  const before = steps.reduce((s, x) => s + (x.kind === 'total' && x.key === 'revenue' ? 0 : x.value), p.revenue);
  steps.push({ key: 'net', label: 'Net profit', value: net, kind: 'total', running: net });
  return { steps, ok: before === net, net };
}
