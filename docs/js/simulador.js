"use strict";
/* Simulador de enquadramento: mostra o que a câmera do celular vê.

   Coordenadas da quadra em metros: centro do aro na origem (x = 0, y = 0),
   o arremessador no eixo x (x = distância do arremesso), z para cima.
   A câmera é um modelo pinhole olhando na horizontal, com o campo de visão
   típico da câmera principal de um celular gravando em 16:9.
*/
const SIM = {
  FOV_LARGO: 66,      // graus: lado maior do vídeo 16:9 (câmera principal, sem zoom)
  FOV_CURTO: 40,      // graus: lado menor
  ARO_Z: 3.05,
  ARO_R: 0.23,
  TABELA_X: -0.38,
  TELA: { h: [320, 180], v: [180, 320] },
};

function simLer() {
  const val = (n) => document.querySelector(`input[name="${n}"]:checked`).value;
  return {
    pos: val("sim-pos"),
    ori: val("sim-ori"),
    D: Number(document.getElementById("sim-arremesso").value),
    d: Number(document.getElementById("sim-dist").value),
    h: Number(document.getElementById("sim-altura").value),
  };
}

/* pose do arremessador no momento da soltura, de frente para a cesta (-x) */
function simCorpo(D) {
  const p = (dx, dy, z) => [D + dx, dy, z];
  return {
    pe_e: p(0.05, -0.15, 0.12), pe_d: p(-0.05, 0.15, 0.12),
    joelho_e: p(-0.02, -0.14, 0.58), joelho_d: p(-0.08, 0.14, 0.58),
    quadril: p(0, 0, 1.02), ombro_e: p(0, -0.2, 1.52), ombro_d: p(-0.02, 0.2, 1.52),
    cabeca: p(-0.04, 0, 1.76),
    cotovelo_d: p(-0.12, 0.22, 1.95), punho_d: p(-0.16, 0.2, 2.36),
    cotovelo_e: p(-0.18, -0.15, 1.8), punho_e: p(-0.22, 0.0, 2.2),
    bola: p(-0.2, 0.12, 2.5),
  };
}

function simArco(D) {
  // parábola no plano x-z: sai da mão a 50° e passa pelo centro do aro
  const x0 = D - 0.2, z0 = 2.5, tg = Math.tan((50 * Math.PI) / 180);
  const k = (z0 + tg * x0 - SIM.ARO_Z) / (x0 * x0);
  const pts = [];
  for (let i = 0; i <= 40; i++) {
    const x = x0 * (1 - i / 40), dx = x0 - x;
    pts.push([x, 0, z0 + tg * dx - k * dx * dx]);
  }
  return pts;
}

function simCamera(o) {
  // posição e alvo (sempre olhando na horizontal)
  if (o.pos === "lado") {
    const xm = o.D / 2;                       // mira no meio do caminho entre você e a cesta
    return { pos: [xm, -o.d, o.h], alvo: [xm, 0, o.h] };
  }
  if (o.pos === "frente") return { pos: [o.D - o.d, 0, o.h], alvo: [o.D + 1, 0, o.h] };
  return { pos: [o.D + o.d, 0, o.h], alvo: [0, 0, o.h] };   // por trás
}

function simProjetor(cam, ori) {
  const [W, H] = SIM.TELA[ori];
  const fovH = ori === "h" ? SIM.FOV_LARGO : SIM.FOV_CURTO;
  const F = (W / 2) / Math.tan((fovH * Math.PI) / 360);
  let fx = cam.alvo[0] - cam.pos[0], fy = cam.alvo[1] - cam.pos[1];
  const n = Math.hypot(fx, fy); fx /= n; fy /= n;
  const rx = fy, ry = -fx;                    // direita da câmera
  const proj = ([x, y, z]) => {
    const vx = x - cam.pos[0], vy = y - cam.pos[1], vz = z - cam.pos[2];
    const Z = vx * fx + vy * fy;
    if (Z < 0.2) return null;                 // atrás da câmera
    const X = vx * rx + vy * ry;
    return [W / 2 + (F * X) / Z, H / 2 - (F * vz) / Z, F / Z];   // u, v, escala (px por metro)
  };
  return { proj, W, H };
}

