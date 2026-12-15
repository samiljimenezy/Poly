/** Componentes de interfaz reutilizables (sin lógica financiera). */
import type { ComponentChildren, JSX } from 'preact';
import { createContext } from 'preact';
import { useCallback, useContext, useEffect, useRef, useState } from 'preact/hooks';
import { ago, FLAG_LABEL, usd, utc } from './format';

// ---------------- Iconos (trazos propios, 24×24) ----------------
const P = (d: string) => <path d={d} />;
const icons: Record<string, JSX.Element> = {
  lab: <>{P('M9 3h6')}{P('M10 3v6L4.5 18.5A1.7 1.7 0 0 0 6 21h12a1.7 1.7 0 0 0 1.5-2.5L14 9V3')}{P('M7 15h10')}</>,
  home: <>{P('M4 10.5 12 4l8 6.5V20a1 1 0 0 1-1 1h-5v-6h-4v6H5a1 1 0 0 1-1-1z')}</>,
  updown: <>{P('M7 20V5')}{P('m3 9 4-4 4 4')}{P('M17 4v15')}{P('m13 15 4 4 4-4')}</>,
  markets: <>{P('M4 19h16')}{P('M7 16V9')}{P('M12 16V5')}{P('M17 16v-4')}</>,
  detail: <>{P('M6 3h9l4 4v14H6z')}{P('M14 3v5h5')}{P('M9 12h7M9 16h7')}</>,
  analyzer: <>{P('M5 3h14v18H5z')}{P('M8 7h8v3H8z')}{P('M8 14h1M12 14h1M16 14h0M8 17.5h1M12 17.5h1')}</>,
  journal: <>{P('M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3z')}{P('M5 17a3 3 0 0 1 3-3h11')}</>,
  backtest: <>{P('M9 3h6M10 3v6l-5 9a2 2 0 0 0 1.8 3h10.4a2 2 0 0 0 1.8-3l-5-9V3')}{P('M7.5 15h9')}</>,
  measure: <>{P('M4 18a8 8 0 1 1 16 0')}{P('m12 18 4-6')}</>,
  settings: <>{P('M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z')}{P('M19.4 13a7.6 7.6 0 0 0 0-2l2-1.5-2-3.4-2.3 1a7.4 7.4 0 0 0-1.7-1L15 3.6h-4l-.4 2.5a7.4 7.4 0 0 0-1.7 1l-2.3-1-2 3.4 2 1.5a7.6 7.6 0 0 0 0 2l-2 1.5 2 3.4 2.3-1a7.4 7.4 0 0 0 1.7 1l.4 2.5h4l.4-2.5a7.4 7.4 0 0 0 1.7-1l2.3 1 2-3.4z')}</>,
  search: <>{P('M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14z')}{P('m20 20-4-4')}</>,
  star: <>{P('m12 3.5 2.6 5.4 5.9.8-4.3 4.1 1 5.8-5.2-2.8-5.2 2.8 1-5.8-4.3-4.1 5.9-.8z')}</>,
  starFill: <path d="m12 3.5 2.6 5.4 5.9.8-4.3 4.1 1 5.8-5.2-2.8-5.2 2.8 1-5.8-4.3-4.1 5.9-.8z" fill="currentColor" />,
  ext: <>{P('M14 4h6v6')}{P('M20 4 11 13')}{P('M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5')}</>,
  refresh: <>{P('M20 11a8 8 0 1 0-2.3 5.7')}{P('M20 4v7h-7')}</>,
  warn: <>{P('M12 3 2 20h20z')}{P('M12 10v4M12 17v.5')}</>,
  info: <>{P('M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z')}{P('M12 11v5M12 8v.5')}</>,
  up: <>{P('m6 14 6-6 6 6')}</>,
  down: <>{P('m6 10 6 6 6-6')}</>,
  check: <>{P('m5 12 5 5 9-10')}</>,
  x: <>{P('M6 6l12 12M18 6 6 18')}</>,
  plus: <>{P('M12 5v14M5 12h14')}</>,
  play: <>{P('M7 5v14l11-7z')}</>,
  download: <>{P('M12 4v11')}{P('m7 10 5 5 5-5')}{P('M5 20h14')}</>,
  upload: <>{P('M12 20V9')}{P('m7 14 5-5 5 5')}{P('M5 4h14')}</>,
  folder: <>{P('M3 6a1 1 0 0 1 1-1h5l2 2h9a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z')}</>,
  offline: <>{P('M2 8.5a15 15 0 0 1 20 0')}{P('M5.5 12a10 10 0 0 1 13 0')}{P('M9 15.5a5 5 0 0 1 6 0')}{P('M3 3l18 18')}</>,
  db: <>{P('M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3z')}{P('M4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6')}{P('M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3')}</>,
};

