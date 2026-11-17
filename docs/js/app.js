// ShotLab no celular: telas, navegação e fluxo de análise.
import * as db from "./db.js";
import { abrirVideo, analisar, detectar, estimarFps, FPS_MAX, irPara, seguirAro } from "./motor/pipeline.js";
import { METRICAS, ORDEM } from "./motor/referencias.js";
import { desenharSobreposicao, PlayerAnotado } from "./player.js";

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmtNum = (v, casas = 1) => (v === null || v === undefined ? "—" : Number(v).toLocaleString("pt-BR", { minimumFractionDigits: casas, maximumFractionDigits: casas }));
const casasDe = (un) => (["s", "m", "m/s"].includes(un) ? 2 : 0);
const RES_TXT = { cesta: "cesta", erro: "erro", indefinido: "resultado indefinido" };
const guardar = (k, v) => { try { localStorage.setItem(k, v); } catch (_) {} };
const lembrar = (k) => { try { return localStorage.getItem(k); } catch (_) { return null; } };
const urls = [];   // object URLs da tela atual (liberados ao trocar de tela)
const criarUrl = (blob) => { const u = URL.createObjectURL(blob); urls.push(u); return u; };

function toast(msg, ms = 3500) {
  const t = $("#toast"); t.textContent = msg; t.hidden = false;
  clearTimeout(toast.tm); toast.tm = setTimeout(() => { t.hidden = true; }, ms);
}

function confirmar({ titulo, texto, botao, perigo = true }) {
  const dlg = $("#dlg"), ok = $("#dlg-ok"), cancelar = $("#dlg-cancelar");
  $("#dlg-titulo").textContent = titulo; $("#dlg-texto").textContent = texto;
  ok.textContent = botao; ok.className = perigo ? "btn btn-perigo-cheio" : "btn btn-primario";
  cancelar.hidden = !perigo; dlg.returnValue = ""; dlg.showModal();
  (perigo ? cancelar : ok).focus();
  return new Promise((r) => { dlg.onclose = () => r(dlg.returnValue === "ok"); });
}

// ------------------------------------------------------------ navegação (hash)
const TELAS = ["inicio", "aro", "processando", "treino", "comparar", "ajuda"];
let limparTela = () => {};
async function rotear() {
  limparTela(); limparTela = () => {};
  while (urls.length) URL.revokeObjectURL(urls.pop());
  const [, tela = "", id] = location.hash.split("/");
  const nome = TELAS.includes(tela) ? tela : "inicio";
  for (const t of TELAS) $(`#tela-${t}`).hidden = t !== nome;
  window.scrollTo(0, 0);
  try {
    if (nome === "inicio") await telaInicio();
    else if (nome === "aro") await telaAro(id);
    else if (nome === "processando") telaProcessando(id);
    else if (nome === "treino") await telaTreino(id);
    else if (nome === "comparar") await telaComparar(id);
    else if (nome === "ajuda") window.simular && window.simular();
  } catch (e) {
    console.error(e);
    toast("Erro: " + e.message, 6000);
  }
}
window.addEventListener("hashchange", rotear);

// ------------------------------------------------------------ início
async function telaInicio() {
  const sessoes = await db.listarSessoes(), ul = $("#lista");
  ul.innerHTML = sessoes.length ? "" : '<li class="vazio">Nenhum treino ainda. Grave ou escolha um vídeo acima.</li>';
  for (const s of sessoes) {
    let meta = s.criado_em;
    if (s.status === "pronto" && s.resultado) {
      const r = s.resultado.resumo, dec = r.cestas + r.erros;
      meta += ` · ${r.total} arremesso${r.total === 1 ? "" : "s"}` + (dec ? ` · ${r.cestas}/${dec} cestas` : "");
    } else if (s.status === "processando") meta += " · analisando…";
    else meta += " · falta marcar o aro";
    const destino = s.status === "pronto" ? `#/treino/${s.id}` : s.status === "processando" ? `#/processando/${s.id}` : `#/aro/${s.id}`;
    const li = document.createElement("li");
    li.innerHTML = `<a href="${destino}"><span class="nome">${esc(s.nome)}</span>${s.referencia ? `<span class="ref-tag">★ ${esc(s.referencia)}</span>` : ""}<span class="meta">${esc(meta)}</span></a>
      <button class="lixo" aria-label="Apagar o treino ${esc(s.nome)}">🗑</button>`;
    li.querySelector(".lixo").onclick = () => apagar(s);
    ul.appendChild(li);
  }
  const e = await db.espaco();
  $("#espaco").textContent = e && e.usage ? `Espaço usado neste aparelho: ${(e.usage / 1e6).toFixed(0)} MB` : "";
}

