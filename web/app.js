"use strict";

const $ = (s) => document.querySelector(s);
const estado = { sessoes: [], atual: null, refs: null, pontosAro: [], timer: null, imgAro: null, status: null, semServidor: false };

const fmtNum = (v, casas = 1) =>
  v === null || v === undefined ? "—" : Number(v).toLocaleString("pt-BR", { minimumFractionDigits: casas, maximumFractionDigits: casas });
const topo = (f) => (f[1] === null ? null : f[1]);
const casasDe = (un) => (["s", "m", "m/s"].includes(un) ? 2 : 0);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// Só existe na versão PC (web/): a versão celular (docs/) roda no navegador, sem servidor.
const MSG_SEM_SERVIDOR = "O ShotLab no PC parou de responder. Abra o iniciar.bat de novo e deixe a janela dele aberta. "
  + "Esta tela se atualiza sozinha quando ele voltar, e o processamento do vídeo recomeça automaticamente.";

/** Erro com semServidor = true quando o ShotLab não respondeu (fechado, caiu, ou outro programa na porta). */
async function api(url, opts = {}) {
  const semServidor = () => Object.assign(new Error(MSG_SEM_SERVIDOR), { semServidor: true });
  let r;
  try { r = await fetch(url, opts); } catch (_) { throw semServidor(); }
  if (!r.ok) {
    let corpo = null;
    try { corpo = await r.json(); } catch (_) {}
    if (!corpo || !("detail" in corpo)) throw semServidor();   // resposta que não veio do ShotLab
    throw Object.assign(new Error(corpo.detail || r.statusText), { status: r.status });
  }
  try { return await r.json(); } catch (_) { throw semServidor(); }
}

// ------------------------------------------------------------ navegação
function mostrar(tela) {
  for (const id of ["tela-envio", "tela-sessao", "tela-comparar", "tela-ajuda"]) $("#" + id).classList.toggle("oculto", id !== tela);
  window.scrollTo(0, 0);
}

async function carregarLista() {
  estado.sessoes = await api("/api/sessoes");
  const ul = $("#lista-sessoes");
  ul.innerHTML = "";
  if (!estado.sessoes.length) {
    ul.innerHTML = '<li class="sub">Nenhum treino ainda.</li>';
    return;
  }
  for (const s of estado.sessoes) {
    const li = document.createElement("li");
    const b = document.createElement("button");
    b.className = estado.atual === s.id ? "ativo" : "";
    let meta = s.criado_em;
    if (s.status === "pronto" && s.resumo) {
      meta += ` · ${s.resumo.arremessos} arremesso${s.resumo.arremessos === 1 ? "" : "s"}`;
      if (s.resumo.cestas + s.resumo.erros > 0) meta += ` · ${s.resumo.cestas}/${s.resumo.cestas + s.resumo.erros} cestas`;
    } else if (s.status === "erro") meta += " · erro";
    else if (s.status === "detectado") meta += " · aguardando aro";
    else if (s.status === "na_fila") meta += " · na fila";
    else if (s.status === "processando") meta += ` · processando ${Math.round((s.progresso || 0) * 100)}%`;
    b.className = "abrir" + (estado.atual === s.id ? " ativo" : "");
    const ref = s.referencia ? `<span class="ref-tag">★ ${esc(s.referencia)}</span>` : "";
    b.innerHTML = `<span class="nome">${esc(s.nome)}</span>${ref}<span class="meta">${esc(meta)}</span>`;
    b.onclick = () => abrirSessao(s.id);
    const lixo = document.createElement("button");
    lixo.className = "lixeira";
    lixo.title = "Apagar treino";
    lixo.setAttribute("aria-label", `Apagar o treino ${s.nome}`);
    lixo.innerHTML = ICONE_LIXEIRA;
    lixo.onclick = () => apagarSessao(s);
    li.append(b, lixo);
    ul.appendChild(li);
  }
}

const ICONE_LIXEIRA = `<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor"
  stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14M10 11v6M14 11v6"/></svg>`;

// ------------------------------------------------------------ apagar (com confirmação)
// perigo=true: pergunta com Cancelar + botão vermelho. perigo=false: só um aviso com um botão.
function confirmar({ titulo, texto, botao, perigo = true }) {
  const dlg = $("#dlg-confirmar"), ok = $("#dlg-ok"), cancelar = $("#dlg-cancelar");
  $("#dlg-titulo").textContent = titulo;
  $("#dlg-texto").textContent = texto;
  $("#dlg-erro").textContent = "";
  ok.textContent = botao;
  ok.className = perigo ? "btn btn-perigo-cheio" : "btn primario";
  cancelar.classList.toggle("oculto", !perigo);
  dlg.returnValue = "";
  dlg.showModal();
  (perigo ? cancelar : ok).focus();   // numa exclusão, o foco começa no botão seguro
  return new Promise((ok) => {
    dlg.onclose = () => ok(dlg.returnValue === "ok");
  });
}

