"""Detecção por quadro: pose (MediaPipe) e bola (YOLO, classe COCO 'sports ball')."""
from __future__ import annotations

import os
from pathlib import Path

os.environ.setdefault("GLOG_minloglevel", "2")
os.environ.setdefault("TF_CPP_MIN_LOG_LEVEL", "2")

import cv2
import mediapipe as mp
import numpy as np
from mediapipe.tasks.python import BaseOptions, vision

RAIZ = Path(__file__).resolve().parent.parent
MODELO_POSE = RAIZ / "modelos" / "pose_landmarker_full.task"
MODELO_BOLA = RAIZ / "modelos" / "yolo11s.pt"
CLASSE_BOLA = 32

# Índices MediaPipe (33 pontos). Guardamos só os que usamos.
PONTOS = {
    "nariz": 0,
    "ombro_e": 11, "ombro_d": 12,
    "cotovelo_e": 13, "cotovelo_d": 14,
    "punho_e": 15, "punho_d": 16,
    "indicador_e": 19, "indicador_d": 20,
    "quadril_e": 23, "quadril_d": 24,
    "joelho_e": 25, "joelho_d": 26,
    "tornozelo_e": 27, "tornozelo_d": 28,
    "calcanhar_e": 29, "calcanhar_d": 30,
    "pe_e": 31, "pe_d": 32,
}


class DetectorPose:
    def __init__(self):
        opcoes = vision.PoseLandmarkerOptions(
            base_options=BaseOptions(model_asset_path=str(MODELO_POSE)),
            running_mode=vision.RunningMode.VIDEO,
            num_poses=1,
            min_pose_detection_confidence=0.5,
            min_tracking_confidence=0.5,
        )
        self.det = vision.PoseLandmarker.create_from_options(opcoes)

    def detectar(self, quadro_bgr: np.ndarray, t_ms: int) -> dict | None:
        """Retorna {nome: [x_px, y_px, visibilidade]} ou None."""
        h, w = quadro_bgr.shape[:2]
        rgb = cv2.cvtColor(quadro_bgr, cv2.COLOR_BGR2RGB)
        img = mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb)
        res = self.det.detect_for_video(img, t_ms)
        if not res.pose_landmarks:
            return None
        lm = res.pose_landmarks[0]
        return {
            nome: [round(lm[i].x * w, 1), round(lm[i].y * h, 1), round(lm[i].visibility or 0.0, 3)]
            for nome, i in PONTOS.items()
        }

    def fechar(self):
        self.det.close()


class DetectorBola:
    def __init__(self, imgsz: int = 960, conf: float = 0.12):
        from ultralytics import YOLO

        self.modelo = YOLO(str(MODELO_BOLA))
        self.imgsz = imgsz
        self.conf = conf

    def detectar(self, quadro_bgr: np.ndarray) -> list[list[float]]:
        """Candidatos [cx, cy, largura, altura, confiança]."""
        r = self.modelo.predict(
            quadro_bgr, imgsz=self.imgsz, conf=self.conf, classes=[CLASSE_BOLA], verbose=False
        )[0]
        saida = []
        for (x1, y1, x2, y2), c in zip(r.boxes.xyxy.tolist(), r.boxes.conf.tolist()):
            saida.append([
                round((x1 + x2) / 2, 1), round((y1 + y2) / 2, 1),
                round(x2 - x1, 1), round(y2 - y1, 1), round(c, 3),
            ])
        return saida