async function apagar(s) {
  if (job && job.id === s.id) return toast("Este treino está sendo analisado agora.");
  const ok = await confirmar({
    titulo: "Apagar treino?",
    texto: `"${s.nome}" (${s.criado_em}) será apagado deste aparelho, com o vídeo e as métricas. Isso não pode ser desfeito.`,
    botao: "Apagar",
  });
  if (!ok) return;
  await db.apagarSessao(s.id);
  if (location.hash.startsWith("#/treino/")) location.hash = "#/"; else rotear();
}

async function novoTreino(arquivo) {
  if (!arquivo) return;
  const agora = new Date();
  const id = agora.toISOString().replace(/\D/g, "").slice(0, 14) + Math.random().toString(16).slice(2, 6);
  const quando = agora.toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });
  const nome = arquivo.name && !/^(video|VID|IMG|PXL)?[_-]?\d/.test(arquivo.name) ? arquivo.name : `Treino ${quando}`;
  await db.salvarVideo(id, arquivo);
  await db.salvarSessao({ id, nome, criado_em: quando, status: "novo", mao: "d", velocidade: 1, aro: null });
  db.pedirPersistencia();
  location.hash = `#/aro/${id}`;
}
$("#in-gravar").onchange = (e) => { novoTreino(e.target.files[0]); e.target.value = ""; };
$("#in-escolher").onchange = (e) => { novoTreino(e.target.files[0]); e.target.value = ""; };

