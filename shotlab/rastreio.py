"""Monta séries temporais limpas a partir das detecções brutas.

- Pose: array (N, K, 3) com NaN onde não há ponto confiável, suavizado por mediana.
- Bola: escolhe UM candidato por quadro (rastreio por previsão de posição) e
  interpola falhas curtas.
"""
from __future__ import annotations

import warnings

import numpy as np

from .deteccao import PONTOS

NOMES = list(PONTOS.keys())
IDX = {n: i for i, n in enumerate(NOMES)}
VIS_MIN = 0.5


def pose_para_array(poses: list[dict | None]) -> np.ndarray:
    n = len(poses)
    arr = np.full((n, len(NOMES), 3), np.nan, dtype=float)
    for t, p in enumerate(poses):
        if not p:
            continue
        for nome, (x, y, v) in p.items():
            if v >= VIS_MIN:
                arr[t, IDX[nome]] = (x, y, v)
    return suavizar_mediana(arr, janela=5)


def suavizar_mediana(arr: np.ndarray, janela: int = 5) -> np.ndarray:
    meio = janela // 2
    saida = arr.copy()
    n = arr.shape[0]
    for t in range(n):
        a, b = max(0, t - meio), min(n, t + meio + 1)
        bloco = arr[a:b, :, :2]
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", RuntimeWarning)
            med = np.nanmedian(bloco, axis=0)
        ok = ~np.isnan(arr[t, :, 0])
        saida[t, ok, :2] = med[ok]
    return saida


def rastrear_bola(candidatos: list[list[list[float]]], fps: float,
                  max_falha_interp: int = 6) -> tuple[np.ndarray, np.ndarray]:
    """Retorna (bola[N,3] = cx, cy, largura com NaN se ausente; interpolado[N] bool)."""
    n = len(candidatos)
    bola = np.full((n, 3), np.nan)
    pos = vel = None
    tam = None
    perdidos = 0

    for t, cands in enumerate(candidatos):
        escolhido = None
        if cands:
            if pos is None:
                melhor = max(cands, key=lambda c: c[4])
                if melhor[4] >= 0.3:
                    escolhido = melhor
            else:
                prev = pos + vel * (perdidos + 1)
                limite = max(3.0 * tam, 60.0) * (1 + 0.5 * perdidos)
                melhor_score = -1e9
                for c in cands:
                    d = float(np.hypot(c[0] - prev[0], c[1] - prev[1]))
                    if d > limite:
                        continue
                    score = c[4] - 0.5 * d / limite
                    if score > melhor_score:
                        melhor_score, escolhido = score, c
                if escolhido is None and perdidos > fps * 0.5:
                    # trilha perdida há muito tempo: recomeça pelo mais confiável
                    melhor = max(cands, key=lambda c: c[4])
                    if melhor[4] >= 0.3:
                        escolhido = melhor
                        vel = np.zeros(2)
        if escolhido is not None:
            novo = np.array(escolhido[:2], dtype=float)
            if pos is not None and perdidos <= fps * 0.5:
                nova_vel = (novo - pos) / (perdidos + 1)
                vel = 0.6 * nova_vel + 0.4 * vel
            else:
                vel = np.zeros(2)
            pos = novo
            w = (escolhido[2] + escolhido[3]) / 2
            tam = w if tam is None else 0.8 * tam + 0.2 * w
            bola[t] = (escolhido[0], escolhido[1], w)
            perdidos = 0
        else:
            perdidos += 1
            if pos is not None and perdidos > fps * 1.0:
                pos = vel = None
                perdidos = 0

    interp = np.zeros(n, dtype=bool)
    validos = np.where(~np.isnan(bola[:, 0]))[0]
    for a, b in zip(validos[:-1], validos[1:]):
        if 1 < b - a <= max_falha_interp + 1:
            for t in range(a + 1, b):
                f = (t - a) / (b - a)
                bola[t] = bola[a] * (1 - f) + bola[b] * f
                interp[t] = True
    return bola, interp
