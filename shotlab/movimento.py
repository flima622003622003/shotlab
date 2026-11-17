"""Compensação do movimento da câmera.

Para cada quadro t calcula T[t] (3x3) que leva coordenadas do quadro t para o
sistema de REFERÊNCIA (o primeiro quadro), usando pontos ORB do cenário (o corpo e
a bola ficam de fora) e uma transformação de similaridade (translação, rotação,
escala) estimada com RANSAC.

Para evitar acúmulo de erro, cada quadro é comparado com um quadro-chave, e não
com o anterior; o quadro-chave só muda quando a sobreposição com ele fica fraca.
"""
from __future__ import annotations

import cv2
import numpy as np

ESCALA = 0.5            # processa em meia resolução (mais rápido, suficiente)
MIN_INLIERS = 25
TROCA_CHAVE = 120        # abaixo disso, o quadro atual vira o novo quadro-chave


def _para_3x3(a: np.ndarray) -> np.ndarray:
    return np.vstack([a, [0.0, 0.0, 1.0]])


class EstimadorMovimento:
    def __init__(self):
        self.orb = cv2.ORB_create(nfeatures=1500, fastThreshold=12)
        self.matcher = cv2.BFMatcher(cv2.NORM_HAMMING)
        self.chave = None          # (pontos, descritores, T_chave->ref)
        self.ultimo = np.eye(3)
        self.falhas = 0
        self.total = 0

    def _mascara(self, forma, caixas):
        h, w = forma
        m = np.full((h, w), 255, np.uint8)
        for x1, y1, x2, y2 in caixas:
            x1, y1 = max(0, int(x1 * ESCALA)), max(0, int(y1 * ESCALA))
            x2, y2 = min(w, int(x2 * ESCALA)), min(h, int(y2 * ESCALA))
            m[y1:y2, x1:x2] = 0
        return m

    def processar(self, quadro_bgr: np.ndarray, caixas_excluir: list) -> np.ndarray:
        """caixas_excluir: [(x1, y1, x2, y2)] em pixels do quadro (jogador, bola)."""
        self.total += 1
        cinza = cv2.cvtColor(cv2.resize(quadro_bgr, None, fx=ESCALA, fy=ESCALA, interpolation=cv2.INTER_AREA),
                             cv2.COLOR_BGR2GRAY)
        kp, des = self.orb.detectAndCompute(cinza, self._mascara(cinza.shape, caixas_excluir))
        pts = np.array([k.pt for k in kp], np.float32) / ESCALA if kp else np.zeros((0, 2), np.float32)

        if self.chave is None:
            if des is not None and len(kp) >= MIN_INLIERS:
                self.chave = (pts, des, np.eye(3))
            return np.eye(3)

        T = None
        inliers = 0
        if des is not None and len(kp) >= MIN_INLIERS:
            pares = self.matcher.knnMatch(des, self.chave[1], k=2)
            bons = [p[0] for p in pares if len(p) == 2 and p[0].distance < 0.75 * p[1].distance]
            if len(bons) >= MIN_INLIERS:
                origem = pts[[m.queryIdx for m in bons]]
                destino = self.chave[0][[m.trainIdx for m in bons]]
                a, msk = cv2.estimateAffinePartial2D(origem, destino, method=cv2.RANSAC,
                                                     ransacReprojThreshold=3.0, maxIters=2000, confidence=0.99)
                if a is not None:
                    inliers = int(msk.sum())
                    if inliers >= MIN_INLIERS:
                        T = self.chave[2] @ _para_3x3(a)

        if T is None:
            self.falhas += 1
            T = self.ultimo
        if des is not None and len(kp) >= MIN_INLIERS and inliers < TROCA_CHAVE:
            self.chave = (pts, des, T)
        self.ultimo = T
        return T


def caixas_de(pose: dict | None, bolas: list) -> list:
    caixas = []
    if pose:
        xs = [v[0] for v in pose.values()]
        ys = [v[1] for v in pose.values()]
        w, h = max(xs) - min(xs), max(ys) - min(ys)
        mx, my = 0.35 * w + 20, 0.15 * h + 20
        caixas.append((min(xs) - mx, min(ys) - my - 0.12 * h, max(xs) + mx, max(ys) + my))
    for cx, cy, bw, bh, _ in bolas:
        caixas.append((cx - bw, cy - bh, cx + bw, cy + bh))
    return caixas


# ---------------------------------------------------------------- aplicação

def aplicar_pontos(T: np.ndarray, xy: np.ndarray) -> np.ndarray:
    """xy (..., 2) -> (..., 2). NaN continua NaN."""
    return xy @ T[:2, :2].T + T[:2, 2]


def escala_de(T: np.ndarray) -> float:
    return float(np.sqrt(abs(np.linalg.det(T[:2, :2]))))


def estabilizar(pose: np.ndarray, bola: np.ndarray, Ts: np.ndarray):
    """Converte pose (N,K,3) e bola (N,3) para o sistema de referência."""
    pose_r, bola_r = pose.copy(), bola.copy()
    for t in range(len(Ts)):
        T = Ts[t]
        pose_r[t, :, :2] = aplicar_pontos(T, pose[t, :, :2])
        bola_r[t, :2] = aplicar_pontos(T, bola[t, :2])
        bola_r[t, 2] = bola[t, 2] * escala_de(T)
    return pose_r, bola_r


