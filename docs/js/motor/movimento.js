// Compensação do movimento da câmera e rastreio do aro (porte de shotlab/movimento.py).
// T = matriz 3x3 que leva coordenadas do quadro t para o sistema de REFERÊNCIA (quadro 0).
import { carregarScript } from "./deteccao.js";

const OPENCV_JS = "https://cdn.jsdelivr.net/npm/@techstark/opencv-js@4.10.0-release.1/dist/opencv.js";
const ESCALA = 0.5, MIN_INLIERS = 25, TROCA_CHAVE = 120;

let cvPronto = null;
export function carregarOpenCV() {
  if (!cvPronto) {
    cvPronto = (async () => {
      await carregarScript(OPENCV_JS);
      // a OpenCV.js pode expor um objeto "thenable" ou o módulo direto, e o aviso de pronto pode já ter
      // disparado. Então: espera o .then (se houver) e confere periodicamente se cv.Mat existe.
      let cv = window.cv;
      if (cv && typeof cv.then === "function" && !cv.Mat) {
        cv = await Promise.race([
          new Promise((ok) => cv.then((m) => { if (m && m.then) delete m.then; ok(m); })),
          new Promise((ok) => setTimeout(() => ok(window.cv), 60000)),
        ]);
      }
      const t0 = performance.now();
      while (!(cv && cv.Mat)) {
        if (performance.now() - t0 > 60000) throw new Error("A OpenCV.js não carregou (sem internet?).");
        await new Promise((r) => setTimeout(r, 100));
        if (window.cv && window.cv.Mat) cv = window.cv;
      }
      window.cv = cv;
      return cv;
    })();
  }
  return cvPronto;
}

// ------------------------------------------------------------ álgebra 3x3
export const I3 = () => [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
export function mul(A, B) {
  return A.map((l) => [0, 1, 2].map((j) => l[0] * B[0][j] + l[1] * B[1][j] + l[2] * B[2][j]));
}
export function inv(T) {
  // similaridade/afim: inversa da parte 2x2 + translação
  const [a, b, c] = T[0], [d, e, f] = T[1], det = a * e - b * d;
  const ia = e / det, ib = -b / det, id = -d / det, ie = a / det;
  return [[ia, ib, -(ia * c + ib * f)], [id, ie, -(id * c + ie * f)], [0, 0, 1]];
}
export const aplicar = (T, [x, y]) => [T[0][0] * x + T[0][1] * y + T[0][2], T[1][0] * x + T[1][1] * y + T[1][2]];
export const escalaDe = (T) => Math.sqrt(Math.abs(T[0][0] * T[1][1] - T[0][1] * T[1][0]));

// ------------------------------------------------------------ similaridade por RANSAC
function similaridade2(p1, q1, p2, q2) {
  const dx = p2[0] - p1[0], dy = p2[1] - p1[1], du = q2[0] - q1[0], dv = q2[1] - q1[1];
  const den = dx * dx + dy * dy;
  if (den < 1e-6) return null;
  const a = (dx * du + dy * dv) / den, b = (dx * dv - dy * du) / den;
  return [a, b, q1[0] - (a * p1[0] - b * p1[1]), q1[1] - (b * p1[0] + a * p1[1])];
}

function minimosQuadrados(orig, dest, idx) {
  // u = a x - b y + tx ; v = b x + a y + ty  -> sistema normal 4x4
  const M = [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]], r = [0, 0, 0, 0];
  for (const i of idx) {
    const [x, y] = orig[i], [u, v] = dest[i];
    const l1 = [x, -y, 1, 0], l2 = [y, x, 0, 1];
    for (let a = 0; a < 4; a++) {
      r[a] += l1[a] * u + l2[a] * v;
      for (let b = 0; b < 4; b++) M[a][b] += l1[a] * l1[b] + l2[a] * l2[b];
    }
  }
  // eliminação de Gauss
  for (let c = 0; c < 4; c++) {
    let p = c;
    for (let l = c + 1; l < 4; l++) if (Math.abs(M[l][c]) > Math.abs(M[p][c])) p = l;
    [M[c], M[p]] = [M[p], M[c]]; [r[c], r[p]] = [r[p], r[c]];
    if (Math.abs(M[c][c]) < 1e-12) return null;
    for (let l = 0; l < 4; l++) {
      if (l === c) continue;
      const f = M[l][c] / M[c][c];
      for (let k = c; k < 4; k++) M[l][k] -= f * M[c][k];
      r[l] -= f * r[c];
    }
  }
  return r.map((v, i) => v / M[i][i]);
}

