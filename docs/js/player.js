// Desenho sobre o vídeo (esqueleto, bola, aro, parábola) + painel de leitura.
// O vídeo original toca normalmente; um <canvas> por cima é redesenhado a cada quadro.
import { aplicar, escalaDe, inv } from "./motor/movimento.js";
import { IDX } from "./motor/rastreio.js";

const LIG = [["ombro_e", "ombro_d"], ["quadril_e", "quadril_d"], ["ombro_e", "quadril_e"], ["ombro_d", "quadril_d"],
  ["ombro_e", "cotovelo_e"], ["cotovelo_e", "punho_e"], ["ombro_d", "cotovelo_d"], ["cotovelo_d", "punho_d"],
  ["quadril_e", "joelho_e"], ["joelho_e", "tornozelo_e"], ["quadril_d", "joelho_d"], ["joelho_d", "tornozelo_d"]];
const COR = { branco: "#f0f0f0", laranja: "#ff8c00", amarelo: "#ffd700", ciano: "#28c8e6", verde: "#5ac85a" };

export function arremessoAtivo(res, t) {
  return res.arremessos.find((a) => a.inicio <= t && t <= a.fim) || null;
}

/** Desenha o quadro t no contexto (escala = px da tela por px de análise). */
export function desenharSobreposicao(ctx, res, t, escala) {
  const d = res.desenho;
  if (!d || t < 0 || t >= d.pose.length) return;
  const Tinv = inv(d.Ts[t]), es = escala, lw = Math.max(2, Math.round(Math.min(res.W, res.H) / 300)) * es;
  const P = ([x, y]) => [x * es, y * es];
  ctx.lineCap = "round";

  if (res.aro_referencia) {
    const [cx, cy] = P(aplicar(Tinv, [res.aro_referencia.cx, res.aro_referencia.cy]));
    const l = res.aro_referencia.largura * escalaDe(Tinv) * es;
    ctx.strokeStyle = COR.ciano; ctx.lineWidth = lw;
    ctx.beginPath(); ctx.ellipse(cx, cy, l / 2, Math.max(3, l / 10), 0, 0, Math.PI * 2); ctx.stroke();
  }
  const pose = d.pose[t];
  if (pose) {
    for (const [a, b] of LIG) {
      const pa = pose[IDX[a]], pb = pose[IDX[b]];
      if (!pa || !pb) continue;
      const braco = a.endsWith("_" + (res.mao || "d")) && (a.includes("cotovelo") || b.includes("cotovelo"));
      ctx.strokeStyle = braco ? COR.amarelo : COR.branco; ctx.lineWidth = braco ? lw * 1.5 : lw;
      const [x1, y1] = P(pa), [x2, y2] = P(pb);
      ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
    }
    ctx.fillStyle = COR.laranja;
    for (const p of pose) if (p) { const [x, y] = P(p); ctx.beginPath(); ctx.arc(x, y, lw * 1.2, 0, Math.PI * 2); ctx.fill(); }
  }
  // rastro da bola (no sistema da quadra, trazido para este quadro)
  ctx.strokeStyle = COR.laranja; ctx.lineWidth = lw;
  let ant = null;
  for (let k = Math.max(0, t - Math.round(res.fps * 0.5)); k <= t; k++) {
    const b = d.bolaRef[k];
    if (!b) { ant = null; continue; }
    const p = P(aplicar(Tinv, b));
    if (ant) { ctx.beginPath(); ctx.moveTo(...ant); ctx.lineTo(...p); ctx.stroke(); }
    ant = p;
  }
  const b = d.bola[t];
  if (b) {
    const [x, y] = P(b);
    ctx.strokeStyle = d.interp[t] ? "#a05a00" : COR.laranja;
    ctx.beginPath(); ctx.arc(x, y, Math.max(4, (b[2] / 2) * es), 0, Math.PI * 2); ctx.stroke();
  }
  const ativo = arremessoAtivo(res, t);
  if (ativo && t >= ativo.soltura) {
    const par = ativo.parabola, tmax = Math.max(par.t_max * 1.3, 0.8);
    ctx.strokeStyle = COR.verde; ctx.lineWidth = Math.max(1, lw / 2);
    ctx.beginPath();
    for (let i = 0; i <= 60; i++) {
      const s = (i / 60) * tmax;
      const [x, y] = P(aplicar(Tinv, [par.a + par.b * s, par.c + par.d * s + par.e * s * s]));
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
}

/** Linhas do painel de leitura para o quadro t (texto + status de cor). */
export function linhasPainel(res, t) {
  const a = arremessoAtivo(res, t);
  if (!a) return null;
  const linhas = [{ texto: `Arremesso ${a.numero}`, forte: true }];
  if (t >= a.soltura) {
    const r = { cesta: ["Cesta (provável)", "ok"], erro: ["Erro (provável)", "erro"], indefinido: ["Resultado indefinido", "neutro"] }[a.resultado];
    linhas.push({ texto: r[0], status: r[1], forte: true });
  }
  const m = a.metricas;
  const itens = t < a.soltura
    ? (a.dip !== null && t >= a.dip ? [["joelho_dip", "Joelho", (v) => `${v.toFixed(0)}°`]] : [])
    : [["angulo_soltura", "Saída", (v) => `${v.toFixed(0)}°`], ["angulo_entrada", "Entrada", (v) => `${v.toFixed(0)}°`],
       ["joelho_dip", "Joelho", (v) => `${v.toFixed(0)}°`], ["cotovelo_set", "Cotovelo no set", (v) => `${v.toFixed(0)}°`],
       ["velocidade_soltura", "Velocidade", (v) => `${v.toFixed(1).replace(".", ",")} m/s`]];
  for (const [k, rot, fmt] of itens) {
    const mt = m[k];
    if (!mt || mt.valor === null) continue;
    linhas.push({ texto: `${rot}: ${fmt(mt.valor)}${mt.status === "atencao" ? "  !" : ""}`, status: mt.status === "ok" ? "ok" : mt.status === "atencao" ? "atencao" : "neutro" });
  }
  return linhas;
}

/** Liga um <video> a um <canvas> sobreposto e a um painel HTML. */
export class PlayerAnotado {
  constructor(video, canvas, painel, res, { espelhar = false } = {}) {
    Object.assign(this, { video, canvas, painel, res, espelhar });
    this.ctx = canvas.getContext("2d");
    this.ativo = true;
    this.ultimo = -1;
    this.redesenhar = this.redesenhar.bind(this);
    this.ro = new ResizeObserver(() => { this.ultimo = -1; this.redesenhar(); });
    this.ro.observe(video);
    if ("requestVideoFrameCallback" in video) {
      const cb = (_, meta) => { if (!this.ativo) return; this.desenhar(meta.mediaTime); video.requestVideoFrameCallback(cb); };
      video.requestVideoFrameCallback(cb);
    }
    for (const ev of ["seeked", "timeupdate", "loadeddata", "pause"]) video.addEventListener(ev, this.redesenhar);
  }
  quadroDe(tempo) { return Math.min(this.res.quadros - 1, Math.max(0, Math.floor(tempo * this.res.fps))); }
  redesenhar() { this.desenhar(this.video.currentTime, true); }
  desenhar(tempo, forcar = false) {
    const t = this.quadroDe(tempo);
    const larg = this.video.clientWidth, alt = this.video.clientHeight;
    if (!larg || !this.video.videoWidth) return;
    // área real do vídeo dentro do elemento (object-fit: contain)
    const ev = Math.min(larg / this.video.videoWidth, alt / this.video.videoHeight);
    const vw = this.video.videoWidth * ev, vh = this.video.videoHeight * ev;
    const dpr = window.devicePixelRatio || 1;
    if (this.canvas.width !== Math.round(vw * dpr) || this.canvas.height !== Math.round(vh * dpr)) {
      this.canvas.width = Math.round(vw * dpr); this.canvas.height = Math.round(vh * dpr);
      Object.assign(this.canvas.style, { width: `${vw}px`, height: `${vh}px`, left: `${(larg - vw) / 2}px`, top: `${(alt - vh) / 2}px` });
      forcar = true;
    }
    if (!forcar && t === this.ultimo) return;
    this.ultimo = t;
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    desenharSobreposicao(this.ctx, this.res, t, (vw * dpr) / this.res.W);
    if (this.painel) {
      const l = linhasPainel(this.res, t);
      this.painel.hidden = !l;
      if (l) this.painel.innerHTML = l.map((x) => `<div class="pl ${x.status || ""} ${x.forte ? "forte" : ""}">${x.status ? '<i aria-hidden="true"></i>' : ""}${x.texto}</div>`).join("");
    }
  }
  destruir() {
    this.ativo = false; this.ro.disconnect();
    for (const ev of ["seeked", "timeupdate", "loadeddata", "pause"]) this.video.removeEventListener(ev, this.redesenhar);
  }
}
