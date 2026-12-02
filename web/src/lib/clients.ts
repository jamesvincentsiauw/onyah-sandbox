import { dateShort, weekday } from './format';
import type { PriceLine, Rate } from './types';

// The SDE pair from the price list: one is charged on weekdays, the other replaces it on Saturday
// and Sunday. Mirrors domain.PriceEntry in the API so the preview matches what gets saved.
export const SDE = 'sde';
export const WEEKEND_SDE = 'weekend_sde';

export const isWeekend = (ymd: string) => weekday(ymd) >= 5;

export function periodLabel(p: { start: string; end: string }): string {
  return `${dateShort(p.start)} s.d. ${dateShort(p.end)}`;
}

export type Preview = { lines: PriceLine[]; total: number; error: string | null };

export function priceEntry(date: string, base: string, addons: string[], rates: Rate[]): Preview {
  const byCode = new Map(rates.filter((r) => r.active).map((r) => [r.code, r]));
  const b = byCode.get(base);
  if (!b || b.kind !== 'base') return { lines: [], total: 0, error: base ? `Jenis "${base}" gak ada di price list` : 'Pilih jenisnya dulu' };
  const lines: PriceLine[] = [{ code: b.code, label: b.label, amount: b.amount }];
  const seen = new Set<string>();
  for (let code of addons) {
    if (code === SDE || code === WEEKEND_SDE) {
      code = date && isWeekend(date) && byCode.has(WEEKEND_SDE) ? WEEKEND_SDE : SDE;
    }
    if (seen.has(code)) continue;
    const a = byCode.get(code);
    if (!a || a.kind !== 'addon') return { lines: [], total: 0, error: `Tambahan "${code}" gak ada di price list` };
    seen.add(code);
    lines.push({ code: a.code, label: a.label, amount: a.amount });
  }
  return { lines, total: lines.reduce((s, l) => s + l.amount, 0), error: null };
}

// Addon checkboxes: Weekend SDE is never ticked on its own, it is SDE on a weekend date.
export function addonChoices(rates: Rate[]): Rate[] {
  const active = rates.filter((r) => r.active && r.kind === 'addon');
  const hasSde = active.some((r) => r.code === SDE);
  return active.filter((r) => !(hasSde && r.code === WEEKEND_SDE)).sort((a, b) => a.sort - b.sort);
}

export function addonLabelOn(rate: Rate, date: string, rates: Rate[]): Rate {
  if (rate.code !== SDE || !date || !isWeekend(date)) return rate;
  return rates.find((r) => r.active && r.code === WEEKEND_SDE) ?? rate;
}

export const activeOf = (rates: Rate[], kind: Rate['kind']) =>
  rates.filter((r) => r.active && r.kind === kind).sort((a, b) => a.sort - b.sort);

export const linesText = (lines: PriceLine[]) => lines.map((l) => l.label).join(' + ');