async function apagarSessao(s) {
  if (s.status === "processando") {
    await confirmar({
      titulo: "Treino em processamento",
      texto: `"${s.nome}" ainda está sendo processado. Espere terminar para apagar.`,
      botao: "Entendi", perigo: false,
    });
    return;
  }
  const qtd = s.resumo ? ` com ${s.resumo.arremessos} arremesso${s.resumo.arremessos === 1 ? "" : "s"}` : "";
  const sim = await confirmar({
    titulo: "Apagar treino?",
    texto: `"${s.nome}" (${s.criado_em}${qtd}) será apagado junto com o vídeo, o vídeo anotado e as métricas. Isso não pode ser desfeito.`,
    botao: "Apagar",
  });
  if (!sim) return;
  try {
    await api(`/api/sessoes/${s.id}`, { method: "DELETE" });
  } catch (e) {
    await confirmar({ titulo: "Não foi possível apagar", texto: e.message, botao: "Fechar", perigo: false });
    return;
  }
  if (estado.atual === s.id) { estado.atual = null; pararTimer(); mostrar("tela-envio"); }
  carregarLista();
}

// ------------------------------------------------------------ envio
function configurarEnvio() {
  const zona = $("#zona-envio"), input = $("#arquivo");
  input.onchange = () => input.files[0] && enviar(input.files[0]);
  zona.addEventListener("dragover", (e) => { e.preventDefault(); zona.classList.add("arrastando"); });
  zona.addEventListener("dragleave", () => zona.classList.remove("arrastando"));
  zona.addEventListener("drop", (e) => {
    e.preventDefault(); zona.classList.remove("arrastando");
    if (e.dataTransfer.files[0]) enviar(e.dataTransfer.files[0]);
  });
  $("#btn-novo").onclick = () => { estado.atual = null; pararTimer(); pararComp(); mostrar("tela-envio"); carregarLista(); };
}

function enviar(arquivo) {
  const barra = $("#envio-progresso");
  barra.classList.remove("oculto");
  const xhr = new XMLHttpRequest();
  const fd = new FormData();
  fd.append("arquivo", arquivo);
  xhr.upload.onprogress = (e) => e.lengthComputable && progressoBarra(barra, e.loaded / e.total, "Enviando");
  xhr.onload = async () => {
    barra.classList.add("oculto");
    $("#arquivo").value = "";
    if (xhr.status !== 200) return alert("Falha no envio: " + xhr.responseText);
    const meta = JSON.parse(xhr.responseText);
    await carregarLista();
    abrirSessao(meta.id);
  };
  xhr.onerror = () => { barra.classList.add("oculto"); alert("Falha no envio."); };
  xhr.open("POST", "/api/sessoes");
  xhr.send(fd);
}

function progressoBarra(el, frac, rotulo) {
  el.querySelector("div").style.width = `${Math.round(frac * 100)}%`;
  el.querySelector("span").textContent = `${rotulo} ${Math.round(frac * 100)}%`;
}

// ------------------------------------------------------------ sessão
function pararTimer() { if (estado.timer) clearTimeout(estado.timer); estado.timer = null; }

async function abrirSessao(id, forcarAro = false) {
  pararTimer();
  pararComp();
  estado.atual = id;
  mostrar("tela-sessao");
  carregarLista().catch(() => {});
  let m;
  try {
    m = await api(`/api/sessoes/${id}`);
  } catch (e) {
    if (estado.atual !== id) return;
    if (!e.semServidor) { estado.atual = null; mostrar("tela-envio"); return alert(e.message); }
    mostrarSemServidor();
    estado.timer = setTimeout(() => abrirSessao(id, forcarAro), 3000);
    return;
  }
  if (estado.atual !== id) return;
  esconderSemServidor();
  estado.status = m.status;
  $("#sessao-titulo").textContent = m.nome;
  $("#sessao-sub").textContent = `Enviado em ${m.criado_em}` + (m.video ? ` · ${(m.video.quadros / m.video.fps).toFixed(1)} s · ${Math.round(m.video.fps)} fps` : "");
  $("#sel-mao").value = m.mao || "d";

  const processando = ["na_fila", "processando"].includes(m.status);
  const aguardandoAro = !m.aro && !m.analise_pedida && m.status !== "pronto";
  $("#painel-status").classList.toggle("oculto", !processando && m.status !== "erro");
  const bComp = $("#btn-comparar");
  bComp.classList.toggle("oculto", !(m.status === "pronto" && m.resumo && m.resumo.arremessos > 0));
  bComp.onclick = () => abrirComparacao(m.id);
  const bRef = $("#btn-referencia");
  bRef.classList.toggle("oculto", m.status !== "pronto");
  bRef.textContent = m.referencia ? `★ Referência: ${m.referencia}` : "☆ Usar como referência";
  bRef.classList.toggle("ref-ativa", !!m.referencia);
  bRef.onclick = () => abrirDialogoRef(m);
  if (m.velocidade && m.velocidade !== 1) $("#sessao-sub").textContent += ` · câmera lenta ${1 / m.velocidade}×`;
  $("#btn-remarcar").classList.toggle("oculto", !["pronto", "erro"].includes(m.status));
  $("#btn-remarcar").textContent = m.status === "erro" ? "Tentar de novo" : "Remarcar aro / reanalisar";

  if (m.status === "erro") {
    $("#status-texto").textContent = (m.erro || "").includes("shutdown")
      ? "O processamento foi interrompido porque o servidor foi fechado. Clique em \"Tentar de novo\"."
      : "Erro no processamento: " + (m.erro || "desconhecido");
    $("#status-barra").classList.add("oculto");
  } else if (processando) {
    $("#status-barra").classList.remove("oculto");
    estado.eta = null;
    mostrarStatus(m);
  }

  const mostrarAro = forcarAro || ((processando || m.status === "detectado") && aguardandoAro);
  $("#painel-aro").classList.toggle("oculto", !mostrarAro);
  if (mostrarAro && m.video) prepararAro(m);
  else if (mostrarAro) $("#aro-info").textContent = "Aguardando a conversão do vídeo…";

  $("#painel-resultado").classList.toggle("oculto", !(m.status === "pronto" && m.resultado) || forcarAro);
  if (m.status === "pronto" && m.resultado && !forcarAro) renderResultado(m);

  if (processando) estado.timer = setTimeout(() => atualizarStatus(id), 1000);
}