const dentro = (p, W, H, m = 0) => p && p[0] >= m && p[0] <= W - m && p[1] >= m && p[1] <= H - m;

function simAvaliar(o) {
  const { proj, W, H } = simProjetor(simCamera(o), o.ori);
  const corpo = simCorpo(o.D);
  const pontosCorpo = [...Object.values(corpo), [o.D, 0, 0], [o.D - 0.2, 0.12, 2.62]];
  const pc = pontosCorpo.map(proj);
  const corpoInteiro = pc.every((p) => dentro(p, W, H, 2));
  const aroPts = [];
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    aroPts.push([SIM.ARO_R * Math.cos(a), SIM.ARO_R * Math.sin(a), SIM.ARO_Z]);
  }
  const aro = aroPts.map(proj);
  const aroVisivel = aro.every((p) => dentro(p, W, H, 1));
  const arco = simArco(o.D).map(proj);
  const apice = arco.reduce((m, p) => (p && (!m || p[1] < m[1]) ? p : m), null);
  const arcoVisivel = arco.filter(Boolean).length > 30 && arco.every((p) => !p || dentro(p, W, H));
  const pe = proj([o.D, 0, 0]), topo = proj([o.D, 0, 1.85]);
  const alturaFrac = pe && topo ? (pe[1] - topo[1]) / H : 0;
  return { corpoInteiro, aroVisivel, arcoVisivel, alturaFrac, apice, W, H };
}

function simDistanciaMinima(o) {
  for (let d = 1.5; d <= 20; d += 0.25) {
    const r = simAvaliar({ ...o, d });
    if (r.corpoInteiro && r.aroVisivel) return d;
  }
  return null;
}

/* ---------------------------------------------------------------- desenho */
const NS = "http://www.w3.org/2000/svg";
function el(tag, attrs, pai) {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (pai) pai.appendChild(e);
  return e;
}

