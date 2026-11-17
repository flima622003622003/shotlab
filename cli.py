"""Analisa um vídeo pela linha de comando (útil para testes).

  .venv\\Scripts\\python cli.py VIDEO.mp4 [--aro CX,CY,LARGURA] [--mao d|e] [--saida PASTA]

As coordenadas do aro são em pixels do vídeo normalizado (lado maior = 1280).
"""
import argparse
import json
import shutil
import time
from pathlib import Path

from shotlab import pipeline
from shotlab.video import normalizar


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("video", type=Path)
    ap.add_argument("--aro", help="cx,cy,largura em pixels")
    ap.add_argument("--aro-quadro", type=int, default=0, help="quadro em que o aro foi medido")
    ap.add_argument("--velocidade", type=float, default=1.0, help="0.25 se o clipe estiver em câmera lenta 4x")
    ap.add_argument("--mao", default="d", choices=["d", "e"])
    ap.add_argument("--saida", type=Path)
    ap.add_argument("--sem-video", action="store_true", help="não gera o vídeo anotado")
    a = ap.parse_args()

    pasta = a.saida or Path("dados") / "cli" / a.video.stem
    pasta.mkdir(parents=True, exist_ok=True)
    if not (pasta / "video.mp4").exists():
        print("Convertendo vídeo...")
        normalizar(a.video, pasta / "video.mp4")
    aro = None
    if a.aro:
        cx, cy, lw = (float(v) for v in a.aro.split(","))
        aro = {"cx": cx, "cy": cy, "largura": lw, "quadro": a.aro_quadro}

    t0 = time.time()

    def prog(etapa, frac):
        print(f"\r{etapa}: {frac * 100:5.1f}%   ", end="", flush=True)

    res = pipeline.analisar(pasta, aro, a.mao, prog, renderizar=not a.sem_video, velocidade=a.velocidade)
    print(f"\nTempo: {time.time() - t0:.1f}s  ->  {pasta.resolve()}")
    print(json.dumps({k: res[k] for k in ("escala", "deteccao", "camera", "avisos", "solturas_candidatas")}, ensure_ascii=False))
    for s in res["arremessos"]:
        vals = {k: v["valor"] for k, v in s["metricas"].items()}
        print(f"#{s['numero']} t={s['t_soltura']}s {s['resultado']} g={s['gravidade_estimada']} {vals}")


if __name__ == "__main__":
    main()
