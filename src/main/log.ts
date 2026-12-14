/** Log local simple con rotación por tamaño. No registra datos personales ni secretos (no los hay en V1). */
import fs from 'node:fs';
import path from 'node:path';

export function createLogger(dir: string) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'poly.log');
  return (level: 'info' | 'warn' | 'error', msg: string) => {
    try {
      if (fs.existsSync(file) && fs.statSync(file).size > 1_000_000) fs.renameSync(file, path.join(dir, 'poly.1.log'));
      fs.appendFileSync(file, `${new Date().toISOString()} [${level}] ${msg.replace(/\s+/g, ' ').slice(0, 1000)}\n`);
    } catch {
      /* el log nunca debe tumbar la app */
    }
  };
}
