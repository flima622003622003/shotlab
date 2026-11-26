// Processamento completo no navegador: quadros do vídeo -> detecção -> câmera -> aro -> métricas.
import { DetectorBola, DetectorPose } from "./deteccao.js";
import {
  aplicar, caixasDe, carregarOpenCV, corrigirComAro, deslocamentoMax, escalaDe, EstimadorMovimento,
  inv, modeloAro, mul, SeguidorAro,
} from "./movimento.js";
import { poseParaArray, rastrearBola } from "./rastreio.js";
import { analisar as analisarMetricas } from "./analise.js";

export const LADO_MAIOR = 960;      // resolução de trabalho (o vídeo original não é alterado)
export const FPS_MAX = 60;          // vídeos 120/240 fps são amostrados a 60

// ------------------------------------------------------------ vídeo
export async function abrirVideo(blob) {
  const video = document.createElement("video");
  video.muted = true; video.playsInline = true; video.preload = "auto";
  video.setAttribute("playsinline", ""); video.setAttribute("muted", "");
  Object.assign(video.style, { position: "fixed", left: "-10px", top: "-10px", width: "2px", height: "2px", opacity: "0", pointerEvents: "none" });
  document.body.appendChild(video);
  const url = URL.createObjectURL(blob);
  video.src = url;
  await new Promise((ok, erro) => {
    video.onloadedmetadata = ok;
    video.onerror = () => erro(new Error("O navegador não conseguiu abrir este vídeo (formato não suportado?)."));
  });
  const esc = Math.min(1, LADO_MAIOR / Math.max(video.videoWidth, video.videoHeight));
  const W = Math.round(video.videoWidth * esc), H = Math.round(video.videoHeight * esc);
  const fechar = () => { video.remove(); URL.revokeObjectURL(url); };
  return { video, W, H, duracao: video.duration, fechar };
}

/** Estima o fps tocando um trecho curto e medindo o intervalo entre quadros. */
export async function estimarFps(video) {
  if (!("requestVideoFrameCallback" in HTMLVideoElement.prototype)) return 30;
  const tempos = [];
  await new Promise((ok) => {
    let n = 0;
    const cb = (_, meta) => { tempos.push(meta.mediaTime); if (++n < 20) video.requestVideoFrameCallback(cb); else ok(); };
    video.requestVideoFrameCallback(cb);
    video.play().catch(ok);
    setTimeout(ok, 2500);
  });
  video.pause();
  const d = [];
  for (let i = 1; i < tempos.length; i++) { const x = tempos[i] - tempos[i - 1]; if (x > 0.001) d.push(x); }
  if (d.length < 4) return 30;
  d.sort((a, b) => a - b);
  const bruto = 1 / d[d.length >> 1];
  const comuns = [24, 25, 30, 48, 50, 60, 90, 120, 240];
  const perto = comuns.reduce((a, b) => (Math.abs(b - bruto) < Math.abs(a - bruto) ? b : a));
  return Math.abs(perto - bruto) / perto < 0.1 ? perto : Math.round(bruto);
}

export function irPara(video, t) {
  return new Promise((ok) => {
    const fim = () => { clearTimeout(tm); video.removeEventListener("seeked", fim); ok(); };
    const tm = setTimeout(fim, 3000);
    video.addEventListener("seeked", fim);
    video.currentTime = t;
  });
}

// ------------------------------------------------------------ detecção
/**
 * Passa por todos os quadros. Retorna o que precisa ser guardado para (re)analisar
 * sem detectar de novo: poses, bolas, matrizes da câmera.
 */
export async function detectar(blob, { aoProgresso = () => {}, cancelado = () => false, fps: fpsDado = null } = {}) {
  aoProgresso("Preparando o vídeo", 0);
  const v = await abrirVideo(blob);
  try {
    // usa o mesmo fps da tela do aro (o número do quadro marcado precisa bater)
    const fpsVideo = fpsDado || await estimarFps(v.video);
    const fps = Math.min(fpsVideo, FPS_MAX);
    const n = Math.max(1, Math.floor(v.duracao * fps));
    aoProgresso("Baixando os modelos (só na primeira vez)", 0);
    const [pose, bola, cv] = await Promise.all([DetectorPose.criar(), DetectorBola.criar(), carregarOpenCV()]);
    const mov = new EstimadorMovimento(cv);
    const canvas = document.createElement("canvas");
    canvas.width = v.W; canvas.height = v.H;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    const poses = [], bolas = [], Ts = [];
    const t0 = performance.now(), tempos = { quadro: 0, pose: 0, bola: 0, camera: 0 };
    const medir = async (chave, fn) => { const a = performance.now(); const r = await fn(); tempos[chave] += performance.now() - a; return r; };
    try {
      for (let i = 0; i < n; i++) {
        if (cancelado()) throw new Error("cancelado");
        await medir("quadro", async () => { await irPara(v.video, (i + 0.5) / fps); ctx.drawImage(v.video, 0, 0, v.W, v.H); });
        const p = await medir("pose", () => pose.detectar(canvas, Math.round((i * 1000) / fps)));
        const b = await medir("bola", () => bola.detectar(canvas));
        poses.push(p); bolas.push(b);
        Ts.push(await medir("camera", () => mov.processar(canvas, caixasDe(p, b))));
        if (i % 3 === 0) {
          const dt = (performance.now() - t0) / 1000, resta = (dt / (i + 1)) * (n - i - 1);
          aoProgresso("Detectando corpo e bola", (i + 1) / n, resta);
        }
        // devolve o controle ao navegador entre quadros (tela continua respondendo)
        await new Promise((r) => setTimeout(r, 0));
      }
    } finally {
      pose.fechar(); mov.fechar();
    }
    const msPorQuadro = Object.fromEntries(Object.entries(tempos).map(([k, v2]) => [k, Math.round(v2 / n)]));
    console.info("[ShotLab] ms por quadro:", msPorQuadro, "bola:", bola.provedor, bola.tamanho);
    return {
      fps, fpsVideo, W: v.W, H: v.H, n, duracao: v.duracao, poses, bolas, Ts, falhas: mov.falhas,
      provedorBola: bola.provedor, tamanhoBola: bola.tamanho, segundos: Math.round((performance.now() - t0) / 1000), msPorQuadro,
    };
  } finally {
    v.fechar();
  }
}

