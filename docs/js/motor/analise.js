// Segmentação dos arremessos e métricas (porte fiel de shotlab/analise.py).
// Coordenadas em pixels, y cresce para BAIXO. pose[t][k] = [x, y] | null ; bola[t] = [x, y, largura] | null
import { METRICAS, ORDEM, avaliar } from "./referencias.js";
import { IDX } from "./rastreio.js";

const DIAM_ARO_M = 0.4572, DIAM_BOLA_M = 0.239;
const DIST_SEGURANDO = 0.25, DIST_SEPARACAO = 0.35, INTERVALO_MIN_S = 1.2;
const graus = (r) => (r * 180) / Math.PI;
const trunc = Math.trunc;

function angulo(a, b, c) {
  if (!a || !b || !c) return null;
  const v1 = [a[0] - b[0], a[1] - b[1]], v2 = [c[0] - b[0], c[1] - b[1]];
  const n = Math.hypot(...v1) * Math.hypot(...v2);
  if (n === 0) return null;
  return graus(Math.acos(Math.min(1, Math.max(-1, (v1[0] * v2[0] + v1[1] * v2[1]) / n))));
}
const mediaOk = (vals) => { const v = vals.filter((x) => x !== null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
const mediana = (v) => { const s = [...v].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const arred = (v, casas) => (v === null || v === undefined || Number.isNaN(v) ? null : Math.round(v * 10 ** casas) / 10 ** casas);

/* mínimos quadrados: grau 1 -> [b, a] (y = a + b t) ; grau 2 -> [e, d, c] (y = c + d t + e t²) */
function polyfit(ts, ys, grau) {
  const n = grau + 1, M = Array.from({ length: n }, () => new Array(n).fill(0)), r = new Array(n).fill(0);
  for (let i = 0; i < ts.length; i++) {
    const pot = Array.from({ length: n }, (_, k) => ts[i] ** k);
    for (let a = 0; a < n; a++) { r[a] += pot[a] * ys[i]; for (let b = 0; b < n; b++) M[a][b] += pot[a] * pot[b]; }
  }
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let l = c + 1; l < n; l++) if (Math.abs(M[l][c]) > Math.abs(M[p][c])) p = l;
    [M[c], M[p]] = [M[p], M[c]]; [r[c], r[p]] = [r[p], r[c]];
    for (let l = 0; l < n; l++) {
      if (l === c) continue;
      const f = M[l][c] / M[c][c];
      for (let k = c; k < n; k++) M[l][k] -= f * M[c][k];
      r[l] -= f * r[c];
    }
  }
  const coef = r.map((v, i) => v / M[i][i]);   // [c0, c1, c2...]
  return coef.reverse();
}

class Contexto {
  constructor(pose, bola, fps, aro, mao) {
    Object.assign(this, { pose, bola, fps, aro, mao, ppm: 0, fonteEscala: "", avisos: [] });
  }
  p(t, nome) { return this.pose[t] ? this.pose[t][IDX[nome]] : null; }
  lado(nome) { return `${nome}_${this.mao}`; }
}

function calibrar(ctx) {
  if (ctx.aro && ctx.aro.largura > 5) { ctx.ppm = ctx.aro.largura / DIAM_ARO_M; ctx.fonteEscala = "aro"; return; }
  const larg = ctx.bola.filter(Boolean).map((b) => b[2]);
  if (larg.length >= 10) {
    ctx.ppm = mediana(larg) / DIAM_BOLA_M; ctx.fonteEscala = "bola";
    ctx.avisos.push("Escala estimada pelo tamanho da bola (aro não marcado): medidas em metros são aproximadas.");
    return;
  }
  ctx.avisos.push("Bola pouco detectada: não foi possível calibrar a escala.");
}

function mao(ctx, t) {
  const punho = ctx.p(t, ctx.lado("punho")), ind = ctx.p(t, ctx.lado("indicador"));
  if (!punho) return ind;
  if (!ind) return punho;
  return [(punho[0] + ind[0]) / 2, (punho[1] + ind[1]) / 2];
}
const JOELHO_MIN = 50;   // abaixo disso é erro da pose, não agachamento real
const joelho = (ctx, t) => mediaOk(["d", "e"].map((s) => {
  const a = angulo(ctx.p(t, `quadril_${s}`), ctx.p(t, `joelho_${s}`), ctx.p(t, `tornozelo_${s}`));
  return a !== null && a >= JOELHO_MIN ? a : null;
}));
const cotovelo = (ctx, t) => angulo(ctx.p(t, ctx.lado("ombro")), ctx.p(t, ctx.lado("cotovelo")), ctx.p(t, ctx.lado("punho")));
function peY(ctx, t) {
  const ys = [];
  for (const s of ["d", "e"]) for (const nome of ["calcanhar", "pe", "tornozelo"]) { const v = ctx.p(t, `${nome}_${s}`); if (v) ys.push(v[1]); }
  return ys.length ? Math.max(...ys) : null;
}
function pontoMedio(ctx, t, nome) {
  const a = ctx.p(t, `${nome}_d`), b = ctx.p(t, `${nome}_e`);
  if (!a) return b; if (!b) return a;
  return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
}

function distanciaMaoBola(ctx) {
  return ctx.bola.map((b, t) => { if (!b) return null; const m = mao(ctx, t); return m ? Math.hypot(b[0] - m[0], b[1] - m[1]) / ctx.ppm : null; });
}

const polyval = (c, x) => c.reduce((acc, v) => acc * x + v, 0);   // coeficientes do maior grau para o menor

// A bola apareceu já no ar (na mão o detector não a viu): ajusta a trajetória dos quadros
// seguintes e procura, para trás, quando ela passou pela mão. (Mesma lógica de shotlab/analise.py.)
function inferirSoltura(ctx, t, janela) {
  const fim = Math.min(ctx.bola.length, t + Math.max(4, Math.round(ctx.fps * 0.4)));
  const ks = [];
  for (let k = t; k < fim; k++) if (ctx.bola[k]) ks.push(k);
  if (ks.length < 4) return null;
  const xs = ks.map((k) => ctx.bola[k][0]), ys = ks.map((k) => ctx.bola[k][1]);
  if ((ys[0] - ys[ys.length - 1]) / ctx.ppm < 0.08) return null;
  const kk = ks.map((k) => k - t);
  const px = polyfit(kk, xs, 1), py = polyfit(kk, ys, ks.length >= 5 ? 2 : 1);
  let melhor = null;
  for (let k = -janela; k <= 0.001; k += 0.25) {
    const q = Math.round(t + k);
    if (q < 0) continue;
    const m = mao(ctx, q);
    if (!m) continue;
    const x = polyval(px, k), y = polyval(py, k), dist = Math.hypot(x - m[0], y - m[1]) / ctx.ppm;
    if (!melhor || dist < melhor[0]) melhor = [dist, q, x, y];
  }
  if (!melhor || melhor[0] > DIST_SEGURANDO + 0.05) return null;
  const r = Math.min(melhor[1], t - 1);
  if (r < 0) return null;
  if (!ctx.bola[r]) ctx.bola[r] = [melhor[2], melhor[3], mediana(ks.map((k) => ctx.bola[k][2]))];
  return r;
}

function detectarSolturas(ctx) {
  if (ctx.ppm <= 0) return [];
  const d = distanciaMaoBola(ctx), n = d.length, janela = Math.max(3, Math.round(ctx.fps * 0.3)), sol = [];
  let ultimo = -1e9;
  for (let t = 1; t < n; t++) {
    if (d[t] === null || d[t] <= DIST_SEPARACAO) continue;
    if (t - ultimo < INTERVALO_MIN_S * ctx.fps) continue;
    const seg = [];
    for (let k = Math.max(0, t - janela); k < t; k++) if (d[k] !== null && d[k] <= DIST_SEGURANDO) seg.push(k);
    let r;
    if (seg.length) r = seg[seg.length - 1];
    else {
      if (d[t] > 0.8) continue;
      r = inferirSoltura(ctx, t, janela);
      if (r === null) continue;
    }
    const ombro = ctx.p(r, ctx.lado("ombro"));
    if (!ombro || ctx.bola[r][1] > ombro[1]) continue;
    if ((ctx.bola[r][1] - ctx.bola[t][1]) / ctx.ppm < 0.08) continue;
    sol.push(r); ultimo = r;
  }
  return sol;
}

function ajustarParabola(ctx, r) {
  const fim = Math.min(ctx.bola.length, r + trunc(ctx.fps * 1.2)), ts = [], xs = [], ys = [];
  for (let t = r + 1; t < fim; t++) {
    const b = ctx.bola[t];
    if (!b) continue;
    const [x, y] = b;
    if (ctx.aro && Math.abs(x - ctx.aro.cx) < ctx.aro.largura * 1.2 && y > ctx.aro.cy - ctx.aro.largura * 0.8) break;
    const m = mao(ctx, t);
    if (m && t > r + ctx.fps * 0.5 && Math.hypot(x - m[0], y - m[1]) / ctx.ppm < DIST_SEGURANDO) break;
    ts.push((t - r) / ctx.fps); xs.push(x); ys.push(y);
  }
  if (ts.length < 5) return null;
  const [b, a] = polyfit(ts, xs, 1), [e, d, c] = polyfit(ts, ys, 2);
  const resid = Math.sqrt(ts.reduce((s, t, i) => s + (c + d * t + e * t * t - ys[i]) ** 2, 0) / ts.length);
  return { a, b, c, d, e, n: ts.length, t_max: ts[ts.length - 1], resid };
}
const trajetoriaValida = (ctx, par) => par && par.e > 0 && (2 * par.e) / ctx.ppm > 3 && (2 * par.e) / ctx.ppm < 30;

function resultadoCesta(ctx, r, fim) {
  if (!ctx.aro) return "indefinido";
  const aro = ctx.aro, meia = aro.largura / 2, pts = [];
  for (let t = r + 1; t < fim; t++) if (ctx.bola[t]) pts.push([t, ctx.bola[t][0], ctx.bola[t][1]]);
  let cruzou = null;
  for (let i = 0; i + 1 < pts.length; i++) {
    const [, x0, y0] = pts[i], [t1, x1, y1] = pts[i + 1];
    if (y0 < aro.cy && aro.cy <= y1) { const f = y1 !== y0 ? (aro.cy - y0) / (y1 - y0) : 0; cruzou = [t1, x0 + f * (x1 - x0)]; break; }
  }
  if (!cruzou) return "indefinido";
  const [tc, xc] = cruzou;
  if (Math.abs(xc - aro.cx) > meia) return "erro";
  const depois = pts.filter(([t]) => t >= tc && t <= tc + ctx.fps * 0.6);
  for (const [, x, y] of depois) if (y < aro.cy - aro.largura * 0.6 || Math.abs(x - aro.cx) > aro.largura) return "erro";
  if (depois.some(([, , y]) => y > aro.cy + aro.largura * 0.5)) return "cesta";
  return "indefinido";
}

function analisarArremesso(ctx, r, proximo) {
  const fps = ctx.fps, n = ctx.bola.length, par = ajustarParabola(ctx, r);
  if (!trajetoriaValida(ctx, par)) return null;
  const vx = par.b, vy = par.d;
  let direcao = vx >= 0 ? 1 : -1;
  const tAro = () => {
    const e = par.e, d = par.d, c = par.c - ctx.aro.cy, disc = d * d - 4 * e * c;
    return disc >= 0 ? (-d + Math.sqrt(disc)) / (2 * e) : null;
  };
  if (ctx.aro) {
    const ta = tAro();
    if (ta !== null && Math.abs(par.a + par.b * ta - ctx.aro.cx) > ctx.aro.largura * 4) return null;
    direcao = ctx.aro.cx >= ctx.bola[r][0] ? 1 : -1;
  }
  const m = Object.fromEntries(Object.keys(METRICAS).map((k) => [k, null]));
  m.angulo_soltura = graus(Math.atan2(-vy, Math.abs(vx)));
  m.velocidade_soltura = Math.hypot(vx, vy) / ctx.ppm;
  if (vy < 0) m.apice_arco = (vy * vy) / (4 * par.e) / ctx.ppm;
  if (ctx.aro) {
    const ta = tAro();
    if (ta !== null) m.angulo_entrada = graus(Math.atan2(par.d + 2 * par.e * ta, Math.abs(vx)));
    m.distancia = Math.abs(ctx.aro.cx - ctx.bola[r][0]) / ctx.ppm;
  }

  const ini = Math.max(0, r - trunc(fps * 1.5));
  const joelhos = [];
  for (let t = ini; t <= r; t++) { const a = joelho(ctx, t); if (a !== null) joelhos.push([t, a]); }
  let dip = null;
  if (joelhos.length) {
    const min = joelhos.reduce((a, b) => (b[1] < a[1] ? b : a));
    dip = min[0]; m.joelho_dip = min[1]; m.tempo_dip_soltura = (r - dip) / fps;
  }

  let setT = null, setAng = null;
  for (let t = dip !== null ? dip : Math.max(0, r - trunc(fps * 0.6)); t <= r; t++) {
    const punho = ctx.p(t, ctx.lado("punho")), ombro = ctx.p(t, ctx.lado("ombro")), ang = cotovelo(ctx, t);
    if (!punho || !ombro || ang === null || punho[1] > ombro[1]) continue;
    if (setAng === null || ang < setAng) { setT = t; setAng = ang; }
  }
  m.cotovelo_set = setAng;

  const ext = [];
  for (let t = r; t < Math.min(n, r + trunc(fps * 0.25) + 1); t++) { const a = cotovelo(ctx, t); if (a !== null) ext.push(a); }
  m.extensao_cotovelo = ext.length ? Math.max(...ext) : null;

  const chaoYs = [];
  for (let t = ini; t <= (dip !== null ? dip : r); t++) { const y = peY(ctx, t); if (y !== null) chaoYs.push(y); }
  const chao = chaoYs.length ? mediana(chaoYs) : null;
  if (chao !== null) {
    m.altura_soltura = (chao - ctx.bola[r][1]) / ctx.ppm;
    const peR = peY(ctx, r);
    if (peR !== null) m.salto = Math.max(0, (chao - peR) / ctx.ppm);
    const jan = [];
    for (let t = Math.max(0, r - trunc(fps * 0.6)); t < Math.min(n, r + trunc(fps * 0.6)); t++) { const y = peY(ctx, t); if (y !== null) jan.push([t, y]); }
    if (jan.length) {
      const [tTopo, yTopo] = jan.reduce((a, b) => (b[1] < a[1] ? b : a));
      if ((chao - yTopo) / ctx.ppm >= 0.05) m.tempo_salto = (r - tTopo) / fps;
    }
  }

  const omb = pontoMedio(ctx, r, "ombro"), qua = pontoMedio(ctx, r, "quadril");
  if (omb && qua) m.inclinacao_tronco = graus(Math.atan2((omb[0] - qua[0]) * direcao, qua[1] - omb[1]));

  const limite = Math.min(n, r + trunc(fps * 1.5), proximo ?? n);
  let dur = 0, falhas = 0;
  for (let t = r; t < limite; t++) {
    const punho = ctx.p(t, ctx.lado("punho")), ombro = ctx.p(t, ctx.lado("ombro")), ang = cotovelo(ctx, t);
    if (!punho || !ombro || ang === null) { if (++falhas > 2) break; continue; }
    if (punho[1] < ombro[1] && ang >= 140) { dur = t - r; falhas = 0; } else break;
  }
  m.follow_through = dur / fps;

  const fim = Math.min(n, r + trunc(fps * 2.5), proximo ?? n);
  const metricas = {};
  for (const k of ORDEM) {
    const casas = ["s", "m", "m/s"].includes(METRICAS[k].unidade) ? 2 : 1;
    metricas[k] = { valor: arred(m[k], casas), ...avaliar(k, m[k]) };
  }
  return {
    soltura: r, inicio: ini, fim, dip, set_point: setT, t_soltura: arred(r / fps, 2),
    resultado: resultadoCesta(ctx, r, fim), metricas,
    parabola: Object.fromEntries(Object.entries(par).map(([k, v]) => [k, typeof v === "number" ? arred(v, 4) : v])),
    gravidade_estimada: arred((2 * par.e) / ctx.ppm, 2),
  };
}

export function resumo(arr) {
  const s = { metricas: {}, total: arr.length };
  s.cestas = arr.filter((a) => a.resultado === "cesta").length;
  s.erros = arr.filter((a) => a.resultado === "erro").length;
  s.indefinidos = arr.filter((a) => a.resultado === "indefinido").length;
  for (const k of ORDEM) {
    const v = arr.map((a) => a.metricas[k].valor).filter((x) => x !== null);
    if (!v.length) continue;
    const media = v.reduce((a, b) => a + b, 0) / v.length;
    const desvio = v.length > 1 ? Math.sqrt(v.reduce((a, b) => a + (b - media) ** 2, 0) / (v.length - 1)) : null;
    const item = { media: arred(media, 2), desvio: arred(desvio, 2), n: v.length, min: arred(Math.min(...v), 2), max: arred(Math.max(...v), 2), ...avaliar(k, media) };
    for (const rot of ["cesta", "erro"]) {
      const vv = arr.filter((a) => a.resultado === rot && a.metricas[k].valor !== null).map((a) => a.metricas[k].valor);
      item[`media_${rot}`] = vv.length ? arred(vv.reduce((a, b) => a + b, 0) / vv.length, 2) : null;
    }
    s.metricas[k] = item;
  }
  return s;
}

export function analisar(pose, bola, fps, aro, maoLado = "d") {
  const ctx = new Contexto(pose, bola, fps, aro, maoLado);
  calibrar(ctx);
  const sol = detectarSolturas(ctx), arremessos = [];
  sol.forEach((r, i) => {
    const a = analisarArremesso(ctx, r, i + 1 < sol.length ? sol[i + 1] : null);
    if (a) { a.numero = arremessos.length + 1; arremessos.push(a); }
  });
  if (arremessos.length) {
    const g = mediana(arremessos.map((a) => a.gravidade_estimada));
    if (g < 8 || g > 11.8) {
      ctx.avisos.push(`Checagem de escala: a queda da bola indica gravidade de ${g.toFixed(1).replace(".", ",")} m/s² (o real é 9,8). ` +
        "Provavelmente o aro está mais perto ou mais longe da câmera do que você. Ângulos continuam válidos, mas distâncias, " +
        "alturas e velocidades estão distorcidas. Filme bem de lado, com você e a cesta na mesma distância da câmera.");
    }
  } else {
    ctx.avisos.push("Nenhum arremesso identificado. Confira se a bola e o corpo inteiro aparecem no vídeo, filmado de lado.");
  }
  return {
    escala: { pixels_por_metro: arred(ctx.ppm, 2), fonte: ctx.fonteEscala },
    arremessos, resumo: resumo(arremessos), avisos: ctx.avisos, solturas_candidatas: sol.length,
  };
}