function simDesenharTela(o) {
  const svg = document.getElementById("sim-tela");
  const cam = simCamera(o);
  const { proj, W, H } = simProjetor(cam, o.ori);
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  svg.innerHTML = "";
  // parede e piso: a câmera olha na horizontal, então o horizonte fica no meio da tela
  el("rect", { x: 0, y: 0, width: W, height: H, fill: "#c9cfd6" }, svg);
  el("rect", { x: 0, y: H / 2, width: W, height: H / 2, fill: "#c8935a" }, svg);
  el("rect", { x: 0, y: H / 2 - 0.5, width: W, height: 1, fill: "#9a6a3b" }, svg);

  const linha = (a, b, cor, larg) => {
    const pa = proj(a), pb = proj(b);
    if (pa && pb) el("line", { x1: pa[0], y1: pa[1], x2: pb[0], y2: pb[1], stroke: cor, "stroke-width": larg, "stroke-linecap": "round" }, svg);
  };
  const poligono = (pts, attrs) => {
    const ps = pts.map(proj);
    if (ps.every(Boolean)) el("polygon", { points: ps.map((p) => `${p[0]},${p[1]}`).join(" "), ...attrs }, svg);
  };

  // poste, tabela, aro e rede
  linha([-1.3, 0, 0], [-1.3, 0, 3.3], "#56606b", 2.5);
  linha([-1.3, 0, 3.3], [SIM.TABELA_X, 0, 3.3], "#56606b", 2);
  poligono([[SIM.TABELA_X, -0.9, 2.9], [SIM.TABELA_X, 0.9, 2.9], [SIM.TABELA_X, 0.9, 3.95], [SIM.TABELA_X, -0.9, 3.95]],
    { fill: "rgba(255,255,255,.85)", stroke: "#3b4450", "stroke-width": 1 });
  const aro = [];
  for (let i = 0; i <= 24; i++) {
    const a = (i / 24) * Math.PI * 2;
    aro.push([SIM.ARO_R * Math.cos(a), SIM.ARO_R * Math.sin(a), SIM.ARO_Z]);
  }
  for (let i = 0; i < 24; i += 3) linha(aro[i], [aro[i][0] * 0.6, aro[i][1] * 0.6, SIM.ARO_Z - 0.4], "#f3f3f3", 0.8);
  const pa = aro.map(proj);
  if (pa.every(Boolean)) el("polyline", { points: pa.map((p) => `${p[0]},${p[1]}`).join(" "), fill: "none", stroke: "#e2541c", "stroke-width": 2 }, svg);

  // trajetória da bola
  const arco = simArco(o.D).map(proj).filter(Boolean);
  if (arco.length > 1) el("polyline", { points: arco.map((p) => `${p[0]},${p[1]}`).join(" "), fill: "none", stroke: "#f2762e", "stroke-width": 1.5, "stroke-dasharray": "4 3", opacity: 0.9 }, svg);

  // arremessador (boneco)
  const c = simCorpo(o.D);
  const esp = (pt) => { const p = proj(pt); return p ? Math.max(1.2, p[2] * 0.09) : 1; };
  const corP = "#1d4ed8";
  const ossos = [["pe_e", "joelho_e"], ["pe_d", "joelho_d"], ["joelho_e", "quadril"], ["joelho_d", "quadril"],
    ["quadril", "ombro_e"], ["quadril", "ombro_d"], ["ombro_e", "ombro_d"], ["ombro_e", "cotovelo_e"], ["cotovelo_e", "punho_e"],
    ["ombro_d", "cotovelo_d"], ["cotovelo_d", "punho_d"]];
  for (const [a, b] of ossos) linha(c[a], c[b], corP, esp(c[a]));
  const cab = proj(c.cabeca);
  if (cab) el("circle", { cx: cab[0], cy: cab[1], r: Math.max(2, cab[2] * 0.11), fill: "#8a5a3c" }, svg);
  const bola = proj(c.bola);
  if (bola) el("circle", { cx: bola[0], cy: bola[1], r: Math.max(2, bola[2] * 0.12), fill: "#f2762e", stroke: "#7a3410", "stroke-width": 0.8 }, svg);

  // guias de enquadramento (terços) para ajudar a mirar
  for (const f of [1 / 3, 2 / 3]) {
    el("line", { x1: W * f, y1: 0, x2: W * f, y2: H, stroke: "rgba(255,255,255,.35)", "stroke-width": 0.6 }, svg);
    el("line", { x1: 0, y1: H * f, x2: W, y2: H * f, stroke: "rgba(255,255,255,.35)", "stroke-width": 0.6 }, svg);
  }
  el("circle", { cx: W - 14, cy: 12, r: 4, fill: "#e5484d" }, svg);   // gravando
}

