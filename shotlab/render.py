"""Desenha esqueleto, trajetória da bola, aro e métricas sobre o vídeo."""
from __future__ import annotations

import cv2
import numpy as np

from .movimento import aplicar_pontos, escala_de
from .rastreio import IDX

LIGACOES = [
    ("ombro_e", "ombro_d"), ("quadril_e", "quadril_d"),
    ("ombro_e", "quadril_e"), ("ombro_d", "quadril_d"),
    ("ombro_e", "cotovelo_e"), ("cotovelo_e", "punho_e"),
    ("ombro_d", "cotovelo_d"), ("cotovelo_d", "punho_d"),
    ("quadril_e", "joelho_e"), ("joelho_e", "tornozelo_e"),
    ("quadril_d", "joelho_d"), ("joelho_d", "tornozelo_d"),
]
BRANCO = (240, 240, 240)
LARANJA = (0, 140, 255)
VERDE = (90, 200, 90)
VERMELHO = (70, 70, 230)
AMARELO = (0, 215, 255)
CIANO = (230, 200, 40)


COR_OK = (34, 197, 94)        # RGB
COR_ATENCAO = (250, 178, 25)
COR_ERRO = (239, 68, 68)
COR_NEUTRA = (160, 160, 155)

_FONTES = {}


def _fonte(tamanho: int, negrito: bool):
    from PIL import ImageFont

    chave = (tamanho, negrito)
    if chave not in _FONTES:
        nomes = (["segoeuib.ttf", "arialbd.ttf", "DejaVuSans-Bold.ttf"] if negrito
                 else ["segoeui.ttf", "arial.ttf", "DejaVuSans.ttf"])
        fonte = None
        for nome in nomes:
            for caminho in (nome, f"C:/Windows/Fonts/{nome}"):
                try:
                    fonte = ImageFont.truetype(caminho, tamanho)
                    break
                except OSError:
                    continue
            if fonte:
                break
        _FONTES[chave] = fonte or ImageFont.load_default()
    return _FONTES[chave]


