/** Formato de cifras para la UI (es). Los cálculos llegan como strings decimales desde el proceso principal. */
const nf = (min: number, max: number) => new Intl.NumberFormat('es-ES', { minimumFractionDigits: min, maximumFractionDigits: max, useGrouping: 'always' as never });
const N2 = nf(2, 2);
const N0 = nf(0, 0);

export const isNum = (v: unknown) => v !== undefined && v !== null && v !== '' && Number.isFinite(Number(v));

export function usd(v: string | number | null | undefined, sign = false): string {
  if (!isNum(v)) return '—';
  const n = Number(v);
  const s = N2.format(Math.abs(n));
  return `${n < 0 ? '−' : sign && n > 0 ? '+' : ''}${s} USDC`;
}

export function num(v: string | number | null | undefined, dp = 2): string {
  if (!isNum(v)) return '—';
  return nf(dp, dp).format(Number(v));
}

export function big(v: string | number | null | undefined): string {
  if (!isNum(v)) return '—';
  const n = Number(v);
  if (Math.abs(n) >= 1e6) return `${nf(1, 1).format(n / 1e6)} M`;
  if (Math.abs(n) >= 1e3) return `${nf(1, 1).format(n / 1e3)} k`;
  return N0.format(n);
}

/** Precio 0–1 como "0,420". */
export function price(v: string | number | null | undefined, dp = 3): string {
  if (!isNum(v)) return '—';
  return nf(dp, dp).format(Number(v));
}

export function pct(v: string | number | null | undefined, dp = 1, sign = false): string {
  if (!isNum(v)) return '—';
  const n = Number(v) * 100;
  return `${sign && n > 0 ? '+' : n < 0 ? '−' : ''}${nf(dp, dp).format(Math.abs(n))} %`;
}

export function utc(iso?: string | null, withDate = true): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const p = (x: number) => String(x).padStart(2, '0');
  const t = `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
  return withDate ? `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${t} UTC` : `${t} UTC`;
}

export function day(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('es-ES', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

export function ago(iso?: string | null): string {
  if (!iso) return '—';
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (s < 60) return `hace ${Math.round(s)} s`;
  if (s < 3600) return `hace ${Math.round(s / 60)} min`;
  if (s < 86400) return `hace ${Math.round(s / 3600)} h`;
  return `hace ${Math.round(s / 86400)} d`;
}

export function until(iso?: string | null): string {
  if (!iso) return '—';
  const s = (Date.parse(iso) - Date.now()) / 1000;
  if (s < 0) return 'cerrado';
  if (s < 86400) return `en ${Math.round(s / 3600)} h`;
  return `en ${Math.round(s / 86400)} d`;
}

export const STATUS_LABEL: Record<string, string> = { open: 'Abierto', closed: 'Cerrado', resolved: 'Resuelto', archived: 'Archivado', unknown: 'Desconocido' };

export const FLAG_LABEL: Record<string, string> = {
  simulated_fixture: 'Simulado',
  stale: 'Caché vencida',
  missing_prices: 'Sin precios',
  missing_book: 'Sin libro',
  crossed_book: 'Libro cruzado',
  outcome_token_mismatch: 'Tokens no emparejables',
  price_sum_off: 'Precios no suman 1',
  closed: 'Cerrado',
  not_accepting_orders: 'No acepta órdenes',
  no_rules: 'Sin reglas',
  rules_changed: 'Reglas cambiaron',
  fee_unknown: 'Comisión desconocida',
  from_cache: 'Desde caché',
};