async function atualizarStatus(id) {
  if (estado.atual !== id) return;
  let m;
  try {
    m = await api(`/api/sessoes/${id}`);
  } catch (e) {
    if (estado.atual !== id) return;
    if (!e.semServidor) return abrirSessao(id);        // ex.: treino apagado em outra aba
    mostrarSemServidor();
    estado.timer = setTimeout(() => atualizarStatus(id), 3000);
    return;
  }
  if (estado.atual !== id) return;
  if (estado.semServidor) return abrirSessao(id);      // voltou: recarrega tudo (o servidor pode ter retomado o trabalho)
  if (m.status !== estado.status) { estado.status = m.status; atualizarBotaoAnalisar(); }
  const painelAroAberto = !$("#painel-aro").classList.contains("oculto");
  if (["na_fila", "processando"].includes(m.status)) {
    mostrarStatus(m);
    if (Math.random() < 0.2) carregarLista().catch(() => {});   // atualiza o % na lista de vez em quando
    if (painelAroAberto && m.video && !estado.imgAro) prepararAro(m);
    estado.timer = setTimeout(() => atualizarStatus(id), 1000);
  } else if (m.status === "detectado" && painelAroAberto) {
    $("#painel-status").classList.add("oculto");
  } else {
    abrirSessao(id);
  }
}

function mostrarStatus(m) {
  const barra = $("#status-barra");
  let texto;
  if (m.status === "na_fila") {
    const n = m.na_frente || 0;
    texto = n > 0
      ? `Na fila: ${n === 1 ? "outro vídeo está" : `${n} vídeos estão`} sendo processado${n === 1 ? "" : "s"} antes deste (um de cada vez).`
      : "Na fila: começando em instantes.";
    barra.classList.add("oculto");
  } else {
    barra.classList.remove("oculto");
    const p = m.progresso || 0;
    texto = `${m.etapa || "Processando"}${tempoRestante(m.etapa, p)}.`;
    progressoBarra(barra, p, m.etapa || "");
  }
  if (m.analise_pedida) texto += " ✓ Análise agendada: começa sozinha quando a detecção terminar (não precisa ficar nesta tela).";
  else if (!m.aro) texto += " Enquanto isso, marque o aro abaixo.";
  $("#status-texto").textContent = texto;
}

// estimativa simples: velocidade observada desde que a etapa atual começou a ser acompanhada
function tempoRestante(etapa, p) {
  const agora = Date.now();
  if (!estado.eta || estado.eta.etapa !== etapa || p < estado.eta.p0) estado.eta = { etapa, t0: agora, p0: p };
  const { t0, p0 } = estado.eta, dt = (agora - t0) / 1000, dp = p - p0;
  if (dt < 4 || dp <= 0.01) return "";
  const s = Math.round(((1 - p) * dt) / dp);
  return s < 60 ? ` — cerca de ${Math.max(5, Math.ceil(s / 5) * 5)} s restantes` : ` — cerca de ${Math.round(s / 60)} min restantes`;
}

// ------------------------------------------------------------ marcação do aro
function prepararAro(m) {
  const dur = m.video.quadros / m.video.fps;
  const range = $("#aro-tempo");
  range.max = Math.max(0, dur - 0.1).toFixed(1);
  estado.fps = m.video.fps;
  estado.pontosAro = [];
  if (m.aro) {
    const { cx, cy, largura } = m.aro;
    estado.pontosAro = [[cx - largura / 2, cy], [cx + largura / 2, cy]];
    range.value = ((m.aro.quadro || 0) / m.video.fps).toFixed(1);   // mostra o quadro em que foi marcado
  }
  const box = $("#aro-quadro");
  if (!estado.imgAro) {
    estado.imgAro = document.createElement("img");
    estado.imgAro.alt = "Quadro do vídeo para marcar o aro";
    estado.imgAro.onload = desenharAro;
    box.insertBefore(estado.imgAro, box.firstChild);
  }
  const carregar = () => (estado.imgAro.src = `/api/sessoes/${m.id}/quadro?t=${range.value}`);
  range.oninput = () => {
    // pontos marcados valem para o quadro em que foram clicados
    if (estado.pontosAro.length) { estado.pontosAro = []; atualizarInfoAro(); }
    clearTimeout(range._t); range._t = setTimeout(carregar, 120);
  };
  carregar();
  atualizarInfoAro();
}

function canvasParaVideo(e) {
  const img = estado.imgAro, rect = img.getBoundingClientRect();
  return [(e.clientX - rect.left) * (img.naturalWidth / rect.width), (e.clientY - rect.top) * (img.naturalHeight / rect.height)];
}