function ransacSimilaridade(orig, dest, limiar = 3, iter = 400) {
  const n = orig.length;
  if (n < 2) return null;
  let melhor = null, melhorInl = [];
  const inliers = (s) => {
    const [a, b, tx, ty] = s, out = [];
    for (let i = 0; i < n; i++) {
      const [x, y] = orig[i], u = a * x - b * y + tx, v = b * x + a * y + ty;
      if (Math.hypot(u - dest[i][0], v - dest[i][1]) < limiar) out.push(i);
    }
    return out;
  };
  for (let k = 0; k < iter; k++) {
    const i = (Math.random() * n) | 0, j = (Math.random() * n) | 0;
    if (i === j) continue;
    const s = similaridade2(orig[i], dest[i], orig[j], dest[j]);
    if (!s) continue;
    const inl = inliers(s);
    if (inl.length > melhorInl.length) { melhor = s; melhorInl = inl; }
  }
  if (!melhor) return null;
  const ref = minimosQuadrados(orig, dest, melhorInl) || melhor;
  const final = inliers(ref);
  const [a, b, tx, ty] = ref;
  return { T: [[a, -b, tx], [b, a, ty], [0, 0, 1]], inliers: final.length };
}

// ------------------------------------------------------------ estimador quadro a quadro
export class EstimadorMovimento {
  constructor(cv) {
    this.cv = cv;
    this.orb = new cv.ORB(1500);
    this.matcher = new cv.BFMatcher(cv.NORM_HAMMING, false);
    this.chave = null;    // { pts, des(Mat), T }
    this.ultimo = I3();
    this.falhas = 0;
  }

  processar(canvas, caixas) {
    const cv = this.cv;
    const rgba = cv.imread(canvas), cinza = new cv.Mat(), peq = new cv.Mat();
    cv.cvtColor(rgba, cinza, cv.COLOR_RGBA2GRAY);
    cv.resize(cinza, peq, new cv.Size(0, 0), ESCALA, ESCALA, cv.INTER_AREA);
    rgba.delete(); cinza.delete();
    const mask = new cv.Mat(peq.rows, peq.cols, cv.CV_8UC1, new cv.Scalar(255));
    for (const [x1, y1, x2, y2] of caixas) {
      const a = new cv.Point(Math.max(0, x1 * ESCALA) | 0, Math.max(0, y1 * ESCALA) | 0);
      const b = new cv.Point(Math.min(peq.cols, x2 * ESCALA) | 0, Math.min(peq.rows, y2 * ESCALA) | 0);
      cv.rectangle(mask, a, b, new cv.Scalar(0), -1);
    }
    const kp = new cv.KeyPointVector(), des = new cv.Mat();
    this.orb.detectAndCompute(peq, mask, kp, des);
    peq.delete(); mask.delete();
    const pts = [];
    for (let i = 0; i < kp.size(); i++) { const p = kp.get(i).pt; pts.push([p.x / ESCALA, p.y / ESCALA]); }
    kp.delete();

    if (!this.chave) {
      if (pts.length >= MIN_INLIERS) this.chave = { pts, des, T: I3() };
      else des.delete();
      return I3();
    }
    let T = null, inl = 0;
    if (pts.length >= MIN_INLIERS && des.rows > 0) {
      const pares = new cv.DMatchVectorVector();
      this.matcher.knnMatch(des, this.chave.des, pares, 2);
      const orig = [], dest = [];
      for (let i = 0; i < pares.size(); i++) {
        const par = pares.get(i);
        if (par.size() === 2 && par.get(0).distance < 0.75 * par.get(1).distance) {
          const m = par.get(0);
          orig.push(pts[m.queryIdx]); dest.push(this.chave.pts[m.trainIdx]);
        }
      }
      pares.delete();
      if (orig.length >= MIN_INLIERS) {
        const r = ransacSimilaridade(orig, dest);
        if (r && r.inliers >= MIN_INLIERS) { T = mul(this.chave.T, r.T); inl = r.inliers; }
      }
    }
    if (!T) { this.falhas++; T = this.ultimo; }
    if (pts.length >= MIN_INLIERS && inl < TROCA_CHAVE) {
      this.chave.des.delete();
      this.chave = { pts, des, T };
    } else des.delete();
    this.ultimo = T;
    return T;
  }

