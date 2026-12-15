import { render } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { call } from './api';
import { utc } from './format';
import { Icon, ToastHost } from './ui';
import type { AppInfo } from '../shared/contracts';
import { Overview } from './screens/Overview';
import { UpDown } from './screens/Pilot';
import { Markets } from './screens/Markets';
import { Detail } from './screens/Detail';
import { Analyzer } from './screens/Analyzer';
import { Journal } from './screens/Journal';
import { Backtest } from './screens/Backtest';
import { Measure } from './screens/Measure';
import { Settings } from './screens/Settings';
import { Lab } from './screens/Lab';
import { Verdict } from './screens/Verdict';

export type Screen = 'updown' | 'lab' | 'verdict' | 'overview' | 'markets' | 'detail' | 'analyzer' | 'journal' | 'backtest' | 'measure' | 'settings';
export interface Route { screen: Screen; marketId?: string; tokenId?: string; q?: string }
export type Nav = (r: Route) => void;

const NAV: [Screen, string, string][] = [
  ['updown', 'Up/Down', 'updown'],
  ['lab', 'Laboratorio', 'lab'],
  ['verdict', 'Veredicto', 'check'],
  ['overview', 'Resumen', 'home'],
  ['markets', 'Mercados', 'markets'],
  ['detail', 'Detalle', 'detail'],
  ['analyzer', 'Analizador', 'analyzer'],
  ['journal', 'Diario', 'journal'],
  ['backtest', 'Backtest', 'backtest'],
  ['measure', 'Medición', 'measure'],
];

interface DataStatus { source: string; last_ok_utc: string | null; last_error: string | null; last_error_utc: string | null }

function App() {
  const [route, setRoute] = useState<Route>({ screen: 'updown' });
  const [lastMarket, setLastMarket] = useState<{ marketId?: string; tokenId?: string }>({});
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [status, setStatus] = useState<DataStatus | null>(null);
  const [clock, setClock] = useState(new Date().toISOString());
  const [q, setQ] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);

  const refreshInfo = () => call<AppInfo>('app.info').then(setInfo).catch(() => {});
  const refreshStatus = () => call<{ data_status: DataStatus }>('dashboard.summary').then((d) => setStatus(d.data_status)).catch(() => {});

  useEffect(() => {
    const applyFx = () => call<Record<string, string>>('settings.get').then((st) => document.body.classList.toggle('fx', st.visual_fx !== '0')).catch(() => document.body.classList.add('fx'));
    document.body.classList.add('fx');
    applyFx();
    window.addEventListener('poly:fx', applyFx);
    refreshInfo();
    refreshStatus();
    const t1 = setInterval(() => setClock(new Date().toISOString()), 30000);
    const t2 = setInterval(refreshStatus, 20000);
    const k = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener('keydown', k);
    let deb: ReturnType<typeof setTimeout> | undefined;
    const onNet = () => { clearTimeout(deb); deb = setTimeout(refreshStatus, 150); };
    window.addEventListener('poly:net', onNet);
    return () => { clearInterval(t1); clearInterval(t2); window.removeEventListener('keydown', k); window.removeEventListener('poly:net', onNet); };
  }, []);

  const nav: Nav = (r) => {
    if (r.marketId) setLastMarket({ marketId: r.marketId, tokenId: r.tokenId });
    const filled = (r.screen === 'detail' || r.screen === 'analyzer') && !r.marketId ? { ...r, ...lastMarket } : r;
    setRoute(filled);
    setTimeout(refreshStatus, 1200);
  };

  const demo = info?.demo_mode;
  const offline = !demo && status?.last_error && (!status.last_ok_utc || (status.last_error_utc ?? '') > status.last_ok_utc);
  const title = [...NAV, ['settings', 'Ajustes', ''] as [Screen, string, string]].find((n) => n[0] === route.screen)?.[1];

  return (
    <div class="shell">
      <nav class="rail" aria-label="Navegación principal">
        <img class="brand" src="assets/mark.png" alt="POLY" title={`POLY ${info?.version ?? ''}`} />
        {NAV.map(([s, label, icon]) => (
          <button key={s} class={`rail-btn ${route.screen === s ? 'active' : ''}`} onClick={() => nav({ screen: s })} title={label}>
            <Icon name={icon} />
            {label}
          </button>
        ))}
        <div class="spacer" />
        <button class={`rail-btn ${route.screen === 'settings' ? 'active' : ''}`} onClick={() => nav({ screen: 'settings' })} title="Ajustes">
          <Icon name="settings" />
          Ajustes
        </button>
      </nav>
      <header class="topbar">
        <div class="crumb"><span style={{ fontWeight: 800, letterSpacing: '.12em', color: 'var(--text)' }}>POLY</span><span class="dim">/</span><b>{title}</b></div>
        <form class="search" onSubmit={(e) => { e.preventDefault(); nav({ screen: 'markets', q }); }}>
          <Icon name="search" size={16} />
          <input ref={searchRef} value={q} onInput={(e) => setQ((e.target as HTMLInputElement).value)} placeholder="Buscar eventos y mercados…" aria-label="Buscar mercados" />
          <span class="kbd">Ctrl K</span>
        </form>
        <div class="top-right">
          {demo ? (
            <span class="pill" title="Modo demostración: datos simulados"><span class="dot sim" />Datos simulados</span>
          ) : offline ? (
            <span class="pill" title={status?.last_error ?? ''}><span class="dot off" />Sin conexión</span>
          ) : (
            <span class="pill" title={status?.last_ok_utc ? `Última respuesta correcta ${utc(status.last_ok_utc)}` : 'Aún sin consultas'}><span class="dot live" />API pública · sólo lectura</span>
          )}
          <span class="clock">{utc(clock)}</span>
          <button class="btn primary sm" onClick={() => nav({ screen: 'analyzer' })}><Icon name="plus" />Nuevo análisis</button>
        </div>
      </header>
      <div class="main-wrap">
      {demo && <div class="sim-banner">⚠ DATOS SIMULADOS — MODO DEMOSTRACIÓN · NINGÚN DATO CORRESPONDE A MERCADOS REALES</div>}
      <main class="main">
        <div class="page">
          {route.screen === 'updown' && <UpDown nav={nav} />}
          {route.screen === 'lab' && <Lab />}
          {route.screen === 'verdict' && <Verdict />}
          {route.screen === 'overview' && <Overview nav={nav} />}
          {route.screen === 'markets' && <Markets nav={nav} initialQ={route.q} />}
          {route.screen === 'detail' && <Detail nav={nav} marketId={route.marketId} />}
          {route.screen === 'analyzer' && <Analyzer nav={nav} marketId={route.marketId} tokenId={route.tokenId} />}
          {route.screen === 'journal' && <Journal nav={nav} />}
          {route.screen === 'backtest' && <Backtest />}
          {route.screen === 'measure' && <Measure />}
          {route.screen === 'settings' && <Settings info={info} onInfo={(i) => { setInfo(i); refreshStatus(); }} />}
        </div>
      </main>
      </div>
    </div>
  );
}

render(<ToastHost><App /></ToastHost>, document.getElementById('root')!);