function simDesenharQuadra(o) {
  const svg = document.getElementById("sim-quadra");
  svg.innerHTML = "";
  const cam = simCamera(o);
  // enquadra cesta, arremessador e celular
  const xs = [-1.6, o.D + 1, cam.pos[0]], ys = [-1.5, 1.5, cam.pos[1]];
  const minX = Math.min(...xs) - 1, maxX = Math.max(...xs) + 1, minY = Math.min(...ys) - 1, maxY = Math.max(...ys) + 1;
  const esc = Math.min(400 / (maxX - minX), 260 / (maxY - minY));
  const ox = (400 - (maxX - minX) * esc) / 2, oy = (260 - (maxY - minY) * esc) / 2;
  const P = (x, y) => [ox + (x - minX) * esc, oy + (maxY - y) * esc];   // y da quadra para cima na tela

  el("rect", { x: 0, y: 0, width: 400, height: 260, fill: "#d9b48a" }, svg);
  const [bx1] = P(-1.2, 0);
  el("line", { x1: bx1, y1: 0, x2: bx1, y2: 260, stroke: "#fff", "stroke-width": 2 }, svg);   // linha de fundo
  const [lx1, ly1] = P(-1.2, 2.45), [lx2, ly2] = P(4.6, -2.45);
  el("rect", { x: lx1, y: ly1, width: lx2 - lx1, height: ly2 - ly1, fill: "rgba(29,78,216,.25)", stroke: "#fff", "stroke-width": 1.5 }, svg);
  const [cx0, cy0] = P(0, 0);
  el("circle", { cx: cx0, cy: cy0, r: 6.75 * esc, fill: "none", stroke: "#fff", "stroke-width": 1.5 }, svg);
  const [tbx, tby1] = P(SIM.TABELA_X, 0.9), [, tby2] = P(SIM.TABELA_X, -0.9);
  el("line", { x1: tbx, y1: tby1, x2: tbx, y2: tby2, stroke: "#3b4450", "stroke-width": 3 }, svg);
  el("circle", { cx: cx0, cy: cy0, r: SIM.ARO_R * esc, fill: "none", stroke: "#e2541c", "stroke-width": 2 }, svg);

  // campo de visão
  const fovH = (o.ori === "h" ? SIM.FOV_LARGO : SIM.FOV_CURTO) * Math.PI / 180;
  const dir = Math.atan2(cam.alvo[1] - cam.pos[1], cam.alvo[0] - cam.pos[0]);
  const alcance = o.d + 6;
  const [pcx, pcy] = P(cam.pos[0], cam.pos[1]);
  const raio = (ang) => P(cam.pos[0] + alcance * Math.cos(ang), cam.pos[1] + alcance * Math.sin(ang));
  const [ax, ay] = raio(dir + fovH / 2), [bx, by] = raio(dir - fovH / 2);
  el("polygon", { points: `${pcx},${pcy} ${ax},${ay} ${bx},${by}`, fill: "rgba(255,255,255,.28)", stroke: "rgba(255,255,255,.8)", "stroke-width": 1 }, svg);

  // arremessador e trajetória
  const [sx, sy] = P(o.D, 0);
  el("line", { x1: sx, y1: sy, x2: cx0, y2: cy0, stroke: "#f2762e", "stroke-width": 1.5, "stroke-dasharray": "5 4" }, svg);
  el("circle", { cx: sx, cy: sy, r: 7, fill: "#1d4ed8", stroke: "#fff", "stroke-width": 2 }, svg);
  el("text", { x: sx, y: sy - 11, "text-anchor": "middle", "font-size": 12, "font-weight": 700, fill: "#111" }, svg).textContent = "você";

  // celular (retângulo girado na direção em que olha)
  const g = el("g", { transform: `translate(${pcx},${pcy}) rotate(${(-dir * 180) / Math.PI})` }, svg);
  const [lw, lh] = o.ori === "h" ? [8, 16] : [8, 9];   // visto de cima: espessura × largura
  el("rect", { x: -lw / 2, y: -lh / 2, width: lw, height: lh, rx: 2, fill: "#111", stroke: "#fff", "stroke-width": 1.5 }, g);
  el("text", { x: pcx, y: pcy + (cam.pos[1] < 0 ? 22 : -14), "text-anchor": "middle", "font-size": 12, "font-weight": 700, fill: "#111" }, svg).textContent = "celular";

  // cota da distância
  if (o.pos === "lado") {
    const [m1x, m1y] = P(cam.pos[0], 0);
    el("line", { x1: pcx, y1: pcy, x2: m1x, y2: m1y, stroke: "#111", "stroke-width": 1, "stroke-dasharray": "2 3" }, svg);
    el("text", { x: pcx + 6, y: (pcy + m1y) / 2, "font-size": 11, fill: "#111" }, svg).textContent = `${String(o.d).replace(".", ",")} m`;
  }
}

