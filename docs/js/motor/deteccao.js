// Detecção por quadro, no navegador: pose (MediaPipe) e bola (YOLO11n em ONNX, classe COCO "sports ball").
import { FilesetResolver, PoseLandmarker } from "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/vision_bundle.mjs";

const MP_WASM = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm";
const ORT_JS = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/ort.webgpu.min.js";
const ORT_DIR = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/";
const MODELO_POSE = new URL("../../modelos/pose_landmarker_full.task", import.meta.url).href;
const MODELO_BOLA = (tam) => new URL(`../../modelos/yolo11n_${tam}.onnx`, import.meta.url).href;
const CLASSE_BOLA = 32;
// diagnóstico: ?pose=cpu e/ou ?bola=wasm forçam o processador
const PARAM = new URLSearchParams(location.search);

import { PONTOS } from "./pontos.js";
export { PONTOS };

export function carregarScript(src) {
  return new Promise((ok, erro) => {
    if (document.querySelector(`script[src="${src}"]`)) return ok();
    const s = document.createElement("script");
    s.src = src; s.async = true; s.crossOrigin = "anonymous";
    s.onload = ok; s.onerror = () => erro(new Error("Falha ao baixar " + src));
    document.head.appendChild(s);
  });
}

export class DetectorPose {
  static async criar() {
    const arquivos = await FilesetResolver.forVisionTasks(MP_WASM);
    const opcoes = (delegate) => ({
      baseOptions: { modelAssetPath: MODELO_POSE, delegate },
      runningMode: "VIDEO", numPoses: 1,
      minPoseDetectionConfidence: 0.5, minTrackingConfidence: 0.5,
    });
    let det;
    if (PARAM.get("pose") === "cpu") det = await PoseLandmarker.createFromOptions(arquivos, opcoes("CPU"));
    else try { det = await PoseLandmarker.createFromOptions(arquivos, opcoes("GPU")); }
    catch (_) { det = await PoseLandmarker.createFromOptions(arquivos, opcoes("CPU")); }
    const d = new DetectorPose(); d.det = det; return d;
  }

  detectar(canvas, tMs) {
    const res = this.det.detectForVideo(canvas, tMs);
    if (!res.landmarks || !res.landmarks.length) return null;
    const lm = res.landmarks[0], W = canvas.width, H = canvas.height, saida = {};
    for (const [nome, i] of Object.entries(PONTOS)) {
      const p = lm[i];
      saida[nome] = [+(p.x * W).toFixed(1), +(p.y * H).toFixed(1), +(p.visibility ?? 0).toFixed(3)];
    }
    return saida;
  }

  fechar() { try { this.det.close(); } catch (_) {} }
}

export class DetectorBola {
  static async criar({ tamanho = 960, conf = 0.12 } = {}) {
    await carregarScript(ORT_JS);
    const ort = window.ort;
    ort.env.wasm.wasmPaths = ORT_DIR;
    ort.env.wasm.numThreads = 1;   // GitHub Pages não libera SharedArrayBuffer
    const d = new DetectorBola();
    d.ort = ort; d.conf = conf;
    // 1º tenta a GPU (WebGPU) com o modelo de 960 px; se não existir ou falhar num quadro de
    // teste, usa o processador (WASM) com o modelo de 640 px, bem mais rápido sem GPU.
    if ("gpu" in navigator && PARAM.get("bola") !== "wasm") {
      try {
        d.preparar(await ort.InferenceSession.create(MODELO_BOLA(tamanho), { executionProviders: ["webgpu"] }), tamanho, "webgpu");
        const teste = document.createElement("canvas"); teste.width = 64; teste.height = 36;
        await d.detectar(teste);
      } catch (e) {
        console.warn("WebGPU indisponível para a bola; usando o processador.", e);
        d.sessao = null;
      }
    }
    if (!d.sessao) d.preparar(await ort.InferenceSession.create(MODELO_BOLA(640), { executionProviders: ["wasm"] }), 640, "wasm");
    return d;
  }

  preparar(sessao, tamanho, provedor) {
    Object.assign(this, { sessao, tamanho, provedor });
    this.tela = document.createElement("canvas");
    this.tela.width = this.tela.height = tamanho;
    this.ctx = this.tela.getContext("2d", { willReadFrequently: true });
    this.entrada = new Float32Array(3 * tamanho * tamanho);
  }

  async detectar(canvas) {
    const S = this.tamanho, W = canvas.width, H = canvas.height;
    const r = Math.min(S / W, S / H), nw = Math.round(W * r), nh = Math.round(H * r);
    const px = (S - nw) / 2, py = (S - nh) / 2;
    this.ctx.fillStyle = "rgb(114,114,114)";
    this.ctx.fillRect(0, 0, S, S);
    this.ctx.drawImage(canvas, px, py, nw, nh);
    const px8 = this.ctx.getImageData(0, 0, S, S).data, area = S * S, e = this.entrada;
    for (let i = 0, j = 0; i < area; i++, j += 4) {
      e[i] = px8[j] / 255; e[area + i] = px8[j + 1] / 255; e[2 * area + i] = px8[j + 2] / 255;
    }
    const tensor = new this.ort.Tensor("float32", e, [1, 3, S, S]);
    const saida = await this.sessao.run({ [this.sessao.inputNames[0]]: tensor });
    const out = saida[this.sessao.outputNames[0]];
    const d = out.data, N = out.dims[2];
    const cand = [];
    for (let i = 0; i < N; i++) {
      const sc = d[(4 + CLASSE_BOLA) * N + i];
      if (sc < this.conf) continue;
      const cx = (d[i] - px) / r, cy = (d[N + i] - py) / r, w = d[2 * N + i] / r, h = d[3 * N + i] / r;
      cand.push([cx, cy, w, h, sc]);
    }
    return nms(cand).slice(0, 5).map((c) => c.map((v, k) => +v.toFixed(k === 4 ? 3 : 1)));
  }
}

function iou(a, b) {
  const ax1 = a[0] - a[2] / 2, ay1 = a[1] - a[3] / 2, ax2 = a[0] + a[2] / 2, ay2 = a[1] + a[3] / 2;
  const bx1 = b[0] - b[2] / 2, by1 = b[1] - b[3] / 2, bx2 = b[0] + b[2] / 2, by2 = b[1] + b[3] / 2;
  const iw = Math.max(0, Math.min(ax2, bx2) - Math.max(ax1, bx1)), ih = Math.max(0, Math.min(ay2, by2) - Math.max(ay1, by1));
  const inter = iw * ih;
  return inter / (a[2] * a[3] + b[2] * b[3] - inter + 1e-9);
}

function nms(cands, lim = 0.5) {
  cands.sort((a, b) => b[4] - a[4]);
  const fica = [];
  for (const c of cands) if (fica.every((f) => iou(f, c) < lim)) fica.push(c);
  return fica;
}