// ------------------------------------------------------------ marcar o aro (toque + lupa)
async function telaAro(id) {
  const s = await db.obterSessao(id);
  if (!s) { location.hash = "#/"; return; }
  const blob = await db.obterVideo(id);
  const v = await abrirVideo(blob);
  limparTela = () => v.fechar();
  if (!s.fpsAmostra) {
    $("#aro-info").textContent = "Lendo o vídeo…";
    s.fpsAmostra = Math.min(await estimarFps(v.video), FPS_MAX);
    s.W = v.W; s.H = v.H;
    await db.salvarSessao(s);
  }
  const cv = $("#aro-canvas"), ctx = cv.getContext("2d"), lupa = $("#aro-lupa"), lctx = lupa.getContext("2d");
  cv.width = v.W; cv.height = v.H;
  const quadro = document.createElement("canvas"); quadro.width = v.W; quadro.height = v.H;
  const qctx = quadro.getContext("2d");
  let pontos = [];
  if (s.aro) pontos = [[s.aro.cx - s.aro.largura / 2, s.aro.cy], [s.aro.cx + s.aro.largura / 2, s.aro.cy]];
  $("#sel-mao").value = s.mao || "d";
  $("#sel-vel").value = String(s.velocidade || 1);

  const range = $("#aro-tempo");
  range.max = Math.max(0, v.duracao - 0.05).toFixed(2);
  range.value = s.aro ? ((s.aro.quadro + 0.5) / s.fpsAmostra).toFixed(2) : Math.min(v.duracao / 2, 1).toFixed(2);

  const desenhar = () => {
    ctx.drawImage(quadro, 0, 0);
    const esp = Math.max(2, v.W / 300);
    for (const [x, y] of pontos) {
      ctx.fillStyle = "#f2762e"; ctx.strokeStyle = "#000"; ctx.lineWidth = esp / 2;
      ctx.beginPath(); ctx.arc(x, y, esp * 2.5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    }
    if (pontos.length === 2) {
      const [[x1, y1], [x2, y2]] = pontos, l = Math.abs(x2 - x1);
      ctx.strokeStyle = "#28c8e6"; ctx.lineWidth = esp;
      ctx.beginPath(); ctx.ellipse((x1 + x2) / 2, (y1 + y2) / 2, l / 2, Math.max(3, l / 10), 0, 0, Math.PI * 2); ctx.stroke();
    }
    const n = pontos.length;
    $("#aro-info").textContent = n === 0 ? "Toque na borda esquerda do aro" : n === 1 ? "Agora toque na borda direita do aro" : "Aro marcado ✓";
    $("#btn-analisar").disabled = n !== 2;
  };
  const carregar = async () => { await irPara(v.video, Number(range.value)); qctx.drawImage(v.video, 0, 0, v.W, v.H); desenhar(); };
  let tm;
  range.oninput = () => { if (pontos.length) pontos = []; clearTimeout(tm); tm = setTimeout(carregar, 80); };
  await carregar();

  // toque com lupa: o ponto só é marcado ao soltar o dedo
  const paraCanvas = (e) => { const r = cv.getBoundingClientRect(); return [(e.clientX - r.left) * (v.W / r.width), (e.clientY - r.top) * (v.H / r.height), e.clientX - r.left, e.clientY - r.top]; };
  const mostrarLupa = (e) => {
    const [x, y, px, py] = paraCanvas(e), Z = 4, L = 160;
    lupa.hidden = false;
    Object.assign(lupa.style, { left: `${px - 70}px`, top: `${py - 170}px` });
    lctx.fillStyle = "#000"; lctx.fillRect(0, 0, L, L);
    lctx.drawImage(quadro, x - L / (2 * Z), y - L / (2 * Z), L / Z, L / Z, 0, 0, L, L);
    lctx.strokeStyle = "#f2762e"; lctx.lineWidth = 2;
    lctx.beginPath(); lctx.moveTo(L / 2, L / 2 - 14); lctx.lineTo(L / 2, L / 2 + 14); lctx.moveTo(L / 2 - 14, L / 2); lctx.lineTo(L / 2 + 14, L / 2); lctx.stroke();
  };
  let pressionado = null;   // só marca se o toque começou no quadro
  cv.onpointerdown = (e) => {
    if (e.button !== 0) return;
    pressionado = e.pointerId;
    try { cv.setPointerCapture(e.pointerId); } catch (_) {}
    mostrarLupa(e);
  };
  cv.onpointermove = (e) => { if (pressionado === e.pointerId) mostrarLupa(e); };
  cv.onpointerup = (e) => {
    lupa.hidden = true;
    if (pressionado !== e.pointerId) return;
    pressionado = null;
    const [x, y] = paraCanvas(e);
    if (pontos.length >= 2) pontos = [];
    pontos.push([x, y]); desenhar();
  };
  cv.onpointercancel = () => { lupa.hidden = true; pressionado = null; };
  $("#btn-limpar-aro").onclick = () => { pontos = []; desenhar(); };

  const iniciar = async (aro) => {
    s.aro = aro; s.mao = $("#sel-mao").value; s.velocidade = Number($("#sel-vel").value);
    s.status = "processando";
    await db.salvarSessao(s);
    iniciarAnalise(s.id);
    location.hash = `#/processando/${s.id}`;
  };
  $("#btn-analisar").onclick = () => {
    const [[x1, y1], [x2, y2]] = pontos;
    iniciar({ cx: (x1 + x2) / 2, cy: (y1 + y2) / 2, largura: Math.abs(x2 - x1), quadro: Math.floor(Number(range.value) * s.fpsAmostra) });
  };
  $("#btn-sem-aro").onclick = () => iniciar(null);
}

// ------------------------------------------------------------ análise (um trabalho por vez)
let job = null;
async function iniciarAnalise(id) {
  if (job) { toast("Já há uma análise em andamento."); return; }
  job = { id, etapa: "Preparando", frac: 0, resta: null, cancelar: false };
  let trava = null;
  try { trava = await navigator.wakeLock?.request("screen"); } catch (_) {}
  const prog = (etapa, frac, resta = null) => { Object.assign(job, { etapa, frac, resta }); atualizarProcessando(); };
  const cancelado = () => job.cancelar;
  try {
    const s = await db.obterSessao(id), blob = await db.obterVideo(id);
    let det = await db.obterDeteccoes(id);
    if (!det) {
      det = await detectar(blob, { aoProgresso: prog, cancelado, fps: s.fpsAmostra });
      await db.salvarDeteccoes(id, det);
    }
    const { Ts, pct } = await seguirAro(blob, det, s.aro, { aoProgresso: prog, cancelado });
    prog("Calculando métricas", 1);
    const res = analisar(det, Ts, s.aro, s.mao, s.velocidade, pct);
    prog("Gerando miniaturas", 1);
    await gerarMiniaturas(id, blob, res);
    s.resultado = res; s.status = "pronto";
    await db.salvarSessao(s);
    job = null;
    if (location.hash === `#/processando/${id}`) location.hash = `#/treino/${id}`;
  } catch (e) {
    const cancel = e.message === "cancelado";
    job = null;
    await db.atualizarSessao(id, { status: "novo" });
    if (!cancel) { console.error(e); await confirmar({ titulo: "A análise falhou", texto: e.message, botao: "Fechar", perigo: false }); }
    location.hash = cancel ? "#/" : `#/aro/${id}`;
  } finally {
    try { await trava?.release(); } catch (_) {}
  }
}

async function gerarMiniaturas(id, blob, res) {
  await db.apagarMiniaturas(id);
  if (!res.arremessos.length) return;
  const v = await abrirVideo(blob);
  try {
    const c = document.createElement("canvas"); c.width = res.W; c.height = res.H;
    const ctx = c.getContext("2d");
    for (const a of res.arremessos) {
      await irPara(v.video, (a.soltura + 0.5) / res.fps);
      ctx.drawImage(v.video, 0, 0, res.W, res.H);
      desenharSobreposicao(ctx, res, a.soltura, 1);
      const b = await new Promise((ok) => c.toBlob(ok, "image/jpeg", 0.8));
      await db.salvarMiniatura(id, a.numero, b);
    }
  } finally { v.fechar(); }
}

function telaProcessando(id) {
  if (!job || job.id !== id) {
    db.obterSessao(id).then((s) => { location.hash = s && s.status === "pronto" ? `#/treino/${id}` : `#/aro/${id}`; });
    return;
  }
  atualizarProcessando();
  $("#btn-cancelar").onclick = () => { if (job) job.cancelar = true; };
}

function atualizarProcessando() {
  if (!job) return;
  $("#proc-etapa").textContent = job.etapa;
  $("#proc-barra").style.width = `${Math.round(job.frac * 100)}%`;
  const r = job.resta;
  $("#proc-resta").textContent = r === null || r === undefined ? `${Math.round(job.frac * 100)}%` :
    `${Math.round(job.frac * 100)}% · cerca de ${r < 60 ? `${Math.max(5, Math.ceil(r / 5) * 5)} s` : `${Math.round(r / 60)} min`} restantes`;
}

// ------------------------------------------------------------ resultado
async function telaTreino(id) {
  const s = await db.obterSessao(id);
  if (!s || s.status !== "pronto") { location.hash = s ? `#/aro/${id}` : "#/"; return; }
  const r = s.resultado, arr = r.arremessos;
  $("#tr-titulo").textContent = s.nome;
  $("#tr-sub").textContent = `${s.criado_em} · ${Math.round(r.fps)} fps analisados` + (s.velocidade !== 1 ? ` · câmera lenta ${1 / s.velocidade}×` : "");
  const bc = $("#tr-comparar");
  bc.hidden = !arr.length; bc.href = `#/comparar/${id}`;
  const br = $("#tr-ref");
  br.textContent = s.referencia ? `★ ${s.referencia}` : "☆ Referência";
  br.onclick = () => dialogoReferencia(s);
  $("#tr-remarcar").onclick = () => { location.hash = `#/aro/${id}`; };
  $("#tr-apagar").onclick = () => apagar(s);

  const avisos = [...r.avisos];
  if (r.deteccao.pose_pct < 70) avisos.push(`O corpo foi detectado em só ${fmtNum(r.deteccao.pose_pct, 0)}% dos quadros: aproxime a câmera ou melhore a iluminação.`);
  const det = $("#tr-avisos");
  det.hidden = !avisos.length;
  // "nenhum arremesso" é importante demais para ficar escondido
  det.open = !arr.length;
  det.innerHTML = `<summary>⚠ ${avisos.length} aviso${avisos.length === 1 ? "" : "s"} sobre o vídeo</summary>` +
    avisos.map((a) => `<div class="aviso">${esc(a)}</div>`).join("");

  const video = $("#tr-video");
  video.src = criarUrl(await db.obterVideo(id));
  const area = video.parentElement;
  const player = new PlayerAnotado(video, area.querySelector("canvas"), area.querySelector(".painel"), r);
  limparTela = () => { player.destruir(); video.removeAttribute("src"); video.load(); };
  document.querySelectorAll("#tela-treino [data-vel]").forEach((b) => {
    b.onclick = () => { video.playbackRate = Number(b.dataset.vel); document.querySelectorAll("#tela-treino [data-vel]").forEach((x) => x.classList.toggle("ativo", x === b)); };
  });

  const sm = r.resumo, dec = sm.cestas + sm.erros;
  $("#tr-tiles").innerHTML = `
    <div class="tile"><div class="v">${sm.total}</div><div class="r">arremessos</div></div>
    <div class="tile"><div class="v">${dec ? `${sm.cestas}/${dec}` : "—"}</div><div class="r">cestas prováveis</div></div>
    <div class="tile"><div class="v">${dec ? Math.round((100 * sm.cestas) / dec) + "%" : "—"}</div><div class="r">aproveitamento</div></div>`;
  $("#tr-foco").innerHTML = focoHtml(sm, arr);

  const principais = ["angulo_soltura", "angulo_entrada", "joelho_dip", "cotovelo_set", "tempo_salto", "follow_through"];
  const cards = $("#tr-cards");
  cards.innerHTML = arr.length ? "" : '<p class="sub">Nenhum arremesso encontrado neste vídeo.</p>';
  for (const a of arr) {
    const linhas = principais.filter((k) => a.metricas[k].valor !== null).map((k) => {
      const mt = a.metricas[k], un = METRICAS[k].unidade;
      const ic = mt.status === "ok" ? '<span class="ic ok" aria-label="dentro da referência"> ✓</span>' : mt.status === "atencao" ? '<span class="ic atencao" aria-label="atenção"> !</span>' : "";
      return `<dt>${esc(METRICAS[k].rotulo)}</dt><dd>${fmtNum(mt.valor, casasDe(un))}${un}${ic}</dd>`;
    }).join("");
    const rot = { cesta: "✓ Cesta", erro: "✗ Erro", indefinido: "? Indefinido" }[a.resultado];
    const div = document.createElement("div");
    div.className = "card"; div.tabIndex = 0; div.setAttribute("role", "button");
    div.setAttribute("aria-label", `Ver arremesso ${a.numero} no vídeo`);
    div.innerHTML = `<img alt="Soltura do arremesso ${a.numero}"><div class="corpo"><div class="linha1"><b>#${a.numero} · ${fmtNum(a.soltura / r.fps, 1)} s</b><span class="selo ${a.resultado}">${rot}</span></div><dl>${linhas}</dl></div>`;
    db.obterMiniatura(id, a.numero).then((b) => { if (b) div.querySelector("img").src = criarUrl(b); });
    const ir = () => { video.currentTime = a.inicio / r.fps; video.play(); video.scrollIntoView({ behavior: "smooth", block: "center" }); };
    div.onclick = ir; div.onkeydown = (e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), ir());
    cards.appendChild(div);
  }
  $("#tr-metricas").innerHTML = ORDEM.filter((k) => sm.metricas[k]).map((k) => blocoMetrica(k, sm.metricas[k], arr)).join("");
  $("#tr-tabela").innerHTML = tabela(arr);
}