function desenharAro() {
  const img = estado.imgAro, cv = $("#aro-canvas");
  if (!img || !img.naturalWidth) return;
  cv.width = img.naturalWidth; cv.height = img.naturalHeight;
  const ctx = cv.getContext("2d");
  ctx.clearRect(0, 0, cv.width, cv.height);
  const esp = Math.max(2, cv.width / 500);
  for (const [x, y] of estado.pontosAro) {
    ctx.fillStyle = "#f2762e"; ctx.strokeStyle = "#000"; ctx.lineWidth = esp / 2;
    ctx.beginPath(); ctx.arc(x, y, esp * 2.5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  }
  if (estado.pontosAro.length === 2) {
    const [[x1, y1], [x2, y2]] = estado.pontosAro;
    const cx = (x1 + x2) / 2, cy = (y1 + y2) / 2, l = Math.abs(x2 - x1);
    ctx.strokeStyle = "#28c8e6"; ctx.lineWidth = esp;
    ctx.beginPath(); ctx.ellipse(cx, cy, l / 2, Math.max(3, l / 10), 0, 0, Math.PI * 2); ctx.stroke();
  }
}

function atualizarInfoAro() {
  const n = estado.pontosAro.length;
  $("#aro-info").textContent = n === 0 ? "Clique na borda esquerda do aro" : n === 1 ? "Agora clique na borda direita" :
    `Aro marcado: ${Math.round(Math.abs(estado.pontosAro[1][0] - estado.pontosAro[0][0]))} px de largura`;
  $("#btn-analisar").disabled = n !== 2;
  atualizarBotaoAnalisar();
  desenharAro();
}

/** Enquanto o vídeo ainda processa, o botão agenda a análise em vez de rodar na hora. */
function atualizarBotaoAnalisar() {
  const b = $("#btn-analisar");
  const processando = ["na_fila", "processando"].includes(estado.status);
  b.textContent = processando ? "Analisar quando terminar ⏳" : "Analisar";
  b.title = processando
    ? "O vídeo ainda está sendo processado. A análise fica agendada e começa sozinha quando ele terminar."
    : "";
}

function mostrarSemServidor() {
  estado.semServidor = true;
  $("#painel-status").classList.remove("oculto");
  $("#painel-status").classList.add("alerta");
  $("#status-barra").classList.add("oculto");
  $("#status-texto").textContent = "⚠ " + MSG_SEM_SERVIDOR;
}

function esconderSemServidor() {
  estado.semServidor = false;
  $("#painel-status").classList.remove("alerta");
}

function configurarAro() {
  $("#aro-canvas").addEventListener("click", (e) => {
    if (!estado.imgAro || !estado.imgAro.naturalWidth) return;
    if (estado.pontosAro.length >= 2) estado.pontosAro = [];
    estado.pontosAro.push(canvasParaVideo(e));
    atualizarInfoAro();
  });
  $("#btn-limpar-aro").onclick = () => { estado.pontosAro = []; atualizarInfoAro(); };
  $("#btn-analisar").onclick = () => {
    const [[x1, y1], [x2, y2]] = estado.pontosAro;
    const quadro = Math.round(Number($("#aro-tempo").value) * (estado.fps || 30));
    pedirAnalise({ cx: (x1 + x2) / 2, cy: (y1 + y2) / 2, largura: Math.abs(x2 - x1), quadro });
  };
  $("#btn-sem-aro").onclick = () => pedirAnalise(null);
  $("#btn-remarcar").onclick = () => { estado.imgAro = null; $("#aro-quadro img")?.remove(); abrirSessao(estado.atual, true); };
  $("#btn-apagar").onclick = () => {
    const s = estado.sessoes.find((x) => x.id === estado.atual);
    if (s) apagarSessao(s);
  };
}

async function pedirAnalise(aro) {
  try {
    await api(`/api/sessoes/${estado.atual}/analisar`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ aro, mao: $("#sel-mao").value }),
    });
  } catch (e) { return alert(e.message); }
  $("#painel-aro").classList.add("oculto");
  abrirSessao(estado.atual);
}

