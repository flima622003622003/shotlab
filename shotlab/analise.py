"""Segmentação dos arremessos e cálculo das métricas (filmagem lateral).

Convenções: coordenadas em pixels, y cresce para BAIXO. "Para cima" = y menor.
Tempo em segundos relativo à soltura quando indicado.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field

import numpy as np

from . import referencias as R
from .rastreio import IDX

DIAM_ARO_M = 0.4572
DIAM_BOLA_M = 0.239
G = 9.81

# Limiares (em metros), inspirados no artigo da Roboflow
DIST_SEGURANDO = 0.25      # centro da bola até a mão enquanto segura
DIST_SEPARACAO = 0.35      # bola se afastou da mão => soltou
INTERVALO_MIN_S = 1.2      # entre dois arremessos


@dataclass
class Aro:
    cx: float
    cy: float
    largura: float

    @classmethod
    def de_dict(cls, d: dict | None):
        if not d:
            return None
        return cls(float(d["cx"]), float(d["cy"]), float(d["largura"]))


@dataclass
class Contexto:
    pose: np.ndarray          # (N, K, 3)
    bola: np.ndarray          # (N, 3) cx, cy, largura
    fps: float
    aro: Aro | None
    ppm: float = 0.0          # pixels por metro
    fonte_escala: str = ""
    mao: str = "d"
    avisos: list = field(default_factory=list)

    def p(self, t: int, nome: str) -> np.ndarray | None:
        v = self.pose[t, IDX[nome], :2]
        return None if np.isnan(v[0]) else v

    def lado(self, nome: str) -> str:
        return f"{nome}_{self.mao}"


# ---------------------------------------------------------------- utilidades

def angulo(a, b, c) -> float | None:
    """Ângulo em b (graus) formado por a-b-c."""
    if a is None or b is None or c is None:
        return None
    v1, v2 = a - b, c - b
    n = np.linalg.norm(v1) * np.linalg.norm(v2)
    if n == 0:
        return None
    return math.degrees(math.acos(float(np.clip(np.dot(v1, v2) / n, -1, 1))))


def media_ok(vals):
    vals = [v for v in vals if v is not None]
    return float(np.mean(vals)) if vals else None


def r1(v, casas=1):
    return None if v is None else round(float(v), casas)


# ---------------------------------------------------------------- escala

def calibrar(ctx: Contexto) -> None:
    if ctx.aro and ctx.aro.largura > 5:
        ctx.ppm = ctx.aro.largura / DIAM_ARO_M
        ctx.fonte_escala = "aro"
        return
    larguras = ctx.bola[:, 2]
    larguras = larguras[~np.isnan(larguras)]
    if len(larguras) >= 10:
        ctx.ppm = float(np.median(larguras)) / DIAM_BOLA_M
        ctx.fonte_escala = "bola"
        ctx.avisos.append("Escala estimada pelo tamanho da bola (aro não marcado): medidas em metros são aproximadas.")
        return
    ctx.ppm = 0.0
    ctx.fonte_escala = ""
    ctx.avisos.append("Bola pouco detectada: não foi possível calibrar a escala.")


# ---------------------------------------------------------------- pontos derivados

def mao(ctx: Contexto, t: int):
    punho = ctx.p(t, ctx.lado("punho"))
    ind = ctx.p(t, ctx.lado("indicador"))
    if punho is None:
        return ind
    if ind is None:
        return punho
    return (punho + ind) / 2


JOELHO_MIN = 50.0   # abaixo disso é erro da pose (perna "dobrada ao meio"), não agachamento real


def joelho(ctx: Contexto, t: int) -> float | None:
    angs = []
    for s in ("d", "e"):
        a = angulo(ctx.p(t, f"quadril_{s}"), ctx.p(t, f"joelho_{s}"), ctx.p(t, f"tornozelo_{s}"))
        angs.append(a if a is not None and a >= JOELHO_MIN else None)
    return media_ok(angs)


def cotovelo(ctx: Contexto, t: int) -> float | None:
    return angulo(ctx.p(t, ctx.lado("ombro")), ctx.p(t, ctx.lado("cotovelo")), ctx.p(t, ctx.lado("punho")))


def pe_y(ctx: Contexto, t: int) -> float | None:
    ys = []
    for s in ("d", "e"):
        for nome in ("calcanhar", "pe", "tornozelo"):
            v = ctx.p(t, f"{nome}_{s}")
            if v is not None:
                ys.append(v[1])
    return max(ys) if ys else None   # ponto mais baixo do corpo


def ponto_medio(ctx, t, nome):
    a, b = ctx.p(t, f"{nome}_d"), ctx.p(t, f"{nome}_e")
    if a is None:
        return b
    if b is None:
        return a
    return (a + b) / 2


# ---------------------------------------------------------------- soltura

def distancia_mao_bola(ctx: Contexto) -> np.ndarray:
    n = len(ctx.bola)
    d = np.full(n, np.nan)
    for t in range(n):
        if np.isnan(ctx.bola[t, 0]):
            continue
        m = mao(ctx, t)
        if m is not None:
            d[t] = np.hypot(*(ctx.bola[t, :2] - m)) / ctx.ppm
    return d


def inferir_soltura(ctx: Contexto, t: int, janela: int) -> int | None:
    """A bola apareceu já no ar (na mão o detector não a viu, o que é comum: a mão
    cobre a bola). Ajusta a trajetória dos quadros seguintes e procura, para trás,
    o momento em que ela passou pela mão: esse é o quadro da soltura.
    (Mesma lógica em docs/js/motor/analise.js.)"""
    fim = min(len(ctx.bola), t + max(4, int(round(ctx.fps * 0.4))))
    ks = [k for k in range(t, fim) if not np.isnan(ctx.bola[k, 0])]
    if len(ks) < 4:
        return None
    xs, ys = ctx.bola[ks, 0], ctx.bola[ks, 1]
    if (ys[0] - ys[-1]) / ctx.ppm < 0.08:          # precisa estar subindo
        return None
    kk = np.array(ks, dtype=float) - t              # centrado em t (melhor condicionamento)
    px = np.polyfit(kk, xs, 1)
    py = np.polyfit(kk, ys, 2 if len(ks) >= 5 else 1)
    melhor = None
    for k in np.arange(-janela, 0.001, 0.25):
        q = int(round(t + k))
        if q < 0:
            continue
        m = mao(ctx, q)
        if m is None:
            continue
        x, y = float(np.polyval(px, k)), float(np.polyval(py, k))
        dist = float(np.hypot(x - m[0], y - m[1])) / ctx.ppm
        if melhor is None or dist < melhor[0]:
            melhor = (dist, q, x, y)
    if melhor is None or melhor[0] > DIST_SEGURANDO + 0.05:
        return None
    r = min(melhor[1], t - 1)
    if r < 0:
        return None
    if np.isnan(ctx.bola[r, 0]):
        ctx.bola[r] = (melhor[2], melhor[3], float(np.median(ctx.bola[ks, 2])))
    return r


def detectar_solturas(ctx: Contexto) -> list[int]:
    """Soltura = bola segura perto da mão e, logo depois, se afastando PARA CIMA,
    acima do ombro (descarta drible e passes baixos). Se a bola não foi vista na mão,
    a soltura é inferida pela trajetória (inferir_soltura)."""
    if ctx.ppm <= 0:
        return []
    d = distancia_mao_bola(ctx)
    n = len(d)
    janela = max(3, int(round(ctx.fps * 0.3)))
    solturas: list[int] = []
    ultimo = -10 ** 9
    for t in range(1, n):
        if np.isnan(d[t]) or d[t] <= DIST_SEPARACAO:
            continue
        if t - ultimo < INTERVALO_MIN_S * ctx.fps:
            continue
        segurando = [k for k in range(max(0, t - janela), t) if not np.isnan(d[k]) and d[k] <= DIST_SEGURANDO]
        if segurando:
            r = segurando[-1]
        else:
            if d[t] > 0.8:
                continue
            r = inferir_soltura(ctx, t, janela)
            if r is None:
                continue
        ombro = ctx.p(r, ctx.lado("ombro"))
        if ombro is None or ctx.bola[r, 1] > ombro[1]:
            continue  # bola abaixo do ombro na soltura => não é arremesso
        subiu = (ctx.bola[r, 1] - ctx.bola[t, 1]) / ctx.ppm
        if subiu < 0.08:
            continue
        solturas.append(r)
        ultimo = r
    return solturas


# ---------------------------------------------------------------- trajetória

def ajustar_parabola(ctx: Contexto, r: int):
    """Ajusta x = a + b·t ; y = c + d·t + e·t² aos pontos de voo após a soltura.
    Para quando a bola chega perto do aro (contato) ou após 1,2 s."""
    fim = min(len(ctx.bola), r + int(ctx.fps * 1.2))
    ts, xs, ys = [], [], []
    for t in range(r + 1, fim):
        if np.isnan(ctx.bola[t, 0]):
            continue
        x, y = ctx.bola[t, :2]
        if ctx.aro and abs(x - ctx.aro.cx) < ctx.aro.largura * 1.2 and y > ctx.aro.cy - ctx.aro.largura * 0.8:
            break
        m = mao(ctx, t)
        if m is not None and t > r + ctx.fps * 0.5 and np.hypot(x - m[0], y - m[1]) / ctx.ppm < DIST_SEGURANDO:
            break  # voltou para a mão (ex.: finta)
        ts.append((t - r) / ctx.fps)
        xs.append(x)
        ys.append(y)
    if len(ts) < 5:
        return None
    ts, xs, ys = map(np.array, (ts, xs, ys))
    b, a = np.polyfit(ts, xs, 1)
    e, d, c = np.polyfit(ts, ys, 2)
    resid = float(np.sqrt(np.mean((c + d * ts + e * ts ** 2 - ys) ** 2)))
    return {"a": a, "b": b, "c": c, "d": d, "e": e, "n": len(ts), "t_max": float(ts[-1]), "resid": resid}


def trajetoria_valida(ctx: Contexto, par) -> bool:
    if par is None or par["e"] <= 0:
        return False
    g_px = 2 * par["e"] / ctx.ppm          # gravidade estimada (m/s²)
    return 3.0 < g_px < 30.0                # tolera erros de escala/fps, rejeita ruído


# ---------------------------------------------------------------- acerto/erro

def resultado_cesta(ctx: Contexto, r: int, fim: int) -> str:
    """'cesta', 'erro' ou 'indefinido'. Na filmagem lateral só dá para ver o erro
    curto/longo, não o lateral (esquerda/direita) — por isso é 'provável'."""
    if not ctx.aro:
        return "indefinido"
    aro = ctx.aro
    meia = aro.largura / 2
    pontos = [(t, *ctx.bola[t, :2]) for t in range(r + 1, fim) if not np.isnan(ctx.bola[t, 0])]
    cruzou = None
    for (t0, x0, y0), (t1, x1, y1) in zip(pontos, pontos[1:]):
        if y0 < aro.cy <= y1:                 # desceu pela altura do aro
            f = (aro.cy - y0) / (y1 - y0) if y1 != y0 else 0
            cruzou = (t1, x0 + f * (x1 - x0))
            break
    if cruzou is None:
        return "indefinido"
    t_c, x_c = cruzou
    if abs(x_c - aro.cx) > meia:
        return "erro"
    depois = [(x, y) for (t, x, y) in pontos if t_c <= t <= t_c + ctx.fps * 0.6]
    for x, y in depois:
        if y < aro.cy - aro.largura * 0.6 or abs(x - aro.cx) > aro.largura * 1.0:
            return "erro"                     # quicou para cima ou para fora
    if any(y > aro.cy + aro.largura * 0.5 for _, y in depois):
        return "cesta"
    return "indefinido"


# ---------------------------------------------------------------- métricas

def analisar_arremesso(ctx: Contexto, r: int, proximo: int | None) -> dict | None:
    fps = ctx.fps
    n = len(ctx.bola)
    par = ajustar_parabola(ctx, r)
    if not trajetoria_valida(ctx, par):
        return None

    vx, vy = par["b"], par["d"]               # px/s na soltura
    direcao = 1 if vx >= 0 else -1            # sentido da cesta na imagem
    if ctx.aro:
        # projeta a parábola: ela precisa passar perto do aro
        e, d_, c = par["e"], par["d"], par["c"] - ctx.aro.cy
        disc = d_ * d_ - 4 * e * c
        if disc >= 0:
            t_aro = (-d_ + math.sqrt(disc)) / (2 * e)
            x_aro = par["a"] + par["b"] * t_aro
            if abs(x_aro - ctx.aro.cx) > ctx.aro.largura * 4:
                return None
        direcao = 1 if ctx.aro.cx >= ctx.bola[r, 0] else -1

    m: dict[str, float | None] = {k: None for k in R.METRICAS}
    m["angulo_soltura"] = math.degrees(math.atan2(-vy, abs(vx)))
    m["velocidade_soltura"] = math.hypot(vx, vy) / ctx.ppm
    if vy < 0:
        m["apice_arco"] = (vy * vy / (4 * par["e"])) / ctx.ppm

    if ctx.aro:
        e, d_, c = par["e"], par["d"], par["c"] - ctx.aro.cy
        disc = d_ * d_ - 4 * e * c
        if disc >= 0:
            t_aro = (-d_ + math.sqrt(disc)) / (2 * e)
            vy_aro = d_ + 2 * e * t_aro
            m["angulo_entrada"] = math.degrees(math.atan2(vy_aro, abs(vx)))
        m["distancia"] = abs(ctx.aro.cx - ctx.bola[r, 0]) / ctx.ppm

    # --- corpo: agachamento (dip) e set point
    ini = max(0, r - int(fps * 1.5))
    joelhos = [(t, joelho(ctx, t)) for t in range(ini, r + 1)]
    joelhos = [(t, a) for t, a in joelhos if a is not None]
    dip = min(joelhos, key=lambda x: x[1])[0] if joelhos else None
    if dip is not None:
        m["joelho_dip"] = min(a for _, a in joelhos)
        m["tempo_dip_soltura"] = (r - dip) / fps

    set_t, set_ang = None, None
    for t in range(dip if dip is not None else max(0, r - int(fps * 0.6)), r + 1):
        punho, ombro = ctx.p(t, ctx.lado("punho")), ctx.p(t, ctx.lado("ombro"))
        ang = cotovelo(ctx, t)
        if punho is None or ombro is None or ang is None or punho[1] > ombro[1]:
            continue
        if set_ang is None or ang < set_ang:
            set_t, set_ang = t, ang
    m["cotovelo_set"] = set_ang

    ext = [cotovelo(ctx, t) for t in range(r, min(n, r + int(fps * 0.25) + 1))]
    ext = [a for a in ext if a is not None]
    m["extensao_cotovelo"] = max(ext) if ext else None

    # --- chão, salto, altura de soltura
    chao_ys = [pe_y(ctx, t) for t in range(ini, (dip if dip is not None else r) + 1)]
    chao_ys = [y for y in chao_ys if y is not None]
    chao = float(np.median(chao_ys)) if chao_ys else None
    if chao is not None:
        m["altura_soltura"] = (chao - ctx.bola[r, 1]) / ctx.ppm
        pe_r = pe_y(ctx, r)
        if pe_r is not None:
            m["salto"] = max(0.0, (chao - pe_r) / ctx.ppm)
        janela = [(t, pe_y(ctx, t)) for t in range(max(0, r - int(fps * 0.6)), min(n, r + int(fps * 0.6)))]
        janela = [(t, y) for t, y in janela if y is not None]
        if janela:
            t_topo, y_topo = min(janela, key=lambda x: x[1])
            if (chao - y_topo) / ctx.ppm >= 0.05:
                m["tempo_salto"] = (r - t_topo) / fps
            # sem salto perceptível => arremesso parado (set shot): não avalia o tempo

    # --- tronco
    omb, qua = ponto_medio(ctx, r, "ombro"), ponto_medio(ctx, r, "quadril")
    if omb is not None and qua is not None:
        dx, dy = omb[0] - qua[0], qua[1] - omb[1]
        m["inclinacao_tronco"] = math.degrees(math.atan2(dx * direcao, dy))

    # --- finalização: braço estendido e acima do ombro após a soltura
    limite = min(n, r + int(fps * 1.5), proximo if proximo else n)
    dur = 0
    falhas = 0
    for t in range(r, limite):
        punho, ombro, ang = ctx.p(t, ctx.lado("punho")), ctx.p(t, ctx.lado("ombro")), cotovelo(ctx, t)
        if punho is None or ombro is None or ang is None:
            falhas += 1
            if falhas > 2:
                break
            continue
        if punho[1] < ombro[1] and ang >= 140:
            dur = t - r
            falhas = 0
        else:
            break
    m["follow_through"] = dur / fps

    # --- fim do lance (para recorte/resultado)
    fim = min(n, r + int(fps * 2.5), proximo if proximo else n)
    resultado = resultado_cesta(ctx, r, fim)

    metricas = {}
    for k in R.ORDEM_EXIBICAO:
        v = m.get(k)
        casas = 2 if R.METRICAS[k]["unidade"] in ("s", "m", "m/s") else 1
        metricas[k] = {"valor": r1(v, casas), **R.avaliar(k, v)}

    return {
        "soltura": r,
        "inicio": ini,
        "fim": fim,
        "dip": dip,
        "set_point": set_t,
        "t_soltura": round(r / fps, 2),
        "resultado": resultado,
        "metricas": metricas,
        "parabola": {k: (round(v, 4) if isinstance(v, float) else v) for k, v in par.items()},
        "gravidade_estimada": round(2 * par["e"] / ctx.ppm, 2),
    }


def resumo(arremessos: list[dict]) -> dict:
    """Média, desvio e coeficiente de variação por métrica + cestas x erros."""
    saida = {"metricas": {}, "total": len(arremessos)}
    res = [a["resultado"] for a in arremessos]
    saida["cestas"] = res.count("cesta")
    saida["erros"] = res.count("erro")
    saida["indefinidos"] = res.count("indefinido")
    for k in R.ORDEM_EXIBICAO:
        vals = [a["metricas"][k]["valor"] for a in arremessos if a["metricas"][k]["valor"] is not None]
        if not vals:
            continue
        arr = np.array(vals, dtype=float)
        item = {
            "media": r1(arr.mean(), 2),
            "desvio": r1(arr.std(ddof=1), 2) if len(arr) > 1 else None,
            "n": len(arr),
            "min": r1(arr.min(), 2), "max": r1(arr.max(), 2),
            **R.avaliar(k, float(arr.mean())),
        }
        for rot in ("cesta", "erro"):
            v = [a["metricas"][k]["valor"] for a in arremessos
                 if a["resultado"] == rot and a["metricas"][k]["valor"] is not None]
            item[f"media_{rot}"] = r1(np.mean(v), 2) if v else None
        saida["metricas"][k] = item
    return saida


def analisar(pose: np.ndarray, bola: np.ndarray, fps: float, aro: dict | None, mao_lado: str = "d") -> dict:
    ctx = Contexto(pose=pose, bola=bola, fps=fps, aro=Aro.de_dict(aro), mao=mao_lado)
    calibrar(ctx)
    solturas = detectar_solturas(ctx)
    arremessos = []
    for i, r in enumerate(solturas):
        prox = solturas[i + 1] if i + 1 < len(solturas) else None
        a = analisar_arremesso(ctx, r, prox)
        if a:
            a["numero"] = len(arremessos) + 1
            arremessos.append(a)
    if arremessos:
        # A queda livre da bola tem que dar ~9,8 m/s². Se a escala (aro/bola) estiver em
        # outra profundidade que o arremessador, isso aparece aqui.
        g_med = float(np.median([a["gravidade_estimada"] for a in arremessos]))
        if not 8.0 <= g_med <= 11.8:     # ±20%
            ctx.avisos.append(
                f"Checagem de escala: a queda da bola indica gravidade de {g_med:.1f} m/s² (o real é 9,8). "
                "Provavelmente o aro está mais perto ou mais longe da câmera do que você. Ângulos continuam "
                "válidos, mas distâncias, alturas e velocidades estão distorcidas. Filme bem de lado, com você "
                "e a cesta na mesma distância da câmera."
            )
    else:
        ctx.avisos.append("Nenhum arremesso identificado. Confira se a bola e o corpo inteiro aparecem no vídeo, filmado de lado.")
    return {
        "escala": {"pixels_por_metro": r1(ctx.ppm, 2), "fonte": ctx.fonte_escala},
        "arremessos": arremessos,
        "resumo": resumo(arremessos),
        "avisos": ctx.avisos,
        "solturas_candidatas": len(solturas),
    }
