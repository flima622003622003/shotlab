// Séries temporais limpas a partir das detecções brutas (porte de shotlab/rastreio.py).
// pose[t][k] = [x, y] ou null ; bola[t] = [cx, cy, largura] ou null
import { PONTOS } from "./pontos.js";

export const NOMES = Object.keys(PONTOS);
export const IDX = Object.fromEntries(NOMES.map((n, i) => [n, i]));
const VIS_MIN = 0.5;

const mediana = (v) => {
  const s = [...v].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

export function poseParaArray(poses) {
  const bruto = poses.map((p) => NOMES.map((nome) => {
    if (!p || !p[nome]) return null;
    const [x, y, v] = p[nome];
    return v >= VIS_MIN ? [x, y] : null;
  }));
  // suavização por mediana (janela 5), só onde há ponto
  const n = bruto.length, saida = [];
  for (let t = 0; t < n; t++) {
    saida.push(bruto[t].map((pt, k) => {
      if (!pt) return null;
      const xs = [], ys = [];
      for (let u = Math.max(0, t - 2); u <= Math.min(n - 1, t + 2); u++) {
        const q = bruto[u][k];
        if (q) { xs.push(q[0]); ys.push(q[1]); }
      }
      return [mediana(xs), mediana(ys)];
    }));
  }
  return saida;
}

export function rastrearBola(candidatos, fps, maxFalhaInterp = 6) {
  const n = candidatos.length, bola = new Array(n).fill(null);
  let pos = null, vel = [0, 0], tam = null, perdidos = 0;
  for (let t = 0; t < n; t++) {
    const cands = candidatos[t] || [];
    let escolhido = null;
    if (cands.length) {
      if (!pos) {
        const m = cands.reduce((a, b) => (b[4] > a[4] ? b : a));
        if (m[4] >= 0.3) escolhido = m;
      } else {
        const prev = [pos[0] + vel[0] * (perdidos + 1), pos[1] + vel[1] * (perdidos + 1)];
        const limite = Math.max(3 * tam, 60) * (1 + 0.5 * perdidos);
        let melhor = -1e9;
        for (const c of cands) {
          const d = Math.hypot(c[0] - prev[0], c[1] - prev[1]);
          if (d > limite) continue;
          const sc = c[4] - (0.5 * d) / limite;
          if (sc > melhor) { melhor = sc; escolhido = c; }
        }
        if (!escolhido && perdidos > fps * 0.5) {
          const m = cands.reduce((a, b) => (b[4] > a[4] ? b : a));
          if (m[4] >= 0.3) { escolhido = m; vel = [0, 0]; }
        }
      }
    }
    if (escolhido) {
      const novo = [escolhido[0], escolhido[1]];
      if (pos && perdidos <= fps * 0.5) {
        const nv = [(novo[0] - pos[0]) / (perdidos + 1), (novo[1] - pos[1]) / (perdidos + 1)];
        vel = [0.6 * nv[0] + 0.4 * vel[0], 0.6 * nv[1] + 0.4 * vel[1]];
      } else vel = [0, 0];
      pos = novo;
      const w = (escolhido[2] + escolhido[3]) / 2;
      tam = tam === null ? w : 0.8 * tam + 0.2 * w;
      bola[t] = [escolhido[0], escolhido[1], w];
      perdidos = 0;
    } else {
      perdidos++;
      if (pos && perdidos > fps) { pos = null; vel = [0, 0]; perdidos = 0; }
    }
  }
  const interp = new Array(n).fill(false);
  const validos = [];
  for (let t = 0; t < n; t++) if (bola[t]) validos.push(t);
  for (let i = 0; i + 1 < validos.length; i++) {
    const a = validos[i], b = validos[i + 1];
    if (b - a > 1 && b - a <= maxFalhaInterp + 1) {
      for (let t = a + 1; t < b; t++) {
        const f = (t - a) / (b - a);
        bola[t] = bola[a].map((v, k) => v * (1 - f) + bola[b][k] * f);
        interp[t] = true;
      }
    }
  }
  return { bola, interp };
}