  fechar() {
    try { this.orb.delete(); this.matcher.delete(); if (this.chave) this.chave.des.delete(); } catch (_) {}
  }
}

export function caixasDe(pose, bolas) {
  const caixas = [];
  if (pose) {
    const v = Object.values(pose), xs = v.map((p) => p[0]), ys = v.map((p) => p[1]);
    const w = Math.max(...xs) - Math.min(...xs), h = Math.max(...ys) - Math.min(...ys);
    const mx = 0.35 * w + 20, my = 0.15 * h + 20;
    caixas.push([Math.min(...xs) - mx, Math.min(...ys) - my - 0.12 * h, Math.max(...xs) + mx, Math.max(...ys) + my]);
  }
  for (const [cx, cy, bw, bh] of bolas || []) caixas.push([cx - bw, cy - bh, cx + bw, cy + bh]);
  return caixas;
}

// ------------------------------------------------------------ rastreio do aro
const SCORE_MIN = 0.55;

/** Prepara o recorte do aro (no quadro em que foi marcado). */
export function modeloAro(cv, canvasRef, aro) {
  const { cx, cy, largura: lw } = aro;
  const rgba = cv.imread(canvasRef), ref = new cv.Mat();
  cv.cvtColor(rgba, ref, cv.COLOR_RGBA2GRAY); rgba.delete();
  const hw = 1.1 * lw, hh = 0.8 * lw, oy = -0.25 * lw;
  const x1 = Math.max(0, cx - hw) | 0, x2 = Math.min(ref.cols, cx + hw) | 0;
  const y1 = Math.max(0, cy + oy - hh) | 0, y2 = Math.min(ref.rows, cy + oy + hh) | 0;
  if (x2 - x1 < 8 || y2 - y1 < 8) { ref.delete(); return null; }
  const modelo = ref.roi(new cv.Rect(x1, y1, x2 - x1, y2 - y1)).clone();
  ref.delete();
  return { modelo, off: [cx - x1, cy - y1], aro };
}

const SCORE_PERTO = 0.30;   // nota menor também vale se o aro estiver onde o movimento previa
const FATORES_ARO = [0.92, 0.96, 1, 1.04, 1.08];

/** Procura o aro perto de `prev` (pixels do quadro), com o modelo na escala s0. Retorna {score, centro, s}. */
function procurarAro(cv, cinza, m, prev, s0, lwT) {
  let melhor = { score: -1, centro: null, s: s0 };
  for (const fator of FATORES_ARO) {
    const s = s0 * fator, mod = new cv.Mat();
    cv.resize(m.modelo, mod, new cv.Size(0, 0), s, s, s < 1 ? cv.INTER_AREA : cv.INTER_LINEAR);
    if (mod.rows < 8 || mod.cols < 8) { mod.delete(); continue; }
    const busca = 0.9 * lwT + 25, ox = prev[0] - m.off[0] * s, oy = prev[1] - m.off[1] * s;
    const bx1 = Math.max(0, ox - busca) | 0, by1 = Math.max(0, oy - busca) | 0;
    const bx2 = Math.min(cinza.cols, ox + mod.cols + busca) | 0, by2 = Math.min(cinza.rows, oy + mod.rows + busca) | 0;
    if (bx2 - bx1 >= mod.cols && by2 - by1 >= mod.rows) {
      const janela = cinza.roi(new cv.Rect(bx1, by1, bx2 - bx1, by2 - by1)), res = new cv.Mat();
      cv.matchTemplate(janela, mod, res, cv.TM_CCOEFF_NORMED);
      const mm = cv.minMaxLoc(res);
      if (mm.maxVal > melhor.score) {
        melhor = { score: mm.maxVal, centro: [bx1 + mm.maxLoc.x + m.off[0] * s, by1 + mm.maxLoc.y + m.off[1] * s], s };
      }
      janela.delete(); res.delete();
    }
    mod.delete();
  }
  return melhor;
}