function focoHtml(s, arr) {
  const itens = [];
  for (const k of ORDEM) {
    const sm = s.metricas[k], ref = METRICAS[k];
    if (!sm || !ref.faixa || sm.status !== "atencao") continue;
    const lado = sm.media < ref.faixa[0] ? "baixo" : "alto";
    if (!ref[lado]) continue;
    const larg = ref.faixa[1] === null ? Math.abs(ref.faixa[0]) * 0.5 : ref.faixa[1] - ref.faixa[0];
    const peso = lado === "baixo" ? (ref.faixa[0] - sm.media) / larg : (sm.media - ref.faixa[1]) / larg;
    itens.push({ tipo: "", peso, titulo: `${ref.rotulo}: média ${fmtNum(sm.media, casasDe(ref.unidade))}${ref.unidade}`, texto: ref[lado] });
  }
  itens.sort((a, b) => b.peso - a.peso);
  const foco = itens.slice(0, 3);
  const vari = ORDEM.filter((k) => s.metricas[k] && s.metricas[k].desvio !== null && METRICAS[k].faixa && s.metricas[k].n >= 3)
    .map((k) => { const f = METRICAS[k].faixa; return { k, rel: s.metricas[k].desvio / (((f[1] ?? f[0] * 1.5) - f[0]) || 1) }; })
    .sort((a, b) => b.rel - a.rel);
  if (vari.length && vari[0].rel > 0.2) {
    const k = vari[0].k, sm = s.metricas[k], un = METRICAS[k].unidade, c = casasDe(un);
    foco.push({ tipo: "var", titulo: `Pouca repetição: ${METRICAS[k].rotulo}`, texto: `Varia ±${fmtNum(sm.desvio, c || 1)}${un} entre arremessos (de ${fmtNum(sm.min, c)} a ${fmtNum(sm.max, c)}). Trabalhe esse ponto para ter um arremesso igual sempre.` });
  }
  if (s.cestas >= 2 && s.erros >= 2) {
    let melhor = null;
    for (const k of ORDEM) {
      const sm = s.metricas[k];
      if (!sm || sm.media_cesta === null || sm.media_erro === null || !sm.desvio) continue;
      const dif = Math.abs(sm.media_cesta - sm.media_erro) / sm.desvio;
      if (!melhor || dif > melhor.dif) melhor = { k, dif, sm };
    }
    if (melhor && melhor.dif >= 0.8) {
      const { k, sm } = melhor, un = METRICAS[k].unidade, c = casasDe(un);
      foco.push({ tipo: "var", titulo: "Cesta × erro", texto: `A maior diferença está em ${METRICAS[k].rotulo.toLowerCase()}: ${fmtNum(sm.media_cesta, c)}${un} nas cestas contra ${fmtNum(sm.media_erro, c)}${un} nos erros.` });
    }
  }
  if (!foco.length && arr.length) foco.push({ tipo: "bom", titulo: "Mecânica dentro das referências", texto: "Nenhuma métrica fora da faixa na média. Continue buscando repetição." });
  return (foco.length ? "<h2>O que trabalhar</h2>" : "") + foco.map((f) => `<div class="item-foco ${f.tipo}"><b>${esc(f.titulo)}</b><p>${esc(f.texto)}</p></div>`).join("");
}

