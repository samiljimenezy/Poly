import { useEffect, useState } from 'preact/hooks';
import type { VerdictReport } from '../../shared/contracts';
import { call } from '../api';
import { num, pct, utc } from '../format';
import { Badge, Card, Icon, Notice, PageHeader, useToast } from '../ui';

const TONE: Record<string, 'pos' | 'neg' | 'warn' | undefined> = { verde: 'pos', rojo: 'neg', gris: undefined, pendiente: 'warn' };

export function Verdict() {
  const toast = useToast();
  const [r, setR] = useState<VerdictReport | null>(null);
  const load = () => { call<VerdictReport>('verdict.report').then(setR).catch((e) => toast((e as Error).message, true)); };
  useEffect(() => { load(); const t = setInterval(load, 30000); return () => clearInterval(t); }, []);
  if (!r) return null;
  const done = r.criteria.filter((c) => c.ok).length;
  const apply = async () => {
    try { const x = await call<{ done: string }>('verdict.apply'); toast(x.done); load(); } catch (e) { toast((e as Error).message, true); }
  };
  const exp = async (format: 'md' | 'json') => {
    try { const x = await call<{ path: string } | null>('verdict.export', { format }); if (x) toast(`Exportado: ${x.path}`); } catch (e) { toast((e as Error).message, true); }
  };
  return (
    <div class="stack" style={{ gap: 16 }} data-testid="verdict">
      <PageHeader title="Veredicto" sub="¿POLY va por delante de Polymarket? La respuesta sale de los datos: Laboratorio, marcador en vivo y torneo de pilotos. Nunca recomienda dinero real.">
        <Badge tone={TONE[r.state]}>{r.state === 'pendiente' ? `${done} de ${r.criteria.length} condiciones` : r.state}</Badge>
      </PageHeader>
      {r.data_mode === 'simulado' && <Notice tone="warn">Modo demostración: el veredicto se calcula con datos SIMULADOS y no dice nada del mercado real.</Notice>}
      <Card title={r.headline} right={<div class="row" style={{ gap: 6 }}><button class="btn sm" onClick={() => exp('md')}><Icon name="export" />Informe</button><button class="btn sm" onClick={() => exp('json')}><Icon name="export" />JSON</button></div>}>
        <div class="small">{r.text}</div>
        <div class="mt stack" style={{ gap: 8 }}>
          {r.criteria.map((c) => (
            <div key={c.key}>
              <div class="row between"><span class="small">{c.ok ? '✅' : '⏳'} {c.label}</span><span class="tiny dim">{c.detail}</span></div>
              <div class="probbar" style={{ height: 6, marginTop: 4 }}><div class="progress-fill" style={{ width: `${c.progress * 100}%`, height: '100%', borderRadius: 6, background: c.ok ? 'var(--pos)' : 'var(--accent)' }} /></div>
            </div>
          ))}
        </div>
      </Card>
      <div class="grid g3" style={{ gap: 12 }}>
        <Card title="En vivo contra Polymarket">
          {r.live.n ? (
            <div class="small">{r.live.n} casos · aciertos POLY <b>{pct(r.live.poly_accuracy, 1)}</b> vs Polymarket <b>{pct(r.live.market_accuracy, 1)}</b> · mejora z = {num(r.live.gain_z, 1)}</div>
          ) : <div class="small dim">Sin casos comparados todavía.</div>}
        </Card>
        <Card title="Laboratorio (historia)">
          {r.lab ? <div class="small"><Badge tone={TONE[r.lab.verdict]}>{r.lab.verdict}</Badge> {r.lab.days} días · {utc(r.lab.created_at_utc)}<div class="tiny dim mt">{r.lab.text}</div></div> : <div class="small dim">Sin análisis. Ve a Laboratorio.</div>}
        </Card>
        <Card title="Mejor piloto del torneo">
          {r.best_pilot ? <div class="small"><Badge tone={TONE[r.best_pilot.light]}>{r.best_pilot.light}</Badge> {r.best_pilot.name} · {r.best_pilot.resolved} compras · {num(r.best_pilot.pnl, 2)} USDC ficticios{r.best_pilot.roi !== null ? ` · ${pct(r.best_pilot.roi, 1, true)} por USD` : ''}</div> : <div class="small dim">Sin torneo.</div>}
        </Card>
      </div>
      <Card title="Recomendación">
        <div class="small">{r.recommendation.text}</div>
        {r.recommendation.action !== 'esperar' && <button class="btn primary mt" onClick={apply}>Aplicar recomendación al piloto (dinero ficticio)</button>}
        <div class="tiny dim mt">Días sin errores graves (últimos 14): {r.error_days.map((d) => `${d.day.slice(5)}: ${d.errors}`).join(' · ')}</div>
      </Card>
    </div>
  );
}
