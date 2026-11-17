"""Orquestra: normaliza -> detecta (pose + bola + movimento da câmera) -> analisa -> renderiza.

Cada sessão vive em dados/sessoes/<id>/:
  original.*        vídeo enviado
  video.mp4         vídeo normalizado (H.264)
  deteccoes.npz     pose/bola/movimento por quadro (cache para reanalisar sem detectar de novo)
  anotado.mp4       vídeo com esqueleto, trajetória e métricas
  soltura_<n>.jpg   quadro da soltura de cada arremesso
  resultado.json    métricas

Coordenadas: a análise roda no sistema de REFERÊNCIA (quadro 0, câmera "parada").
O aro chega em pixels do quadro em que foi marcado ("quadro") e é convertido.
"""
from __future__ import annotations

import json
import time
from pathlib import Path
from typing import Callable

import cv2
import numpy as np

from . import analise as A
from .movimento import (EstimadorMovimento, aplicar_pontos, caixas_de, corrigir_com_aro, escala_de, estabilizar,
                        rastrear_aro, resumo_movimento)
from .rastreio import pose_para_array, rastrear_bola
from .render import Renderizador
from .video import EscritorH264, info, ler_quadros, quadro_em, salvar_json

Progresso = Callable[[str, float], None]


def _nada(etapa: str, frac: float) -> None:
    pass


def detectar(pasta: Path, progresso: Progresso = _nada) -> None:
    from .deteccao import DetectorBola, DetectorPose

    video = pasta / "video.mp4"
    iv = info(video)
    pose_det, bola_det, mov = DetectorPose(), DetectorBola(), EstimadorMovimento()
    poses, bolas, Ts = [], [], []
    try:
        for t, quadro in enumerate(ler_quadros(video)):
            p = pose_det.detectar(quadro, int(t * 1000 / iv.fps))
            b = bola_det.detectar(quadro)
            poses.append(p)
            bolas.append(b)
            Ts.append(mov.processar(quadro, caixas_de(p, b)))
            if t % 5 == 0:
                progresso("Detectando corpo e bola", min(0.99, t / max(1, iv.quadros)))
    finally:
        pose_det.fechar()
    _salvar(pasta, poses, bolas, iv.fps, np.array(Ts), mov.falhas)


def _salvar(pasta, poses, bolas, fps, Ts, falhas):
    np.savez_compressed(
        pasta / "deteccoes.npz",
        poses=np.array(json.dumps(poses)), bolas=np.array(json.dumps(bolas)), fps=fps,
        movimento=Ts, falhas_movimento=falhas,
    )


def calcular_movimento(pasta: Path, poses, bolas, progresso: Progresso = _nada):
    """Para caches antigos (antes da compensação de câmera)."""
    mov = EstimadorMovimento()
    Ts = []
    for t, quadro in enumerate(ler_quadros(pasta / "video.mp4")):
        if t >= len(poses):
            break
        Ts.append(mov.processar(quadro, caixas_de(poses[t], bolas[t])))
        if t % 10 == 0:
            progresso("Calculando movimento da câmera", t / max(1, len(poses)))
    return np.array(Ts), mov.falhas


def carregar_deteccoes(pasta: Path, progresso: Progresso = _nada):
    d = np.load(pasta / "deteccoes.npz")
    poses, bolas, fps = json.loads(str(d["poses"])), json.loads(str(d["bolas"])), float(d["fps"])
    if "movimento" in d.files:
        Ts, falhas = d["movimento"], int(d["falhas_movimento"])
    else:
        Ts, falhas = calcular_movimento(pasta, poses, bolas, progresso)
        _salvar(pasta, poses, bolas, fps, Ts, falhas)
    return poses, bolas, fps, Ts, falhas


def aro_para_referencia(aro: dict | None, Ts: np.ndarray) -> dict | None:
    if not aro:
        return None
    q = int(min(max(0, aro.get("quadro", 0)), len(Ts) - 1))
    T = Ts[q]
    cx, cy = aplicar_pontos(T, np.array([aro["cx"], aro["cy"]], dtype=float))
    return {"cx": float(cx), "cy": float(cy), "largura": float(aro["largura"]) * escala_de(T)}