// ------------------------------------------------------------ resultado
function renderResultado(m) {
  const r = m.resultado, refs = estado.refs.metricas, ordem = estado.refs.ordem;
  const arr = r.arremessos;

  $("#avisos").innerHTML = r.avisos.map((a) => `<div class="aviso">${esc(a)}</div>`).join("") +
    (r.deteccao && r.deteccao.pose_pct < 70 ? `<div class="aviso">O corpo foi detectado em só ${r.deteccao.pose_pct}% dos quadros: aproxime a câmera ou melhore a iluminação.</div>` : "");

  const video = $("#video");
  const src = `/arquivos/${m.id}/anotado.mp4?v=${encodeURIComponent(r.gerado_em)}`;
  if (video.dataset.src !== src) { video.src = src; video.dataset.src = src; }
  document.querySelectorAll(".vel button").forEach((b) => {
    b.onclick = () => {
      video.playbackRate = Number(b.dataset.vel);
      document.querySelectorAll(".vel button").forEach((x) => x.classList.toggle("ativo", x === b));
    };
  });

  // tiles
  const s = r.resumo;
  const decididos = s.cestas + s.erros;
  const pct = decididos ? Math.round((100 * s.cestas) / decididos) + "%" : "—";
  $("#tiles").innerHTML = `
    <div class="tile"><div class="v">${s.total}</div><div class="r">arremessos analisados</div></div>
    <div class="tile"><div class="v">${decididos ? `${s.cestas}/${decididos}` : "—"}</div><div class="r">cestas prováveis${s.indefinidos ? ` (${s.indefinidos} indefinidos)` : ""}</div></div>
    <div class="tile"><div class="v">${pct}</div><div class="r">aproveitamento</div></div>`;

  // foco: o que trabalhar
  const itens = [];
  for (const k of ordem) {
    const sm = s.metricas[k];
    if (!sm || !refs[k].faixa) continue;
    if (sm.status === "atencao" && refs[k][sm.media < refs[k].faixa[0] ? "baixo" : "alto"]) {
      itens.push({ tipo: "", k, peso: distanciaFaixa(sm.media, refs[k].faixa),
        titulo: `${refs[k].rotulo}: média ${fmtNum(sm.media, casasDe(refs[k].unidade))}${refs[k].unidade}`,
        texto: refs[k][sm.media < refs[k].faixa[0] ? "baixo" : "alto"] });
    }
  }
  itens.sort((a, b) => b.peso - a.peso);
  const variacoes = ordem
    .filter((k) => s.metricas[k] && s.metricas[k].desvio !== null && refs[k].faixa && s.metricas[k].n >= 3)
    .map((k) => ({ k, rel: s.metricas[k].desvio / ((topo(refs[k].faixa) ?? refs[k].faixa[0] * 1.5) - refs[k].faixa[0] || 1) }))
    .sort((a, b) => b.rel - a.rel);
  const foco = itens.slice(0, 3);
  if (variacoes.length && variacoes[0].rel > 0.2) {
    const k = variacoes[0].k, sm = s.metricas[k];
    foco.push({ tipo: "var", titulo: `Pouca repetição: ${refs[k].rotulo}`,
      texto: `Varia ±${fmtNum(sm.desvio, casasDe(refs[k].unidade) || 1)}${refs[k].unidade} entre arremessos (de ${fmtNum(sm.min, casasDe(refs[k].unidade))} a ${fmtNum(sm.max, casasDe(refs[k].unidade))}). Trabalhe esse ponto para ter um arremesso igual sempre.` });
  }
  const comparacao = compararCestaErro(s, refs, ordem);
  if (comparacao) foco.push({ tipo: "var", titulo: "Cesta × erro", texto: comparacao });
  if (!foco.length && arr.length) foco.push({ tipo: "bom", titulo: "Mecânica dentro das referências", texto: "Nenhuma métrica fora da faixa na média. Continue buscando repetição." });
  $("#foco").innerHTML = (foco.length ? "<h4>O que trabalhar</h4>" : "") + foco.map((f) =>
    `<div class="item-foco ${f.tipo}"><b>${esc(f.titulo)}</b><p>${esc(f.texto)}</p></div>`).join("");

  // cards
  const principais = ["angulo_soltura", "angulo_entrada", "joelho_dip", "cotovelo_set", "tempo_salto", "follow_through"];
  $("#cards").innerHTML = arr.map((a) => {
    const linhas = principais.filter((k) => a.metricas[k].valor !== null).map((k) => {
      const mt = a.metricas[k], un = refs[k].unidade;
      const ic = mt.status === "ok" ? '<span class="ic ok" aria-label="dentro da referência">✓</span>' :
        mt.status === "atencao" ? '<span class="ic atencao" aria-label="atenção">!</span>' : "";
      return `<dt>${esc(refs[k].rotulo)}</dt><dd>${fmtNum(mt.valor, casasDe(un))}${un}${ic}</dd>`;
    }).join("");
    const rot = { cesta: "✓ Cesta", erro: "✗ Erro", indefinido: "? Indefinido" }[a.resultado];
    return `<div class="card" tabindex="0" data-t="${a.inicio / r.fps}" role="button" aria-label="Ver arremesso ${a.numero} no vídeo">
      <img src="/arquivos/${m.id}/soltura_${a.numero}.jpg?v=${encodeURIComponent(r.gerado_em)}" alt="Momento da soltura do arremesso ${a.numero}" loading="lazy">
      <div class="corpo"><div class="linha1"><b>#${a.numero} · ${fmtNum(a.soltura / r.fps, 1)} s</b><span class="selo ${a.resultado}">${rot}</span></div>
      <dl>${linhas}</dl></div></div>`;
  }).join("") || '<p class="sub">Nenhum arremesso encontrado neste vídeo.</p>';
  document.querySelectorAll(".card").forEach((c) => {
    const ir = () => { video.currentTime = Number(c.dataset.t); video.play(); video.scrollIntoView({ behavior: "smooth", block: "center" }); };
    c.onclick = ir;
    c.onkeydown = (e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), ir());
  });

  // métricas
  $("#metricas").innerHTML = ordem.filter((k) => s.metricas[k]).map((k) => blocoMetrica(k, refs[k], s.metricas[k], arr)).join("");
  ligarTooltips();
  $("#tabela").innerHTML = tabela(arr, refs, ordem);
}

function distanciaFaixa(v, [lo, hi]) {
  const larg = (hi === null ? Math.abs(lo) * 0.5 : hi - lo) || 1;
  return v < lo ? (lo - v) / larg : (v - hi) / larg;
}

function compararCestaErro(s, refs, ordem) {
  if (s.cestas < 2 || s.erros < 2) return null;
  let melhor = null;
  for (const k of ordem) {
    const sm = s.metricas[k];
    if (!sm || sm.media_cesta === null || sm.media_erro === null || !sm.desvio) continue;
    const dif = Math.abs(sm.media_cesta - sm.media_erro) / sm.desvio;
    if (!melhor || dif > melhor.dif) melhor = { k, dif, sm };
  }
  if (!melhor || melhor.dif < 0.8) return null;
  const { k, sm } = melhor, un = refs[k].unidade, c = casasDe(un);
  return `A maior diferença entre cestas e erros está em ${refs[k].rotulo.toLowerCase()}: ${fmtNum(sm.media_cesta, c)}${un} nas cestas contra ${fmtNum(sm.media_erro, c)}${un} nos erros.`;
}

