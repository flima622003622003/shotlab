"""Baixa os modelos na primeira execução (ficam em ./modelos)."""
from __future__ import annotations

import urllib.request
from pathlib import Path

RAIZ = Path(__file__).resolve().parent.parent
PASTA = RAIZ / "modelos"
POSE_URL = ("https://storage.googleapis.com/mediapipe-models/pose_landmarker/"
            "pose_landmarker_full/float16/latest/pose_landmarker_full.task")


def garantir_modelos() -> None:
    PASTA.mkdir(exist_ok=True)
    pose = PASTA / "pose_landmarker_full.task"
    if not pose.exists():
        print("Baixando modelo de pose (MediaPipe)...")
        tmp = pose.with_suffix(".part")
        urllib.request.urlretrieve(POSE_URL, tmp)
        tmp.replace(pose)
    bola = PASTA / "yolo11s.pt"
    if not bola.exists():
        print("Baixando modelo de detecção (YOLO11s)...")
        from ultralytics import YOLO
        YOLO(str(bola))   # o ultralytics baixa para o caminho indicado


if __name__ == "__main__":
    garantir_modelos()
    print("Modelos prontos em", PASTA)