/** Segunda passada (só se a câmera se mexeu): segue o aro e corrige as matrizes. */
export async function seguirAro(blob, det, aro, { aoProgresso = () => {}, cancelado = () => false } = {}) {
  if (!aro || deslocamentoMax(det.Ts) <= 5) return { Ts: det.Ts, pct: null };
  const cv = await carregarOpenCV();
  const v = await abrirVideo(blob);
  try {
    const canvas = document.createElement("canvas");
    canvas.width = det.W; canvas.height = det.H;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    const q = Math.min(Math.max(0, aro.quadro || 0), det.n - 1);
    await irPara(v.video, (q + 0.5) / det.fps);
    ctx.drawImage(v.video, 0, 0, det.W, det.H);
    const m = modeloAro(cv, canvas, aro);
    if (!m) return { Ts: det.Ts, pct: 0 };
    const centros = new Array(det.n).fill(null), conf = new Array(det.n).fill(false);
    try {
      // a partir do quadro marcado: para frente e depois para trás
      const ordem = [];
      for (let t = q; t < det.n; t++) ordem.push([t, 0]);
      for (let t = q - 1; t >= 0; t--) ordem.push([t, 1]);
      const seguidores = [new SeguidorAro(m, q, det.Ts), new SeguidorAro(m, q, det.Ts)];
      for (let i = 0; i < ordem.length; i++) {
        const [t, lado] = ordem[i];
        if (cancelado()) throw new Error("cancelado");
        await irPara(v.video, (t + 0.5) / det.fps);
        ctx.drawImage(v.video, 0, 0, det.W, det.H);
        const r = seguidores[lado].passo(cv, canvas, t);
        if (r.centro) { centros[t] = r.centro; conf[t] = r.ok; }
        if (i % 5 === 0) aoProgresso("Seguindo o aro no vídeo", (i + 1) / det.n);
      }
    } finally { m.modelo.delete(); }
    const pct = Math.round((1000 * conf.filter(Boolean).length) / det.n) / 10;
    return { Ts: corrigirComAro(det.Ts, aro, centros, conf), pct };
  } finally {
    v.fechar();
  }
}

// ------------------------------------------------------------ análise
export function analisar(det, Ts, aro, mao = "d", velocidade = 1, aroPct = null) {
  const fpsReal = det.fps / (velocidade || 1);
  const pose = poseParaArray(det.poses);
  const { bola, interp } = rastrearBola(det.bolas, fpsReal);
  const poseRef = pose.map((l, t) => l.map((p) => (p ? aplicar(Ts[t], p) : null)));
  const bolaRef = bola.map((b, t) => (b ? [...aplicar(Ts[t], b), b[2] * escalaDe(Ts[t])] : null));
  let aroRef = null;
  if (aro) {
    const q = Math.min(Math.max(0, aro.quadro || 0), Ts.length - 1);
    const [cx, cy] = aplicar(Ts[q], [aro.cx, aro.cy]);
    aroRef = { cx, cy, largura: aro.largura * escalaDe(Ts[q]) };
  }
  const res = analisarMetricas(poseRef, bolaRef, fpsReal, aroRef, mao);
  const desl = deslocamentoMax(Ts);
  if (det.falhas > 0.1 * det.n) {
    res.avisos.push(`Não foi possível compensar o movimento da câmera em ${det.falhas} quadros (pouco cenário visível ou movimento brusco). As medidas desses trechos podem estar erradas.`);
  } else if (desl > 15) {
    res.avisos.push(`A câmera se moveu durante o vídeo (até ${Math.round(desl)} px) e o movimento foi compensado. Para mais precisão, apoie o celular.`);
  }
  if (aroPct !== null && aroPct < 25) {
    res.avisos.push("Não consegui reconhecer o aro em boa parte do vídeo; a marcação azul pode sair do lugar. Tente marcar o aro num quadro em que ele apareça nítido e sem a bola na frente.");
  }
  if (res.avisos.some((a) => a.includes("gravidade"))) {
    res.avisos.push(velocidade === 1
      ? "Se este vídeo estiver em câmera lenta, informe a velocidade nas opções do treino: tempos e velocidades dependem disso."
      : `Este vídeo está marcado como câmera lenta ${1 / velocidade}×. Se a gravidade medida estiver longe de 9,8, confira essa velocidade.`);
  }
  const comPose = det.poses.filter(Boolean).length;
  Object.assign(res, {
    fps: det.fps, fps_real: fpsReal, velocidade, aro, aro_referencia: aroRef, mao,
    quadros: det.n, W: det.W, H: det.H,
    deteccao: { pose_pct: Math.round((1000 * comPose) / det.n) / 10, bola_pct: Math.round((1000 * bola.filter(Boolean).length) / det.n) / 10 },
    camera: { deslocamento_max_px: Math.round(desl), quadros_sem_compensacao: det.falhas, aro_rastreado_pct: aroPct },
    gerado_em: new Date().toISOString(),
    // dados para desenhar sobre o vídeo
    desenho: { pose, bola, bolaRef, interp, Ts },
  });
  return res;
}