function blocoMetrica(k, ref, sm, arr) {
  const un = ref.unidade, c = casasDe(un);
  const vals = arr.map((a) => ({ n: a.numero, v: a.metricas[k].valor, st: a.metricas[k].status, res: a.resultado })).filter((x) => x.v !== null);
  let lo = Math.min(...vals.map((x) => x.v)), hi = Math.max(...vals.map((x) => x.v));
  if (ref.faixa) {
    // mostra a faixa inteira, mas sem esticar o eixo por causa de limites "abertos" (ex.: 5 s, 181°)
    const [f0, f1] = ref.faixa;
    lo = Math.min(lo, f0);
    if (f1 !== null) hi = Math.max(hi, f1);
    else hi = Math.max(hi, f0 + Math.abs(f0) * 0.1);
  }
  const pad = (hi - lo) * 0.08 || 1; lo -= pad; hi += pad;
  const W = 340, x = (v) => 8 + ((v - lo) / (hi - lo)) * (W - 16), yb = 30;
  let svg = `<svg viewBox="0 0 ${W} 54" role="img" aria-label="${esc(ref.rotulo)}: ${vals.length} arremessos, média ${fmtNum(sm.media, c)}${un}">`;
  if (ref.faixa) {
    const a = x(Math.max(ref.faixa[0], lo)), b = x(Math.min(ref.faixa[1], hi));
    svg += `<rect class="faixa" x="${a}" y="10" width="${Math.max(0, b - a)}" height="34" rx="4"/>`;
  }
  svg += `<line class="eixo" x1="8" x2="${W - 8}" y1="${yb + 14}" y2="${yb + 14}"/>`;
  svg += `<line class="media" x1="${x(sm.media)}" x2="${x(sm.media)}" y1="8" y2="${yb + 14}"><title>média</title></line>`;
  // empilha pontos muito próximos
  const usados = [];
  for (const p of vals) {
    const px = x(p.v);
    let nivel = 0;
    while (usados.some((u) => u.n === nivel && Math.abs(u.x - px) < 9)) nivel++;
    usados.push({ x: px, n: nivel });
    const cy = yb - nivel * 9;
    const cor = p.st === "ok" ? "var(--ok)" : p.st === "atencao" ? "var(--atencao)" : "var(--azul)";
    const resTxt = { cesta: "cesta", erro: "erro", indefinido: "resultado indefinido" }[p.res];
    svg += `<circle class="ponto" cx="${px}" cy="${cy}" r="5" fill="${cor}" data-dica="Arremesso #${p.n}: ${fmtNum(p.v, c)}${un} · ${resTxt}"/>`;
  }
  svg += `<text x="8" y="53">${fmtNum(lo + pad, c)}</text><text x="${W - 8}" y="53" text-anchor="end">${fmtNum(hi - pad, c)}</text></svg>`;
  const selo = sm.status === "ok" ? '<span class="selo ok">✓ na referência</span>' : sm.status === "atencao" ? '<span class="selo atencao">! atenção</span>' : "";
  const faixaTxt = !ref.faixa ? "" : ref.faixa[1] === null
    ? ` · referência ≥ ${fmtNum(ref.faixa[0], c)}${un}`
    : ` · referência ${fmtNum(ref.faixa[0], c)} a ${fmtNum(ref.faixa[1], c)}${un}`;
  const dica = sm.status === "atencao" ? ref[sm.media < ref.faixa[0] ? "baixo" : "alto"] : "";
  return `<div class="metrica"><div class="cab"><b>${esc(ref.rotulo)}</b>${selo}</div>
    <div class="val">média ${fmtNum(sm.media, c)}${un}${sm.desvio !== null ? ` ± ${fmtNum(sm.desvio, c || 1)}` : ""}${faixaTxt}</div>
    <div class="exp">${esc(ref.explica)}</div>${svg}${dica ? `<div class="dica">${esc(dica)}</div>` : ""}</div>`;
}

function ligarTooltips() {
  const tip = $("#dica-flutuante");
  document.querySelectorAll("[data-dica]").forEach((el) => {
    el.addEventListener("mouseenter", () => { tip.textContent = el.dataset.dica; tip.classList.remove("oculto"); });
    el.addEventListener("mousemove", (e) => { tip.style.left = e.clientX + 12 + "px"; tip.style.top = e.clientY + 12 + "px"; });
    el.addEventListener("mouseleave", () => tip.classList.add("oculto"));
  });
}

function tabela(arr, refs, ordem) {
  if (!arr.length) return "";
  const cols = ordem.filter((k) => arr.some((a) => a.metricas[k].valor !== null));
  const cab = `<tr><th>#</th><th>Tempo</th><th>Resultado</th>${cols.map((k) => `<th>${esc(refs[k].rotulo)} (${refs[k].unidade})</th>`).join("")}</tr>`;
  const linhas = arr.map((a) => `<tr><td>${a.numero}</td><td>${fmtNum(a.t_soltura, 1)} s</td><td>${a.resultado}</td>${cols.map((k) => {
    const mt = a.metricas[k];
    return `<td>${fmtNum(mt.valor, casasDe(refs[k].unidade))}${mt.status === "atencao" ? " !" : ""}</td>`;
  }).join("")}</tr>`).join("");
  return `<div class="tabela-wrap"><table>${cab}${linhas}</table></div>`;
}

