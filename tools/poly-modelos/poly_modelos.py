"""
POLY · complemento «Modelos avanzados» (opcional).

Sirve pronósticos de un modelo YA ENTRENADO (Chronos de Amazon, licencia Apache 2.0) a POLY, sólo en este
equipo: escucha en 127.0.0.1 (nunca en la red). No entrena nada, no envía datos a nadie y no opera.

  python poly_modelos.py                 → modelo amazon/chronos-3-mini en CPU (se descarga una vez, ~93 MB)
  python poly_modelos.py --modelo amazon/chronos-2
  python poly_modelos.py --falso         → sin modelo: respuestas de prueba (para comprobar la conexión)

Protocolo (JSON):
  GET  /salud      → {"ok": true, "modelo": "...", "dispositivo": "cpu", "falso": false}
  POST /pronostico {"series": [[p0, p1, ...], ...], "pasos": h, "niveles": [0.05, ...]}
                   → {"niveles": [...], "cuantiles": [[q(niveles) en el último paso] por serie], "modelo": "..."}
"""
import argparse
import json
import math
import os
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PUERTO = int(os.environ.get("POLY_MODELOS_PUERTO", "8765"))
NIVELES = [0.05, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 0.95]
MAX_SERIES = 64
MAX_LARGO = 4096
MAX_PASOS = 64


class Falso:
    """Sin modelo: cuantiles normales con la volatilidad reciente de cada serie (para probar la conexión)."""
    nombre = "falso (sin modelo)"

    def cuantiles(self, series, pasos, niveles):
        from statistics import NormalDist
        out = []
        for s in series:
            r = [math.log(s[i] / s[i - 1]) for i in range(1, len(s)) if s[i] > 0 and s[i - 1] > 0]
            sd = (sum(x * x for x in r) / max(1, len(r))) ** 0.5 or 1e-6
            out.append([s[-1] * math.exp(NormalDist().inv_cdf(q) * sd * math.sqrt(pasos)) for q in niveles])
        return out


class Chronos:
    def __init__(self, modelo):
        import numpy as np  # noqa: F401
        import torch
        from chronos import BaseChronosPipeline
        self.torch = torch
        self.nombre = modelo
        self.p = BaseChronosPipeline.from_pretrained(modelo, device_map="cpu", torch_dtype=torch.float32)

    def cuantiles(self, series, pasos, niveles):
        import numpy as np
        entradas = [self.torch.tensor(np.asarray(s, dtype=np.float32)) for s in series]
        q, _ = self.p.predict_quantiles(entradas, prediction_length=pasos, quantile_levels=list(niveles))
        out = []
        for t in q:
            a = t.detach().cpu().numpy() if hasattr(t, "detach") else np.asarray(t)
            a = a.reshape(-1, a.shape[-1])  # (pasos, niveles) aunque venga con eje de variables
            out.append([float(v) for v in a[-1]])
        return out


def servir(motor):
    class H(BaseHTTPRequestHandler):
        def _json(self, code, obj):
            b = json.dumps(obj).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(b)))
            self.end_headers()
            self.wfile.write(b)

        def log_message(self, *a):
            pass

        def do_GET(self):
            if self.path == "/salud":
                return self._json(200, {"ok": True, "modelo": motor.nombre, "dispositivo": "cpu", "falso": isinstance(motor, Falso)})
            self._json(404, {"error": "ruta no encontrada"})

        def do_POST(self):
            if self.path != "/pronostico":
                return self._json(404, {"error": "ruta no encontrada"})
            try:
                n = int(self.headers.get("Content-Length", "0"))
                if n > 8_000_000:
                    return self._json(413, {"error": "petición demasiado grande"})
                d = json.loads(self.rfile.read(n) or b"{}")
                series = d.get("series") or []
                pasos = int(d.get("pasos", 1))
                niveles = [float(x) for x in d.get("niveles", NIVELES)]
                if not (1 <= len(series) <= MAX_SERIES) or not (1 <= pasos <= MAX_PASOS):
                    return self._json(400, {"error": "series o pasos fuera de rango"})
                series = [[float(v) for v in s][-MAX_LARGO:] for s in series]
                if any(len(s) < 16 or min(s) <= 0 for s in series):
                    return self._json(400, {"error": "cada serie necesita al menos 16 precios positivos"})
                t0 = time.time()
                q = motor.cuantiles(series, pasos, niveles)
                self._json(200, {"niveles": niveles, "cuantiles": q, "modelo": motor.nombre, "segundos": round(time.time() - t0, 3)})
            except Exception as e:  # nunca se cae: POLY sigue sin el complemento
                self._json(500, {"error": str(e)[:300]})

    srv = ThreadingHTTPServer(("127.0.0.1", PUERTO), H)
    print(f"POLY · Modelos avanzados: {motor.nombre} escuchando en http://127.0.0.1:{PUERTO} (sólo este equipo). Ctrl+C para salir.", flush=True)
    srv.serve_forever()


def main():
    ap = argparse.ArgumentParser(description="POLY · complemento de modelos ya entrenados (sólo local)")
    ap.add_argument("--modelo", default=os.environ.get("POLY_MODELO", "amazon/chronos-3-mini"))
    ap.add_argument("--falso", action="store_true", help="sin modelo: respuestas de prueba")
    a = ap.parse_args()
    if a.falso:
        motor = Falso()
    else:
        print(f"Cargando {a.modelo} (la primera vez se descarga de Hugging Face)…", flush=True)
        try:
            motor = Chronos(a.modelo)
        except Exception as e:
            print(f"No se pudo cargar el modelo: {e}", file=sys.stderr)
            sys.exit(1)
    servir(motor)


if __name__ == "__main__":
    main()