def _desenhar_painel(img: np.ndarray, linhas, tam: int) -> None:
    """Desenha o painel no canto superior esquerdo (in-place, BGR)."""
    from PIL import Image, ImageDraw

    pad, gap = int(tam * 0.7), int(tam * 0.45)
    raio_bol = max(4, tam // 3)
    medidas = []
    for txt, cor, neg in linhas:
        f = _fonte(tam + (2 if neg else 0), neg)
        x0, y0, x1, y1 = f.getbbox(txt)
        medidas.append((f, x1, tam + (2 if neg else 0)))
    larg = pad * 2 + max(m[1] + (raio_bol * 2 + gap if c else 0) for m, (_, c, _) in zip(medidas, linhas))
    alt = pad * 2 + sum(m[2] for m in medidas) + gap * (len(linhas) - 1)
    m0 = int(tam * 0.6)
    h, w = img.shape[:2]
    larg, alt = min(larg, w - m0), min(alt, h - m0)
    regiao = img[m0:m0 + alt, m0:m0 + larg]
    fundo = (regiao.astype(np.float32) * 0.28).astype(np.uint8)   # escurece ~72%
    pil = Image.fromarray(cv2.cvtColor(fundo, cv2.COLOR_BGR2RGB))
    d = ImageDraw.Draw(pil)
    y = pad
    for (txt, cor, neg), (f, _, lh) in zip(linhas, medidas):
        x = pad
        if cor:
            cy = y + lh // 2 + 1
            d.ellipse([x, cy - raio_bol, x + 2 * raio_bol, cy + raio_bol], fill=cor)
            x += 2 * raio_bol + gap
        d.text((x, y), txt, font=f, fill=(245, 245, 240))
        y += lh + gap
    img[m0:m0 + alt, m0:m0 + larg] = cv2.cvtColor(np.array(pil), cv2.COLOR_RGB2BGR)


def _pt(v):
    return int(round(v[0])), int(round(v[1]))


def _texto(img, txt, org, escala=0.6, cor=BRANCO, esp=1):
    cv2.putText(img, txt, org, cv2.FONT_HERSHEY_SIMPLEX, escala, (0, 0, 0), esp + 3, cv2.LINE_AA)
    cv2.putText(img, txt, org, cv2.FONT_HERSHEY_SIMPLEX, escala, cor, esp, cv2.LINE_AA)


class Renderizador:
    """pose/bola: coordenadas do próprio quadro. bola_ref, aro_ref e a parábola estão no
    sistema de referência e voltam para o quadro t com a inversa de Ts[t]."""

    def __init__(self, pose, bola, bola_ref, interp, analise: dict, aro_ref: dict | None, Ts, fps: float, mao="d"):
        self.pose, self.bola, self.bola_ref, self.interp = pose, bola, bola_ref, interp
        self.arremessos = analise["arremessos"]
        self.aro = aro_ref
        self.Ts = Ts
        self.inv = np.linalg.inv(Ts)
        self.fps = fps
        self.mao = mao

    def _ativo(self, t):
        for a in self.arremessos:
            if a["inicio"] <= t <= a["fim"]:
                return a
        return None

    def desenhar(self, img: np.ndarray, t: int) -> np.ndarray:
        h, w = img.shape[:2]
        esp = max(2, int(round(min(h, w) / 360)))
        p = self.pose[t]

        inv = self.inv[t]
        if self.aro:
            cx, cy = aplicar_pontos(inv, np.array([self.aro["cx"], self.aro["cy"]]))
            lw = self.aro["largura"] * escala_de(inv)
            cv2.ellipse(img, (int(cx), int(cy)), (int(lw / 2), max(3, int(lw / 10))), 0, 0, 360, CIANO, esp, cv2.LINE_AA)

        for a, b in LIGACOES:
            pa, pb = p[IDX[a], :2], p[IDX[b], :2]
            if np.isnan(pa[0]) or np.isnan(pb[0]):
                continue
            braco = a.endswith("_" + self.mao) and ("cotovelo" in a or "cotovelo" in b)
            cv2.line(img, _pt(pa), _pt(pb), AMARELO if braco else BRANCO, esp + (1 if braco else 0), cv2.LINE_AA)
        for i in range(p.shape[0]):
            if not np.isnan(p[i, 0]):
                cv2.circle(img, _pt(p[i, :2]), esp + 1, LARANJA, -1, cv2.LINE_AA)

        ativo = self._ativo(t)
        # rastro da bola
        ini = max(0, t - int(self.fps * 0.5))
        trilha = [(k, aplicar_pontos(inv, self.bola_ref[k, :2])) for k in range(ini, t + 1)
                  if not np.isnan(self.bola_ref[k, 0])]
        for (k0, b0), (k1, b1) in zip(trilha, trilha[1:]):
            if k1 - k0 > 3:
                continue
            cv2.line(img, _pt(b0), _pt(b1), LARANJA, esp, cv2.LINE_AA)
        if not np.isnan(self.bola[t, 0]):
            b = self.bola[t]
            cv2.circle(img, _pt(b), max(4, int(b[2] / 2)), LARANJA if not self.interp[t] else (0, 90, 160), esp, cv2.LINE_AA)

        if ativo:
            r = ativo["soltura"]
            if t >= r:
                par = ativo["parabola"]
                pts = []
                for i in range(0, 60):
                    s = i / 60 * max(par["t_max"] * 1.3, 0.8)
                    pts.append((par["a"] + par["b"] * s, par["c"] + par["d"] * s + par["e"] * s * s))
                pts = aplicar_pontos(inv, np.array(pts)).astype(np.int32)
                cv2.polylines(img, [pts], False, VERDE, 1, cv2.LINE_AA)
            self._painel(img, ativo, t, esp)
        return img

    def _painel(self, img, a, t, esp):
        """Painel de leitura: fundo escuro semitransparente, texto branco e uma bolinha
        de cor por linha (verde = na referência, âmbar = atenção) + '!' nas de atenção,
        para não depender só da cor."""
        h, w = img.shape[:2]
        tam = max(15, int(min(h, w) / 30))
        linhas: list[tuple[str, tuple | None, bool]] = []   # (texto, cor da bolinha RGB, negrito)
        linhas.append((f"Arremesso {a['numero']}", None, True))
        if t >= a["soltura"]:
            rotulo = {"cesta": ("Cesta (provável)", COR_OK), "erro": ("Erro (provável)", COR_ERRO),
                      "indefinido": ("Resultado indefinido", COR_NEUTRA)}[a["resultado"]]
            linhas.append((rotulo[0], rotulo[1], True))
        m = a["metricas"]
        if t < a["soltura"]:
            itens = [("joelho_dip", "Joelho", "{:.0f}°")] if a.get("dip") is not None and t >= a["dip"] else []
        else:
            itens = [
                ("angulo_soltura", "Saída", "{:.0f}°"),
                ("angulo_entrada", "Entrada", "{:.0f}°"),
                ("joelho_dip", "Joelho", "{:.0f}°"),
                ("cotovelo_set", "Cotovelo no set", "{:.0f}°"),
                ("velocidade_soltura", "Velocidade", "{:.1f} m/s"),
            ]
        for chave, rot, fmt in itens:
            v = m[chave]["valor"]
            if v is None:
                continue
            st = m[chave]["status"]
            cor = COR_OK if st == "ok" else COR_ATENCAO if st == "atencao" else COR_NEUTRA
            txt = f"{rot}: " + fmt.format(v).replace(".", ",") + ("  !" if st == "atencao" else "")
            linhas.append((txt, cor, False))
        _desenhar_painel(img, linhas, tam)