// ------------------------------------------------------------ referência
function abrirDialogoRef(m) {
  const dlg = $("#dlg-ref");
  $("#ref-nome").value = m.referencia || "";
  $("#ref-vel").value = String(m.velocidade || 1);
  $("#ref-remover").classList.toggle("oculto", !m.referencia);
  $("#dlg-ref-titulo").textContent = m.referencia ? "Editar referência" : "Usar como referência";
  dlg.returnValue = "";
  dlg.showModal();
  $("#ref-nome").focus();
  dlg.onclose = async () => {
    const acao = dlg.returnValue;
    if (acao !== "salvar" && acao !== "remover") return;
    const corpo = acao === "remover"
      ? { referencia: null, velocidade: m.velocidade || 1 }
      : { referencia: $("#ref-nome").value, velocidade: Number($("#ref-vel").value) };
    try {
      await api(`/api/sessoes/${m.id}/referencia`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(corpo),
      });
    } catch (e) {
      await confirmar({ titulo: "Não foi possível salvar", texto: e.message, botao: "Fechar", perigo: false });
      return;
    }
    abrirSessao(m.id);
  };
}

// ------------------------------------------------------------ comparação (página própria)
// Sincronia pela SOLTURA, em tempo real (segundos): tau = 0 na soltura, negativo antes.
// Num clipe em câmera lenta (velocidade v), 1 s real = 1/v s de vídeo.
const comp = { A: null, B: null, ref: null, sessao: null, tau: -0.8, rate: 0.25, tocando: false, raf: 0, ini: -1.2, fim: 1.0 };
const guardar = (k, v) => { try { localStorage.setItem(k, v); } catch (_) {} };
const lembrar = (k) => { try { return localStorage.getItem(k); } catch (_) { return null; } };
const RES_TXT = { cesta: "cesta", erro: "erro", indefinido: "resultado indefinido" };

function tempoVideo(lado, tau) { return lado.t0 + tau / lado.vel; }

async function abrirComparacao(id) {
  pararTimer();
  pararComp();
  const m = await api(`/api/sessoes/${id}`);
  if (!m.resultado || !m.resultado.arremessos.length) return;
  estado.atual = id;
  mostrar("tela-comparar");
  carregarLista();
  comp.sessao = m;
  $("#comp-sub").textContent = `Treino: ${m.nome} · ${m.criado_em}`;

  const refsDisp = estado.sessoes.filter((s) => s.referencia && s.status === "pronto" && s.id !== m.id);
  const selRef = $("#comp-ref");
  selRef.innerHTML = `<option value="${m.id}">Este mesmo treino (dois arremessos dele)</option>` +
    refsDisp.map((s) => `<option value="${s.id}">★ ${esc(s.referencia)} (${esc(s.criado_em)})</option>`).join("");
  const ult = lembrar("shotlab.ultimaRef");
  if (ult && refsDisp.some((s) => s.id === ult)) selRef.value = ult;
  $("#comp-dica").textContent = refsDisp.length ? "" :
    "Dica: abra o seu melhor treino e clique em ☆ Usar como referência para poder compará-lo com os próximos.";

  selRef.onchange = carregarRef;
  $("#comp-meu").onchange = montarLados;
  $("#comp-dele").onchange = montarLados;
  $("#comp-espelhar").checked = lembrar("shotlab.espelhar") === "1";
  $("#comp-espelhar").onchange = (e) => { guardar("shotlab.espelhar", e.target.checked ? "1" : "0"); aplicarEspelho(); };
  await carregarRef();
}

const opcoesArremesso = (arr) =>
  arr.map((a) => `<option value="${a.numero}">#${a.numero} · ${RES_TXT[a.resultado]}</option>`).join("");

async function carregarRef() {
  const m = comp.sessao, selRef = $("#comp-ref");
  const mesmo = selRef.value === m.id;
  if (!mesmo) guardar("shotlab.ultimaRef", selRef.value);
  const r = mesmo ? m : await api(`/api/sessoes/${selRef.value}`);
  comp.ref = r;
  const meus = m.resultado.arremessos, deles = (r.resultado && r.resultado.arremessos) || [];
  $("#comp-meu").innerHTML = opcoesArremesso(meus);
  $("#comp-dele").innerHTML = opcoesArremesso(deles);
  if (!deles.length) { $("#comp-lb").textContent = "Esta referência não tem arremessos analisados."; return; }
  // esquerda: de preferência um erro; direita: de preferência uma cesta (e não o mesmo arremesso)
  const esq = meus.find((a) => a.resultado === "erro") || meus[0];
  const dir = deles.find((a) => a.resultado === "cesta" && !(mesmo && a.numero === esq.numero)) ||
    deles.find((a) => !(mesmo && a.numero === esq.numero)) || deles[0];
  $("#comp-meu").value = esq.numero;
  $("#comp-dele").value = dir.numero;
  montarLados();
}

