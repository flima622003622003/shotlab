"""Entrada e saída de vídeo.

- normalizar(): converte o vídeo do celular (HEVC, rotação, 4K, 60 fps...) para um
  MP4 H.264 com o lado maior limitado, já com a rotação aplicada.
- ler_quadros(): itera sobre os quadros (BGR) do vídeo normalizado.
- EscritorH264: grava quadros num MP4 que o navegador consegue tocar.
"""
from __future__ import annotations

import json
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import Iterator

import cv2
import imageio_ffmpeg
import numpy as np

FFMPEG = imageio_ffmpeg.get_ffmpeg_exe()
LADO_MAIOR = 1280


@dataclass
class InfoVideo:
    largura: int
    altura: int
    fps: float
    quadros: int

    def to_dict(self) -> dict:
        return self.__dict__.copy()


def normalizar(origem: Path, destino: Path, lado_maior: int = LADO_MAIOR) -> InfoVideo:
    """Recodifica para H.264 (rotação aplicada pelo ffmpeg), sem áudio."""
    escala = (
        f"scale='if(gt(iw,ih),min({lado_maior},iw),-2)':'if(gt(iw,ih),-2,min({lado_maior},ih))'"
    )
    cmd = [
        FFMPEG, "-y", "-loglevel", "error", "-i", str(origem),
        "-vf", f"{escala},format=yuv420p", "-an",
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "18",
        str(destino),
    ]
    subprocess.run(cmd, check=True)
    return info(destino)


def info(caminho: Path) -> InfoVideo:
    cap = cv2.VideoCapture(str(caminho))
    if not cap.isOpened():
        raise RuntimeError(f"Não foi possível abrir o vídeo: {caminho}")
    largura = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
    altura = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    n = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
    cap.release()
    return InfoVideo(largura, altura, float(fps), n)


def ler_quadros(caminho: Path) -> Iterator[np.ndarray]:
    cap = cv2.VideoCapture(str(caminho))
    try:
        while True:
            ok, quadro = cap.read()
            if not ok:
                break
            yield quadro
    finally:
        cap.release()


def quadro_em(caminho: Path, indice: int) -> np.ndarray | None:
    cap = cv2.VideoCapture(str(caminho))
    cap.set(cv2.CAP_PROP_POS_FRAMES, max(0, indice))
    ok, quadro = cap.read()
    cap.release()
    return quadro if ok else None


class EscritorH264:
    def __init__(self, destino: Path, largura: int, altura: int, fps: float):
        self.proc = subprocess.Popen(
            [
                FFMPEG, "-y", "-loglevel", "error",
                "-f", "rawvideo", "-pix_fmt", "bgr24", "-s", f"{largura}x{altura}",
                "-r", f"{fps:.3f}", "-i", "-",
                "-c:v", "libx264", "-preset", "veryfast", "-crf", "23",
                "-pix_fmt", "yuv420p", "-movflags", "+faststart",
                str(destino),
            ],
            stdin=subprocess.PIPE,
        )

    def escrever(self, quadro: np.ndarray) -> None:
        assert self.proc.stdin is not None
        self.proc.stdin.write(np.ascontiguousarray(quadro).tobytes())

    def fechar(self) -> None:
        assert self.proc.stdin is not None
        self.proc.stdin.close()
        self.proc.wait()


def salvar_json(caminho: Path, dados) -> None:
    caminho.write_text(json.dumps(dados, ensure_ascii=False, indent=2), encoding="utf-8")