function simChecklist(o) {
  const r = simAvaliar(o);
  const itens = [];
  const add = (ok, texto, nivel) => itens.push({ ok, texto, nivel: nivel || (ok ? "ok" : "ruim") });
  if (o.pos !== "lado") {
    add(false, o.pos === "frente"
      ? "De frente a bola vem na direção da câmera: o app não consegue medir arco, ângulo de saída nem cesta/erro."
      : "Por trás a bola se afasta da câmera: o app não consegue medir arco, ângulo de saída nem cesta/erro.");
  }
  add(r.corpoInteiro, r.corpoInteiro ? "Corpo inteiro no quadro, dos pés à bola." : "Parte do corpo fica fora do quadro: afaste o celular.");
  add(r.aroVisivel, r.aroVisivel ? "Aro aparece no quadro." : "O aro fica fora do quadro: afaste o celular" + (o.ori === "v" ? " ou vire na horizontal." : "."));
  if (o.pos === "lado") add(r.arcoVisivel, r.arcoVisivel ? "O arco da bola inteiro aparece." : "Parte do arco sai do quadro (ainda funciona, mas a medida fica melhor com ele inteiro).", r.arcoVisivel ? "ok" : "medio");
  const pct = Math.round(r.alturaFrac * 100);
  if (r.alturaFrac < 0.16) add(false, `Você ocupa só ${pct}% da altura da tela: pequeno demais para medir joelho e cotovelo. Aproxime o celular.`);
  else if (r.alturaFrac < 0.24) add(true, `Você ocupa ${pct}% da altura da tela: dá para medir, mas mais perto é melhor.`, "medio");
  else add(true, `Você ocupa ${pct}% da altura da tela: bom para medir os ângulos do corpo.`);
  if (o.h >= 1.4) add(true, "Celular alto (na mão): segure firme; o app compensa tremidas, mas apoiado é mais preciso.", "medio");

  const bons = itens.every((i) => i.nivel !== "ruim");
  const dmin = simDistanciaMinima(o);
  let rec = "";
  if (o.pos === "lado") {
    rec = dmin ? `Com essas opções, fique a pelo menos <b>${String(dmin).replace(".", ",")} m</b> da linha do arremesso.` : "Com essas opções não dá para enquadrar tudo.";
    if (o.ori === "v") {
      const dh = simDistanciaMinima({ ...o, ori: "h" });
      if (dh) rec += ` Na horizontal bastariam ${String(dh).replace(".", ",")} m — você aparece maior.`;
    }
  } else {
    rec = "Mude para <b>De lado</b>: é a posição que permite todas as medidas.";
  }
  const icone = { ok: "✓", medio: "!", ruim: "✗" };
  document.getElementById("sim-checks").innerHTML =
    `<div class="sim-veredito ${bons ? "bom" : "ruim"}">${bons ? "✓ Enquadramento bom para a análise" : "✗ Ajuste o enquadramento"}</div>` +
    `<ul>${itens.map((i) => `<li class="${i.nivel}"><span class="ic" aria-hidden="true">${icone[i.nivel]}</span>${i.texto}</li>`).join("")}</ul>` +
    `<p class="sim-rec">${rec}</p>`;
}

function simular() {
  const o = simLer();
  document.getElementById("sim-dist-txt").textContent = `${String(o.d).replace(".", ",")} m`;
  document.getElementById("sim-dist-rot").textContent = o.pos === "lado"
    ? "Distância do celular até a linha entre você e a cesta"
    : "Distância do celular até você";
  const cel = document.getElementById("sim-celular");
  cel.classList.toggle("vertical", o.ori === "v");
  simDesenharTela(o);
  simDesenharQuadra(o);
  simChecklist(o);
}

document.addEventListener("DOMContentLoaded", () => {
  document.querySelectorAll("#tela-ajuda input, #tela-ajuda select").forEach((e) => e.addEventListener("input", simular));
});