/** Segue o aro prevendo a partir do ÚLTIMO quadro em que ele foi achado (posição e tamanho),
 *  e não só do quadro marcado: com a câmera se aproximando o aro cresce, e a previsão pela
 *  compensação global vai se afastando. (Mesma lógica em shotlab/movimento.py.) */
export class SeguidorAro {
  constructor(m, q, Ts) {
    this.m = m; this.Ts = Ts; this.lw0 = m.aro.largura;
    this.ultT = q; this.ultC = [m.aro.cx, m.aro.cy]; this.ultLw = this.lw0;
  }

  /** Procura o aro no quadro t (desenhado em `canvas`). Retorna {centro, ok}. */
  passo(cv, canvas, t) {
    const M = mul(inv(this.Ts[t]), this.Ts[this.ultT]);
    const prev = aplicar(M, this.ultC), lwT = this.ultLw * escalaDe(M);
    const rgba = cv.imread(canvas), cinza = new cv.Mat();
    cv.cvtColor(rgba, cinza, cv.COLOR_RGBA2GRAY); rgba.delete();
    const r = procurarAro(cv, cinza, this.m, prev, lwT / this.lw0, lwT);
    cinza.delete();
    const ok = !!r.centro && (r.score >= SCORE_MIN ||
      (r.score >= SCORE_PERTO && Math.hypot(r.centro[0] - prev[0], r.centro[1] - prev[1]) <= 0.35 * lwT + 4));
    if (ok) { this.ultT = t; this.ultC = r.centro; this.ultLw = this.lw0 * r.s; }
    return { centro: r.centro, ok };
  }
}

/** Ajusta cada T com uma translação para o aro rastreado cair no aro de referência. */
export function corrigirComAro(Ts, aro, centros, conf) {
  const q = Math.min(Math.max(0, aro.quadro || 0), Ts.length - 1);
  const ref = aplicar(Ts[q], [aro.cx, aro.cy]);
  const n = Ts.length, delta = new Array(n).fill(null), ok = [];
  for (let t = 0; t < n; t++) {
    if (conf[t] && centros[t]) {
      const p = aplicar(Ts[t], centros[t]);
      delta[t] = [ref[0] - p[0], ref[1] - p[1]];
      ok.push(t);
    }
  }
  if (!ok.length) return Ts;
  const med = (arr) => { const s = [...arr].sort((a, b) => a - b); return s[s.length >> 1]; };
  const d = {};
  for (const t of ok) {
    const viz = ok.filter((k) => Math.abs(k - t) <= 3);
    d[t] = [med(viz.map((k) => delta[k][0])), med(viz.map((k) => delta[k][1]))];
  }
  const interp = (t) => {
    if (t <= ok[0]) return d[ok[0]];
    if (t >= ok[ok.length - 1]) return d[ok[ok.length - 1]];
    let i = 0;
    while (ok[i + 1] < t) i++;
    const a = ok[i], b = ok[i + 1], f = (t - a) / (b - a);
    return [d[a][0] * (1 - f) + d[b][0] * f, d[a][1] * (1 - f) + d[b][1] * f];
  };
  return Ts.map((T, t) => {
    const [dx, dy] = interp(t);
    return [[T[0][0], T[0][1], T[0][2] + dx], [T[1][0], T[1][1], T[1][2] + dy], [0, 0, 1]];
  });
}

export function deslocamentoMax(Ts) {
  return Math.max(0, ...Ts.map((T) => Math.hypot(T[0][2], T[1][2])));
}