function blocoMetrica(k, sm, arr) {
  const ref = METRICAS[k], un = ref.unidade, c = casasDe(un);
  const vals = arr.map((a) => ({ n: a.numero, v: a.metricas[k].valor, st: a.metricas[k].status, res: a.resultado })).filter((x) => x.v !== null);
  let lo = Math.min(...vals.map((x) => x.v)), hi = Math.max(...vals.map((x) => x.v));
  if (ref.faixa) { lo = Math.min(lo, ref.faixa[0]); hi = ref.faixa[1] !== null ? Math.max(hi, ref.faixa[1]) : Math.max(hi, ref.faixa[0] + Math.abs(ref.faixa[0]) * 0.1); }
  const pad = (hi - lo) * 0.08 || 1; lo -= pad; hi += pad;
  const W = 320, x = (v) => 8 + ((v - lo) / (hi - lo)) * (W - 16), yb = 30;
  let svg = `<svg viewBox="0 0 ${W} 56" role="img" aria-label="${esc(ref.rotulo)}: ${vals.length} arremessos, média ${fmtNum(sm.media, c)}${un}">`;
  if (ref.faixa) { const a = x(Math.max(ref.faixa[0], lo)), b = x(ref.faixa[1] === null ? hi : Math.min(ref.faixa[1], hi)); svg += `<rect class="faixa" x="${a}" y="10" width="${Math.max(0, b - a)}" height="34" rx="4"/>`; }
  svg += `<line class="eixo" x1="8" x2="${W - 8}" y1="${yb + 14}" y2="${yb + 14}"/><line class="media" x1="${x(sm.media)}" x2="${x(sm.media)}" y1="8" y2="${yb + 14}"/>`;
  const usados = [];
  for (const p of vals) {
    const px = x(p.v); let nivel = 0;
    while (usados.some((u) => u.n === nivel && Math.abs(u.x - px) < 10)) nivel++;
    usados.push({ x: px, n: nivel });
    const cor = p.st === "ok" ? "var(--ok)" : p.st === "atencao" ? "var(--atencao)" : "var(--azul)";
    svg += `<circle class="ponto" cx="${px}" cy="${yb - nivel * 10}" r="6" fill="${cor}"><title>Arremesso #${p.n}: ${fmtNum(p.v, c)}${un} · ${RES_TXT[p.res]}</title></circle>`;
  }
  svg += `<text x="8" y="55">${fmtNum(lo + pad, c)}</text><text x="${W - 8}" y="55" text-anchor="end">${fmtNum(hi - pad, c)}</text></svg>`;
  const selo = sm.status === "ok" ? '<span class="selo ok">✓ na referência</span>' : sm.status === "atencao" ? '<span class="selo atencao">! atenção</span>' : "";
  const faixaTxt = !ref.faixa ? "" : ref.faixa[1] === null ? ` · ref. ≥ ${fmtNum(ref.faixa[0], c)}${un}` : ` · ref. ${fmtNum(ref.faixa[0], c)} a ${fmtNum(ref.faixa[1], c)}${un}`;
  const dica = sm.status === "atencao" ? ref[sm.media < ref.faixa[0] ? "baixo" : "alto"] : "";
  return `<div class="metrica"><div class="cab"><b>${esc(ref.rotulo)}</b>${selo}</div>
    <div class="val">média ${fmtNum(sm.media, c)}${un}${sm.desvio !== null ? ` ± ${fmtNum(sm.desvio, c || 1)}` : ""}${faixaTxt}</div>
    <div class="exp">${esc(ref.explica)}</div>${svg}${dica ? `<div class="dica">${esc(dica)}</div>` : ""}</div>`;
}