def analisar(pasta: Path, aro: dict | None, mao: str = "d", progresso: Progresso = _nada,
             renderizar: bool = True, velocidade: float = 1.0) -> dict:
    """velocidade: 1 = tempo real; 0.25 = clipe em câmera lenta 4x (ex.: 120 fps exportado a 30).
    Toda a análise de tempo usa o fps REAL = fps do arquivo / velocidade."""
    if not (pasta / "deteccoes.npz").exists():
        detectar(pasta, progresso)
    poses, bolas, fps, Ts, falhas = carregar_deteccoes(pasta, progresso)
    velocidade = float(velocidade or 1.0)
    fps_real = fps / velocidade
    progresso("Calculando métricas", 0.0)
    pose = pose_para_array(poses)
    bola, interp = rastrear_bola(bolas, fps_real)
    aro_rastreio = None
    if aro:
        # a compensação global erra alguns px no ponto do aro; o rastreio do próprio aro corrige
        progresso("Seguindo o aro no vídeo", 0.0)
        q = int(min(max(0, aro.get("quadro", 0)), len(Ts) - 1))
        ref_img = quadro_em(pasta / "video.mp4", q)
        if ref_img is not None:
            centros, conf = rastrear_aro(ref_img, ler_quadros(pasta / "video.mp4"), aro, Ts)
            Ts = corrigir_com_aro(Ts, aro, centros, conf)
            aro_rastreio = round(100 * float(conf.mean()), 1)
    pose_ref, bola_ref = estabilizar(pose, bola, Ts)
    aro_ref = aro_para_referencia(aro, Ts)

    res = A.analisar(pose_ref, bola_ref, fps_real, aro_ref, mao)
    if velocidade == 1.0 and any("gravidade" in a for a in res["avisos"]):
        res["avisos"].append("Se este vídeo estiver em câmera lenta, informe a velocidade em "
                             "\"Usar como referência\": tempos e velocidades dependem disso.")
    elif velocidade != 1.0 and any("gravidade" in a for a in res["avisos"]):
        res["avisos"].append(f"Este clipe está marcado como câmera lenta {1 / velocidade:g}×. Se a gravidade "
                             "medida estiver muito longe de 9,8, confira se essa velocidade está certa.")
    mov = resumo_movimento(Ts)
    mov["quadros_sem_compensacao"] = falhas
    mov["aro_rastreado_pct"] = aro_rastreio
    if aro_rastreio is not None and aro_rastreio < 25:
        res["avisos"].append(
            "Não consegui reconhecer o aro em boa parte do vídeo; a marcação azul pode sair do lugar. "
            "Tente marcar o aro num quadro em que ele apareça nítido e sem a bola na frente."
        )
    res["camera"] = mov
    if falhas > 0.1 * len(poses):
        res["avisos"].append(
            f"Não foi possível compensar o movimento da câmera em {falhas} quadros (pouco cenário visível "
            "ou movimento brusco). As medidas desses trechos podem estar erradas."
        )
    elif mov["deslocamento_max_px"] > 15:
        res["avisos"].append(
            f"A câmera se moveu durante o vídeo (até {mov['deslocamento_max_px']:.0f} px) e o movimento foi "
            "compensado. Para mais precisão, apoie o celular."
        )
    res["fps"] = fps                # do arquivo (para posicionar o vídeo)
    res["fps_real"] = fps_real      # usado nas medidas de tempo
    res["velocidade"] = velocidade
    res["aro"] = aro
    res["aro_referencia"] = aro_ref
    res["mao"] = mao
    res["quadros"] = len(poses)
    res["deteccao"] = {
        "pose_pct": round(100 * sum(p is not None for p in poses) / max(1, len(poses)), 1),
        "bola_pct": round(100 * float(np.mean(~np.isnan(bola[:, 0]))), 1),
    }
    res["gerado_em"] = time.strftime("%Y-%m-%d %H:%M:%S")

    if renderizar:
        iv = info(pasta / "video.mp4")
        rend = Renderizador(pose, bola, bola_ref, interp, res, aro_ref, Ts, fps, mao)
        soltas = {a["soltura"]: a["numero"] for a in res["arremessos"]}
        esc = EscritorH264(pasta / "anotado.tmp.mp4", iv.largura, iv.altura, fps)
        try:
            for t, quadro in enumerate(ler_quadros(pasta / "video.mp4")):
                if t >= len(poses):
                    break
                img = rend.desenhar(quadro, t)
                if t in soltas:
                    cv2.imwrite(str(pasta / f"soltura_{soltas[t]}.jpg"), img, [cv2.IMWRITE_JPEG_QUALITY, 85])
                esc.escrever(img)
                if t % 10 == 0:
                    progresso("Gerando vídeo anotado", t / max(1, len(poses)))
        finally:
            esc.fechar()
        (pasta / "anotado.tmp.mp4").replace(pasta / "anotado.mp4")

    salvar_json(pasta / "resultado.json", res)
    progresso("Concluído", 1.0)
    return res