# ---------------------------------------------------------------- rastreio do aro

SCORE_MIN = 0.55


def rastrear_aro(quadro_ref: np.ndarray, quadros, aro: dict, Ts: np.ndarray):
    """Segue o aro quadro a quadro.

    A compensação global (Ts) dá a posição prevista; a posição real é procurada ao
    redor dela por correlação com um recorte do aro (+ parte da tabela) tirado do
    quadro em que o usuário marcou (quadro_ref). `quadros` é um iterador (lido em
    sequência, sem carregar o vídeo todo na memória).
    Retorna (centros[N,2] no quadro, confiável[N]).
    """
    q = int(min(max(0, aro.get("quadro", 0)), len(Ts) - 1))
    cx, cy, lw = float(aro["cx"]), float(aro["cy"]), float(aro["largura"])
    n = len(Ts)
    centros = np.full((n, 2), np.nan)
    conf = np.zeros(n, bool)
    inv = np.linalg.inv(Ts)

    ref = cv2.cvtColor(quadro_ref, cv2.COLOR_BGR2GRAY)
    hw, hh = 1.1 * lw, 0.8 * lw            # meia largura/altura do recorte
    oy = -0.25 * lw                         # sobe um pouco: pega a parte de baixo da tabela
    x1, x2 = int(max(0, cx - hw)), int(min(ref.shape[1], cx + hw))
    y1, y2 = int(max(0, cy + oy - hh)), int(min(ref.shape[0], cy + oy + hh))
    modelo = ref[y1:y2, x1:x2]
    if modelo.size == 0 or min(modelo.shape) < 8:
        return centros, conf
    off = np.array([cx - x1, cy - y1])      # posição do centro do aro dentro do recorte

    for t, quadro in enumerate(quadros):
        if t >= n:
            break
        cinza_t = cv2.cvtColor(quadro, cv2.COLOR_BGR2GRAY)
        M = inv[t] @ Ts[q]                  # quadro q -> quadro t
        prev = aplicar_pontos(M, np.array([cx, cy]))
        r = escala_de(M)
        melhor = (-1.0, None)
        for fator in (0.94, 1.0, 1.06):
            s = r * fator
            mod = cv2.resize(modelo, None, fx=s, fy=s, interpolation=cv2.INTER_AREA if s < 1 else cv2.INTER_LINEAR)
            mh, mw = mod.shape
            if mh < 8 or mw < 8:
                continue
            busca = 0.9 * lw * r + 25
            ox, oy0 = prev - off * s       # canto previsto do recorte
            bx1, by1 = int(max(0, ox - busca)), int(max(0, oy0 - busca))
            bx2 = int(min(cinza_t.shape[1], ox + mw + busca))
            by2 = int(min(cinza_t.shape[0], oy0 + mh + busca))
            janela = cinza_t[by1:by2, bx1:bx2]
            if janela.shape[0] < mh or janela.shape[1] < mw:
                continue
            res = cv2.matchTemplate(janela, mod, cv2.TM_CCOEFF_NORMED)
            _, val, _, loc = cv2.minMaxLoc(res)
            if val > melhor[0]:
                melhor = (val, np.array([bx1 + loc[0], by1 + loc[1]]) + off * s)
        if melhor[1] is not None:
            centros[t] = melhor[1]
            conf[t] = melhor[0] >= SCORE_MIN
    return centros, conf


def corrigir_com_aro(Ts: np.ndarray, aro: dict, centros: np.ndarray, conf: np.ndarray) -> np.ndarray:
    """Ajusta cada T[t] com uma translação para que o aro rastreado caia exatamente no
    aro de referência. Entre quadros sem rastreio confiável, interpola a correção."""
    q = int(min(max(0, aro.get("quadro", 0)), len(Ts) - 1))
    ref = aplicar_pontos(Ts[q], np.array([aro["cx"], aro["cy"]], dtype=float))
    n = len(Ts)
    delta = np.full((n, 2), np.nan)
    for t in range(min(n, len(centros))):
        if conf[t]:
            delta[t] = ref - aplicar_pontos(Ts[t], centros[t])
    ok = np.where(~np.isnan(delta[:, 0]))[0]
    if len(ok) == 0:
        return Ts
    # remove saltos isolados (mediana móvel) e preenche lacunas por interpolação
    d = delta.copy()
    for t in ok:
        viz = [k for k in ok if abs(k - t) <= 3]
        d[t] = np.median(delta[viz], axis=0)
    idx = np.arange(n)
    dx = np.interp(idx, ok, d[ok, 0])
    dy = np.interp(idx, ok, d[ok, 1])
    out = Ts.copy()
    out[:, 0, 2] += dx
    out[:, 1, 2] += dy
    return out


def resumo_movimento(Ts: np.ndarray) -> dict:
    desl = np.hypot(Ts[:, 0, 2], Ts[:, 1, 2])
    return {"deslocamento_max_px": round(float(desl.max()), 1) if len(desl) else 0.0}