function tabela(arr) {
  if (!arr.length) return "";
  const cols = ORDEM.filter((k) => arr.some((a) => a.metricas[k].valor !== null));
  return `<div class="tabela-wrap"><table><tr><th>#</th><th>Resultado</th>${cols.map((k) => `<th>${esc(METRICAS[k].rotulo)} (${METRICAS[k].unidade})</th>`).join("")}</tr>` +
    arr.map((a) => `<tr><td>${a.numero}</td><td>${RES_TXT[a.resultado]}</td>${cols.map((k) => `<td>${fmtNum(a.metricas[k].valor, casasDe(METRICAS[k].unidade))}${a.metricas[k].status === "atencao" ? " !" : ""}</td>`).join("")}</tr>`).join("") +
    "</table></div>";
}

function dialogoReferencia(s) {
  const dlg = $("#dlg-ref");
  $("#ref-nome").value = s.referencia || "";
  $("#ref-remover").hidden = !s.referencia;
  $("#dlg-ref-titulo").textContent = s.referencia ? "Editar referência" : "Usar como referência";
  dlg.returnValue = ""; dlg.showModal();
  dlg.onclose = async () => {
    if (dlg.returnValue === "salvar") {
      const nome = $("#ref-nome").value.trim().slice(0, 60);
      if (!nome) return toast("Dê um nome à referência.");
      await db.atualizarSessao(s.id, { referencia: nome });
    } else if (dlg.returnValue === "remover") await db.atualizarSessao(s.id, { referencia: null });
    else return;
    rotear();
  };
}