export function Icon({ name, size }: { name: keyof typeof icons | string; size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size ?? 18} height={size ?? 18} fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      {icons[name] ?? icons.info}
    </svg>
  );
}

// ---------------- Toasts ----------------
type ToastT = { id: number; msg: string; err?: boolean };
const ToastCtx = createContext<(msg: string, err?: boolean) => void>(() => {});
export const useToast = () => useContext(ToastCtx);

export function ToastHost({ children }: { children: ComponentChildren }) {
  const [list, setList] = useState<ToastT[]>([]);
  const push = useCallback((msg: string, err?: boolean) => {
    const id = Date.now() + Math.random();
    setList((l) => [...l, { id, msg, err }]);
    setTimeout(() => setList((l) => l.filter((t) => t.id !== id)), err ? 7000 : 3500);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div class="toasts" role="status">
        {list.map((t) => <div key={t.id} class={`toast ${t.err ? 'err' : ''}`}>{t.msg}</div>)}
      </div>
    </ToastCtx.Provider>
  );
}

// ---------------- Async ----------------
export function useAsync<T>(fn: () => Promise<T>, deps: unknown[]) {
  const [state, setState] = useState<{ loading: boolean; data?: T; error?: string }>({ loading: true });
  const seq = useRef(0);
  const run = useCallback(() => {
    const n = ++seq.current;
    setState((s) => ({ ...s, loading: true, error: undefined }));
    fn().then(
      (data) => n === seq.current && setState({ loading: false, data }),
      (e: Error) => n === seq.current && setState((s) => ({ loading: false, data: s.data, error: e.message })),
    );
  }, deps); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(run, [run]);
  return { ...state, reload: run };
}

// ---------------- Primitivas ----------------
export function Card({ title, sub, right, children, class: cls }: { title?: ComponentChildren; sub?: ComponentChildren; right?: ComponentChildren; children: ComponentChildren; class?: string }) {
  return (
    <section class={`card ${cls ?? ''}`}>
      {(title || right) && (
        <div class="card-h">
          <h3>{title}{sub && <span class="sub">{sub}</span>}</h3>
          {right && <div class="row">{right}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

export function PageHeader({ title, sub, children }: { title: string; sub: string; children?: ComponentChildren }) {
  return (
    <div class="ph">
      <div>
        <h1>{title}</h1>
        <p>{sub}</p>
      </div>
      <div class="ph-meta">{children}</div>
    </div>
  );
}

export function Badge({ tone, children, title }: { tone?: 'acc' | 'pos' | 'neg' | 'warn' | 'solid'; children: ComponentChildren; title?: string }) {
  return <span class={`badge ${tone ?? ''}`} title={title}>{children}</span>;
}

export function Notice({ tone, children, icon }: { tone?: 'warn' | 'neg' | 'acc'; children: ComponentChildren; icon?: string }) {
  return (
    <div class={`notice ${tone ?? ''}`}>
      <Icon name={icon ?? (tone === 'neg' || tone === 'warn' ? 'warn' : 'info')} />
      <div>{children}</div>
    </div>
  );
}

export function Empty({ icon, title, children }: { icon?: string; title: string; children?: ComponentChildren }) {
  return (
    <div class="empty">
      <Icon name={icon ?? 'info'} size={34} />
      <h4>{title}</h4>
      {children && <div class="small">{children}</div>}
    </div>
  );
}

export function Loading({ rows = 4 }: { rows?: number }) {
  return (
    <div class="stack" aria-busy="true">
      {Array.from({ length: rows }, (_, i) => <div key={i} class="skeleton" style={{ width: `${90 - i * 12}%` }} />)}
    </div>
  );
}

export function ErrorBox({ error, onRetry }: { error: string; onRetry?: () => void }) {
  const offline = /conexión|ENOTFOUND|network|tiempo agotado|fetch failed/i.test(error);
  return (
    <Notice tone="neg" icon={offline ? 'offline' : 'warn'}>
      <b>{offline ? 'Sin conexión con la fuente' : 'Error'}</b> — {error}
      {offline && <div class="small mt">Puedes activar el modo demostración (datos simulados) en Ajustes para explorar sin internet. Los datos simulados siempre se etiquetan.</div>}
      {onRetry && <div class="mt"><button class="btn sm" onClick={onRetry}><Icon name="refresh" />Reintentar</button></div>}
    </Notice>
  );
}

export function SignTag({ v }: { v: number | string | null | undefined }) {
  const n = Number(v);
  if (!Number.isFinite(n) || n === 0) return <span class="dim">●</span>;
  return n > 0 ? <span class="pos" title="positivo">▲</span> : <span class="neg" title="negativo">▼</span>;
}

/** Sello de procedencia: fuente, captura, antigüedad y caché. */
export function DataStamp({ source, captured, fromCache, stale, expires }: { source: string; captured?: string; fromCache?: boolean; stale?: boolean; expires?: string }) {
  const sim = source === 'fixture-simulado';
  const ageMin = captured ? (Date.now() - Date.parse(captured)) / 60000 : 0;
  return (
    <div class="row wrap">
      <span class="pill" title="Fuente de los datos">
        <span class={`dot ${sim ? 'sim' : stale ? 'off' : 'live'}`} />
        {sim ? 'SIMULADO' : source}
      </span>
      <span class="pill" title={captured ? `Capturado ${utc(captured)}` : ''}>Capturado {utc(captured, false)} · {ago(captured)}</span>
      {fromCache && !stale && <Badge title={expires ? `Expira ${utc(expires)}` : ''}>caché · expira {utc(expires, false)}</Badge>}
      {stale && <Badge tone="neg">▼ caché vencida (sin conexión)</Badge>}
      {!stale && ageMin > 5 && <Badge tone="warn">dato de {Math.round(ageMin)} min</Badge>}
    </div>
  );
}

export function Flags({ flags }: { flags: string[] }) {
  if (!flags?.length) return null;
  const tone = (f: string) => (['stale', 'crossed_book', 'outcome_token_mismatch', 'rules_changed'].includes(f) ? 'neg' : ['simulated_fixture', 'fee_unknown', 'missing_book', 'price_sum_off', 'no_rules'].includes(f) ? 'warn' : undefined);
  return <div class="row wrap">{flags.map((f) => <Badge key={f} tone={tone(f) as never}>{FLAG_LABEL[f] ?? f}</Badge>)}</div>;
}

export function Field({ label, hint, children }: { label: string; hint?: ComponentChildren; children: ComponentChildren }) {
  return (
    <div class="field">
      <label>{label}</label>
      {children}
      {hint && <div class="hint">{hint}</div>}
    </div>
  );
}

export function Seg<T extends string>({ value, options, onChange }: { value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <div class="seg" role="tablist">
      {options.map(([v, l]) => <button key={v} type="button" class={v === value ? 'on' : ''} onClick={() => onChange(v)}>{l}</button>)}
    </div>
  );
}

export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ComponentChildren }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return (
    <div class="modal-bg" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div class="modal" role="dialog" aria-label={title}>
        <h3>{title}</h3>
        {children}
      </div>
    </div>
  );
}

// ---------------- Gráficos SVG ligeros ----------------
export function Gauge({ value, label, sub }: { value: number | null; label: string; sub?: string }) {
  const v = value === null || !Number.isFinite(value) ? null : Math.max(0, Math.min(1, value));
  const r = 52;
  const len = Math.PI * r;
  return (
    <div style={{ textAlign: 'center' }}>
      <svg viewBox="0 0 140 84" width="150" height="90" class="chart" style={{ margin: '0 auto' }}>
        <path d={`M ${70 - r} 74 A ${r} ${r} 0 0 1 ${70 + r} 74`} fill="none" stroke="var(--surface-3)" stroke-width="10" stroke-linecap="round" />
        {v !== null && <path d={`M ${70 - r} 74 A ${r} ${r} 0 0 1 ${70 + r} 74`} fill="none" stroke="var(--accent)" stroke-width="10" stroke-linecap="round" stroke-dasharray={`${len * v} ${len}`} />}
        <text x="70" y="70" text-anchor="middle" fill="var(--text)" font-size="20" font-weight="700">{label}</text>
      </svg>
      {sub && <div class="tiny dim">{sub}</div>}
    </div>
  );
}

export function Spark({ values, height = 54 }: { values: number[]; height?: number }) {
  if (values.length < 2) return <div class="tiny dim" style={{ height }}>Sin serie suficiente</div>;
  const w = 300;
  const min = Math.min(...values, 0);
  const max = Math.max(...values, 0);
  const sx = (i: number) => (i / (values.length - 1)) * w;
  const sy = (v: number) => height - 4 - ((v - min) / (max - min || 1)) * (height - 8);
  const d = values.map((v, i) => `${i ? 'L' : 'M'}${sx(i).toFixed(1)},${sy(v).toFixed(1)}`).join('');
  return (
    <svg viewBox={`0 0 ${w} ${height}`} preserveAspectRatio="none" class="chart" style={{ height }}>
      <defs><linearGradient id="spk" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="var(--accent)" stop-opacity=".28" /><stop offset="1" stop-color="var(--accent)" stop-opacity="0" /></linearGradient></defs>
      <path d={`${d}L${w},${height}L0,${height}Z`} fill="url(#spk)" />
      <path d={d} fill="none" stroke="var(--accent)" stroke-width="2" vector-effect="non-scaling-stroke" />
      <line x1="0" x2={w} y1={sy(0)} y2={sy(0)} stroke="var(--line-2)" stroke-dasharray="3 3" vector-effect="non-scaling-stroke" />
    </svg>
  );
}

export interface Series { name: string; color: string; points: { x: number; y: number }[] }

/** Gráfico de líneas con ejes. x = epoch segundos. */
export function LineChart({ series, height = 240, yMin, yMax, yFmt, xFmt }: { series: Series[]; height?: number; yMin?: number; yMax?: number; yFmt?: (v: number) => string; xFmt?: (v: number) => string }) {
  const [hover, setHover] = useState<number | null>(null);
  const all = series.flatMap((s) => s.points);
  if (all.length < 2) return <Empty title="Histórico insuficiente" icon="markets">La fuente no proporciona suficientes puntos para este intervalo.</Empty>;
  const W = 760, H = height, L = 46, R = 12, T = 10, B = 26;
  const xs = all.map((p) => p.x), ys = all.map((p) => p.y);
  const x0 = Math.min(...xs), x1 = Math.max(...xs);
  const y0 = yMin ?? Math.min(...ys), y1 = yMax ?? Math.max(...ys);
  const sx = (x: number) => L + ((x - x0) / (x1 - x0 || 1)) * (W - L - R);
  const sy = (y: number) => T + (1 - (y - y0) / (y1 - y0 || 1)) * (H - T - B);
  const ticks = 4;
  const fy = yFmt ?? ((v: number) => v.toFixed(2));
  const fx = xFmt ?? ((v: number) => new Date(v * 1000).toLocaleDateString('es-ES', { day: '2-digit', month: 'short', timeZone: 'UTC' }));
  const base = series[0]!.points;
  const hp = hover !== null ? base[hover] : undefined;
  return (
    <div>
      <svg viewBox={`0 0 ${W} ${H}`} class="chart" onMouseLeave={() => setHover(null)}
        onMouseMove={(e) => {
          const rect = (e.currentTarget as SVGSVGElement).getBoundingClientRect();
          const x = ((e.clientX - rect.left) / rect.width) * W;
          let best = 0, bd = Infinity;
          base.forEach((p, i) => { const d = Math.abs(sx(p.x) - x); if (d < bd) { bd = d; best = i; } });
          setHover(best);
        }}>
        {Array.from({ length: ticks + 1 }, (_, i) => {
          const v = y0 + ((y1 - y0) * i) / ticks;
          return <g key={i}><line class="grid-l" x1={L} x2={W - R} y1={sy(v)} y2={sy(v)} /><text class="axis-t" x={L - 6} y={sy(v) + 3} text-anchor="end">{fy(v)}</text></g>;
        })}
        {[0, 0.5, 1].map((f) => { const xv = x0 + (x1 - x0) * f; return <text key={f} class="axis-t" x={sx(xv)} y={H - 6} text-anchor={f === 0 ? 'start' : f === 1 ? 'end' : 'middle'}>{fx(xv)}</text>; })}
        {series.map((s) => (
          <path key={s.name} d={s.points.map((p, i) => `${i ? 'L' : 'M'}${sx(p.x).toFixed(1)},${sy(p.y).toFixed(1)}`).join('')} fill="none" stroke={s.color} stroke-width="2" />
        ))}
        {hp && <g><line x1={sx(hp.x)} x2={sx(hp.x)} y1={T} y2={H - B} stroke="var(--line-2)" /><circle cx={sx(hp.x)} cy={sy(hp.y)} r="4" fill="var(--accent)" /></g>}
      </svg>
      <div class="row between">
        <div class="legend">{series.map((s) => <span key={s.name}><i style={{ background: s.color }} />{s.name}</span>)}</div>
        {hp && <span class="small muted">{new Date(hp.x * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC · {series.map((s) => `${s.name}: ${fy(s.points[hover!]?.y ?? NaN)}`).join(' · ')}</span>}
      </div>
    </div>
  );
}

export function Bars({ items, height = 150, fmt }: { items: { label: string; value: number; tone?: 'pos' | 'neg' }[]; height?: number; fmt?: (v: number) => string }) {
  if (!items.length) return <Empty title="Sin datos" />;
  const W = 600, H = height, B = 22, T = 14;
  const max = Math.max(...items.map((i) => Math.abs(i.value)), 1);
  const hasNeg = items.some((i) => i.value < 0);
  const zero = hasNeg ? T + (H - T - B) / 2 : H - B;
  const scale = hasNeg ? (H - T - B) / 2 : H - T - B;
  const bw = (W / items.length) * 0.62;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} class="chart">
      <line x1="0" x2={W} y1={zero} y2={zero} stroke="var(--line-2)" />
      {items.map((it, i) => {
        const x = (W / items.length) * i + (W / items.length - bw) / 2;
        const h = (Math.abs(it.value) / max) * scale;
        const y = it.value >= 0 ? zero - h : zero;
        const col = it.tone === 'neg' ? 'var(--neg)' : it.tone === 'pos' ? 'var(--pos)' : 'var(--accent)';
        return (
          <g key={i}>
            <rect x={x} y={y} width={bw} height={Math.max(h, 1)} rx="3" fill={col} opacity=".85" />
            {it.value !== 0 && <text class="axis-t" x={x + bw / 2} y={it.value >= 0 ? y - 3 : y + h + 11} text-anchor="middle">{fmt ? fmt(it.value) : it.value}</text>}
            <text class="axis-t" x={x + bw / 2} y={H - 6} text-anchor="middle">{it.label}</text>
          </g>
        );
      })}
    </svg>
  );
}

/** Diagrama de fiabilidad (calibración): previsión media vs frecuencia observada por tramo. */
export function Reliability({ buckets }: { buckets: { from: number; to: number; n: number; mean_forecast: number; observed: number }[] }) {
  const S = 220, P = 28;
  const sc = (v: number) => P + v * (S - 2 * P);
  const sy = (v: number) => S - P - v * (S - 2 * P);
  return (
    <svg viewBox={`0 0 ${S} ${S}`} class="chart" style={{ maxWidth: 260 }}>
      <rect x={P} y={P} width={S - 2 * P} height={S - 2 * P} fill="none" stroke="var(--line)" />
      <line x1={sc(0)} y1={sy(0)} x2={sc(1)} y2={sy(1)} stroke="var(--line-2)" stroke-dasharray="4 4" />
      {buckets.filter((b) => b.n > 0).map((b, i) => (
        <g key={i}>
          <circle cx={sc(b.mean_forecast)} cy={sy(b.observed)} r={Math.min(4 + b.n, 12)} fill="var(--accent)" fill-opacity=".35" stroke="var(--accent)" />
          <text class="axis-t" x={sc(b.mean_forecast)} y={sy(b.observed) - 10} text-anchor="middle">n={b.n}</text>
        </g>
      ))}
      <text class="axis-t" x={S / 2} y={S - 6} text-anchor="middle">Tu probabilidad</text>
      <text class="axis-t" x={10} y={S / 2} text-anchor="middle" transform={`rotate(-90 10 ${S / 2})`}>Frecuencia real</text>
      {[0, 0.5, 1].map((v) => <text key={v} class="axis-t" x={sc(v)} y={S - P + 12} text-anchor="middle">{v}</text>)}
    </svg>
  );
}

/** Importe grande con unidad pequeña (para KPIs). */
export function Money({ v, sign }: { v: string | number | null | undefined; sign?: boolean }) {
  const s = usd(v, sign);
  if (s === '—') return <span>—</span>;
  return <span class="money">{s.replace(' USDC', '')}<small>USDC</small></span>;
}

/** Re-dispara una animación de destello cada vez que cambia `k`. */
export function Flash({ k, children, class: cls }: { k: string | number | null | undefined; children: ComponentChildren; class?: string }) {
  return <span key={String(k)} class={`flash ${cls ?? ''}`}>{children}</span>;
}