function montarLados() {
  pararComp();
  const m = comp.sessao, r = comp.ref;
  if (!m || !r) return;
  const mesmo = m.id === r.id;
  const lado = (sess, numero, el) => {
    const res = sess.resultado;
    const a = res.arremessos.find((x) => x.numero === Number(numero)) || res.arremessos[0];
    const src = `/arquivos/${sess.id}/anotado.mp4?v=${encodeURIComponent(res.gerado_em)}`;
    if (el.dataset.src !== src) { el.src = src; el.dataset.src = src; }
    return { el, t0: a.soltura / res.fps, vel: res.velocidade || 1, fpsReal: res.fps_real || res.fps, a };
  };
  comp.A = lado(m, $("#comp-meu").value, $("#comp-va"));
  comp.B = lado(r, $("#comp-dele").value, $("#comp-vb"));
  const leg = (l, prefixo, extra) => `${prefixo}arremesso #${l.a.numero} · ${RES_TXT[l.a.resultado]}${extra}`;
  $("#comp-la").textContent = leg(comp.A, mesmo ? "" : "Este treino · ", "");
  $("#comp-lb").textContent = leg(comp.B, mesmo ? "" : `★ ${r.referencia} · `,
    comp.B.vel !== 1 ? ` · clipe em câmera lenta ${1 / comp.B.vel}×` : "");
  aplicarEspelho();
  const posicionar = () => irPara(-0.8);
  for (const l of [comp.A, comp.B]) {
    if (l.el.readyState < 1) l.el.addEventListener("loadedmetadata", posicionar, { once: true });
  }
  posicionar();
}

function aplicarEspelho() {
  $("#comp-vb").style.transform = $("#comp-espelhar").checked ? "scaleX(-1)" : "";
}

function irPara(tau) {
  comp.tau = Math.min(comp.fim, Math.max(comp.ini, tau));
  for (const l of [comp.A, comp.B]) if (l) l.el.currentTime = Math.max(0, tempoVideo(l, comp.tau));
  atualizarTau();
}

function atualizarTau() {
  $("#comp-tau").value = comp.tau.toFixed(2);
  const t = comp.tau;
  $("#comp-tau-txt").textContent = Math.abs(t) < 0.005 ? "momento da soltura" :
    `${t < 0 ? "−" : "+"}${fmtNum(Math.abs(t), 2)} s ${t < 0 ? "antes da soltura" : "depois da soltura"}`;
}

function tocarComp() {
  if (!comp.A || !comp.B) return;
  if (comp.tau >= comp.fim - 0.01) irPara(comp.ini);
  comp.tocando = true;
  $("#comp-play").textContent = "⏸ Pausar";
  for (const l of [comp.A, comp.B]) {
    l.el.playbackRate = Math.min(16, Math.max(0.0625, comp.rate / l.vel));
    l.el.currentTime = Math.max(0, tempoVideo(l, comp.tau));
    l.el.play().catch(() => {});
  }
  const passo = () => {
    if (!comp.tocando) return;
    comp.tau = (comp.A.el.currentTime - comp.A.t0) * comp.A.vel;
    // o vídeo da direita segue o da esquerda; se derivar, é reposicionado
    const alvoB = tempoVideo(comp.B, comp.tau);
    if (Math.abs(comp.B.el.currentTime - alvoB) > 0.12 * comp.rate / comp.B.vel + 0.04) comp.B.el.currentTime = Math.max(0, alvoB);
    if (comp.tau >= comp.fim || comp.A.el.ended) {   // repete o trecho em volta da soltura
      pararComp(); irPara(comp.ini); tocarComp(); return;
    }
    atualizarTau();
    comp.raf = requestAnimationFrame(passo);
  };
  comp.raf = requestAnimationFrame(passo);
}

function pararComp() {
  comp.tocando = false;
  cancelAnimationFrame(comp.raf);
  for (const l of [comp.A, comp.B]) if (l) l.el.pause();
  const b = $("#comp-play");
  if (b) b.textContent = "▶ Tocar";
}

function configurarComparacao() {
  $("#comp-play").onclick = () => (comp.tocando ? pararComp() : tocarComp());
  $("#comp-tau").oninput = (e) => { pararComp(); irPara(Number(e.target.value)); };
  // um quadro do clipe com mais quadros por segundo real (o mais fino dos dois)
  const passoQuadro = () => 1 / Math.max(comp.A?.fpsReal || 30, comp.B?.fpsReal || 30);
  $("#comp-quadro-ant").onclick = () => { pararComp(); irPara(comp.tau - passoQuadro()); };
  $("#comp-quadro-prox").onclick = () => { pararComp(); irPara(comp.tau + passoQuadro()); };
  document.querySelectorAll("[data-cvel]").forEach((b) => {
    b.onclick = () => {
      comp.rate = Number(b.dataset.cvel);
      document.querySelectorAll("[data-cvel]").forEach((x) => x.classList.toggle("ativo", x === b));
      if (comp.tocando) { pararComp(); tocarComp(); }
    };
  });
  $("#comp-voltar").onclick = () => comp.sessao && abrirSessao(comp.sessao.id);
  const ajuda = () => { estado.atual = null; pararTimer(); pararComp(); mostrar("tela-ajuda"); carregarLista(); simular(); };
  $("#btn-ajuda").onclick = ajuda;
  $("#btn-ajuda-2").onclick = ajuda;
}

// ------------------------------------------------------------ início
(async function iniciar() {
  configurarEnvio();
  configurarAro();
  configurarComparacao();
  estado.refs = await api("/api/referencias");
  await carregarLista();
  mostrar("tela-envio");
})();