// ------------------------------------------------------------ comparar
const comp = { A: null, B: null, tau: -0.8, rate: 0.25, tocando: false, raf: 0, ini: -1.2, fim: 1.0 };
const tempoVideo = (l, tau) => l.t0 + tau / l.vel;

async function telaComparar(id) {
  const s = await db.obterSessao(id);
  if (!s || s.status !== "pronto" || !s.resultado.arremessos.length) { location.hash = s ? `#/treino/${id}` : "#/"; return; }
  $("#cp-voltar").href = `#/treino/${id}`;
  $("#cp-sub").textContent = `${s.nome} · ${s.criado_em}`;
  const refs = (await db.listarSessoes()).filter((x) => x.referencia && x.status === "pronto" && x.id !== id && x.resultado.arremessos.length);
  const sel = $("#cp-ref");
  sel.innerHTML = `<option value="${id}">Este mesmo treino</option>` + refs.map((x) => `<option value="${x.id}">★ ${esc(x.referencia)}</option>`).join("");
  const ult = lembrar("shotlab.ultimaRef");
  if (ult && refs.some((x) => x.id === ult)) sel.value = ult;
  $("#cp-dica").textContent = refs.length ? "" : "Dica: abra o seu melhor treino e toque em ☆ Referência para poder compará-lo com os próximos.";
  const urlsVideo = {};
  const urlDe = async (sid) => (urlsVideo[sid] ||= criarUrl(await db.obterVideo(sid)));
  const players = [];
  limparTela = () => { pararComp(); players.forEach((p) => p.destruir()); };

  const opcoes = (arr) => arr.map((a) => `<option value="${a.numero}">#${a.numero} · ${RES_TXT[a.resultado]}</option>`).join("");
  const montar = async () => {
    pararComp(); players.forEach((p) => p.destruir()); players.length = 0;
    const mesmo = sel.value === id, r = mesmo ? s : await db.obterSessao(sel.value);
    if (!mesmo) guardar("shotlab.ultimaRef", sel.value);
    const lado = async (sess, num, video, legenda, prefixo) => {
      const res = sess.resultado, a = res.arremessos.find((x) => x.numero === Number(num)) || res.arremessos[0];
      const u = await urlDe(sess.id);
      if (video.dataset.u !== u) { video.src = u; video.dataset.u = u; }
      players.push(new PlayerAnotado(video, video.parentElement.querySelector("canvas"), null, res));
      legenda.textContent = `${prefixo}#${a.numero} · ${RES_TXT[a.resultado]}${(res.velocidade || 1) !== 1 ? ` · câmera lenta ${1 / res.velocidade}×` : ""}`;
      return { el: video, t0: a.soltura / res.fps, vel: res.velocidade || 1, fpsReal: res.fps_real || res.fps };
    };
    comp.A = await lado(s, $("#cp-a").value, $("#cp-va"), $("#cp-la"), mesmo ? "" : "Este treino · ");
    comp.B = await lado(r, $("#cp-b").value, $("#cp-vb"), $("#cp-lb"), mesmo ? "" : `★ ${r.referencia} · `);
    $("#cp-area-b").style.transform = $("#cp-espelhar").checked ? "scaleX(-1)" : "";
    const pos = () => irParaComp(-0.8);
    for (const l of [comp.A, comp.B]) if (l.el.readyState < 1) l.el.addEventListener("loadedmetadata", pos, { once: true });
    pos();
  };
  const trocarRef = async () => {
    const mesmo = sel.value === id, r = mesmo ? s : await db.obterSessao(sel.value);
    const meus = s.resultado.arremessos, deles = r.resultado.arremessos;
    $("#cp-a").innerHTML = opcoes(meus); $("#cp-b").innerHTML = opcoes(deles);
    const esq = meus.find((a) => a.resultado === "erro") || meus[0];
    const dir = deles.find((a) => a.resultado === "cesta" && !(mesmo && a.numero === esq.numero)) || deles.find((a) => !(mesmo && a.numero === esq.numero)) || deles[0];
    $("#cp-a").value = esq.numero; $("#cp-b").value = dir.numero;
    await montar();
  };
  sel.onchange = trocarRef; $("#cp-a").onchange = montar; $("#cp-b").onchange = montar;
  $("#cp-espelhar").checked = lembrar("shotlab.espelhar") === "1";
  $("#cp-espelhar").onchange = (e) => { guardar("shotlab.espelhar", e.target.checked ? "1" : "0"); $("#cp-area-b").style.transform = e.target.checked ? "scaleX(-1)" : ""; };
  await trocarRef();
}

function irParaComp(tau) {
  comp.tau = Math.min(comp.fim, Math.max(comp.ini, tau));
  for (const l of [comp.A, comp.B]) if (l) l.el.currentTime = Math.max(0, tempoVideo(l, comp.tau));
  $("#cp-tau").value = comp.tau.toFixed(2);
  const t = comp.tau;
  $("#cp-tau-txt").textContent = Math.abs(t) < 0.005 ? "momento da soltura" : `${t < 0 ? "−" : "+"}${fmtNum(Math.abs(t), 2)} s ${t < 0 ? "antes da soltura" : "depois da soltura"}`;
}
function tocarComp() {
  if (!comp.A || !comp.B) return;
  if (comp.tau >= comp.fim - 0.01) irParaComp(comp.ini);
  comp.tocando = true; $("#cp-play").textContent = "⏸ Pausar";
  for (const l of [comp.A, comp.B]) {
    l.el.playbackRate = Math.min(16, Math.max(0.0625, comp.rate / l.vel));
    l.el.currentTime = Math.max(0, tempoVideo(l, comp.tau));
    l.el.play().catch(() => {});
  }
  const passo = () => {
    if (!comp.tocando) return;
    comp.tau = (comp.A.el.currentTime - comp.A.t0) * comp.A.vel;
    const alvo = tempoVideo(comp.B, comp.tau);
    if (Math.abs(comp.B.el.currentTime - alvo) > (0.12 * comp.rate) / comp.B.vel + 0.04) comp.B.el.currentTime = Math.max(0, alvo);
    if (comp.tau >= comp.fim || comp.A.el.ended) { pararComp(); irParaComp(comp.ini); tocarComp(); return; }
    $("#cp-tau").value = comp.tau.toFixed(2);
    $("#cp-tau-txt").textContent = `${comp.tau < 0 ? "−" : "+"}${fmtNum(Math.abs(comp.tau), 2)} s`;
    comp.raf = requestAnimationFrame(passo);
  };
  comp.raf = requestAnimationFrame(passo);
}
function pararComp() {
  comp.tocando = false; cancelAnimationFrame(comp.raf);
  for (const l of [comp.A, comp.B]) if (l) l.el.pause();
  $("#cp-play").textContent = "▶ Tocar";
}
$("#cp-play").onclick = () => (comp.tocando ? pararComp() : tocarComp());
$("#cp-tau").oninput = (e) => { pararComp(); irParaComp(Number(e.target.value)); };
const passoQuadro = () => 1 / Math.max(comp.A?.fpsReal || 30, comp.B?.fpsReal || 30);
$("#cp-ant").onclick = () => { pararComp(); irParaComp(comp.tau - passoQuadro()); };
$("#cp-prox").onclick = () => { pararComp(); irParaComp(comp.tau + passoQuadro()); };
document.querySelectorAll("[data-cvel]").forEach((b) => {
  b.onclick = () => {
    comp.rate = Number(b.dataset.cvel);
    document.querySelectorAll("[data-cvel]").forEach((x) => x.classList.toggle("ativo", x === b));
    if (comp.tocando) { pararComp(); tocarComp(); }
  };
});

// ------------------------------------------------------------ início do app
if ("serviceWorker" in navigator && location.protocol === "https:") {
  navigator.serviceWorker.register("sw.js").catch(() => {});
}
rotear();
