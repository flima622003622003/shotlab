"""Servidor local do ShotLab: http://127.0.0.1:8765

Executar:  .venv\\Scripts\\python servidor.py
"""
from __future__ import annotations

import json
import os
import shutil
import sys
import threading
import time
import traceback
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import cv2
import uvicorn
from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from shotlab import pipeline
from shotlab.referencias import METRICAS, ORDEM_EXIBICAO
from shotlab.video import normalizar, quadro_em, info

RAIZ = Path(__file__).resolve().parent
# SHOTLAB_DADOS / SHOTLAB_PORTA permitem rodar uma instância de teste separada
SESSOES = Path(os.environ.get("SHOTLAB_DADOS", RAIZ / "dados")) / "sessoes"
SESSOES.mkdir(parents=True, exist_ok=True)
PORTA = int(os.environ.get("SHOTLAB_PORTA", "8765"))

app = FastAPI(title="ShotLab")


@app.middleware("http")
async def sem_cache_na_interface(request, call_next):
    """A interface (html/js/css) muda com frequência: o navegador sempre confere a versão
    atual em vez de usar uma cópia antiga guardada."""
    resp = await call_next(request)
    if not request.url.path.startswith(("/api/", "/arquivos/")):
        resp.headers["Cache-Control"] = "no-cache"
    return resp

fila = ThreadPoolExecutor(max_workers=1)   # trabalho pesado de CPU: um de cada vez
trava = threading.RLock()   # leituras e gravações do meta.json (gravar_meta lê dentro dela)


# ------------------------------------------------------------------ meta

def pasta_de(sid: str) -> Path:
    p = SESSOES / sid
    if not sid.isalnum() or not p.is_dir():
        raise HTTPException(404, "Sessão não encontrada")
    return p


def ler_meta(p: Path) -> dict:
    with trava:   # nunca lê enquanto outra thread troca o arquivo
        return json.loads((p / "meta.json").read_text(encoding="utf-8"))


def _gravar_atomico(destino: Path, texto: str) -> None:
    """Grava num arquivo temporário e troca de uma vez: se o servidor cair no meio, o
    meta.json antigo continua inteiro. (Leituras concorrentes são evitadas pela trava.)"""
    tmp = destino.with_suffix(".tmp")
    tmp.write_text(texto, encoding="utf-8")
    for tentativa in range(20):
        try:
            os.replace(tmp, destino)
            return
        except PermissionError:   # Windows: antivírus/indexador pode estar com o arquivo aberto
            time.sleep(0.05)
    os.replace(tmp, destino)


def gravar_meta(p: Path, **mudancas) -> dict:
    with trava:
        meta = ler_meta(p) if (p / "meta.json").exists() else {}
        meta.update(mudancas)
        _gravar_atomico(p / "meta.json", json.dumps(meta, ensure_ascii=False, indent=2))
        return meta


def progresso_de(p: Path):
    ultimo = [0.0]

    def cb(etapa: str, frac: float):
        agora = time.time()
        if agora - ultimo[0] > 0.5 or frac >= 1:
            ultimo[0] = agora
            gravar_meta(p, etapa=etapa, progresso=round(frac, 3))
    return cb


# ------------------------------------------------------------------ trabalhos

def trabalho_preparar(p: Path, original: Path):
    if not (p / "meta.json").exists():
        return  # apagado enquanto esperava na fila
    try:
        gravar_meta(p, status="processando", etapa="Convertendo vídeo", progresso=0)
        iv = normalizar(original, p / "video.mp4")
        gravar_meta(p, video=iv.to_dict())
        pipeline.detectar(p, progresso_de(p))
        meta = gravar_meta(p, status="detectado", etapa="Pronto para analisar", progresso=1)
        if meta.get("analise_pedida"):
            trabalho_analisar(p)
    except Exception as e:
        traceback.print_exc()
        gravar_meta(p, status="erro", erro=str(e))


def trabalho_analisar(p: Path):
    if not (p / "meta.json").exists():
        return  # apagado enquanto esperava na fila
    meta = ler_meta(p)
    try:
        gravar_meta(p, status="processando", etapa="Calculando métricas", progresso=0)
        res = pipeline.analisar(p, meta.get("aro"), meta.get("mao", "d"), progresso_de(p),
                                velocidade=meta.get("velocidade", 1.0))
        gravar_meta(p, status="pronto", analise_pedida=False, etapa="Concluído",
                    resumo={"arremessos": res["resumo"]["total"], "cestas": res["resumo"]["cestas"],
                            "erros": res["resumo"]["erros"]})
    except Exception as e:
        traceback.print_exc()
        gravar_meta(p, status="erro", erro=str(e))


# ------------------------------------------------------------------ API

@app.post("/api/sessoes")
async def criar(arquivo: UploadFile = File(...)):
    sid = time.strftime("%Y%m%d%H%M%S") + uuid.uuid4().hex[:6]
    p = SESSOES / sid
    p.mkdir()
    ext = Path(arquivo.filename or "video.mp4").suffix.lower() or ".mp4"
    original = p / f"original{ext}"
    with original.open("wb") as f:
        shutil.copyfileobj(arquivo.file, f)
    gravar_meta(p, id=sid, nome=arquivo.filename, criado_em=time.strftime("%Y-%m-%d %H:%M"),
                status="na_fila", etapa="Na fila", progresso=0, mao="d", aro=None)
    fila.submit(trabalho_preparar, p, original)
    return ler_meta(p)


@app.get("/api/sessoes")
def listar():
    itens = []
    for p in sorted(SESSOES.iterdir(), reverse=True):
        if (p / "meta.json").exists():
            itens.append(ler_meta(p))
    return itens


@app.get("/api/sessoes/{sid}")
def detalhe(sid: str):
    p = pasta_de(sid)
    meta = ler_meta(p)
    if meta.get("status") == "na_fila":
        # quantos treinos estão na frente deste (processando ou na fila antes dele)
        frente = 0
        for q in SESSOES.iterdir():
            if q.name < sid and (q / "meta.json").exists() and ler_meta(q).get("status") in ("na_fila", "processando"):
                frente += 1
        meta["na_frente"] = frente
    if (p / "resultado.json").exists() and meta.get("status") == "pronto":
        meta["resultado"] = json.loads((p / "resultado.json").read_text(encoding="utf-8"))
    return meta


@app.get("/api/sessoes/{sid}/quadro")
def quadro(sid: str, t: float = 0.0):
    p = pasta_de(sid)
    v = p / "video.mp4"
    if not v.exists():
        raise HTTPException(409, "Vídeo ainda em conversão")
    iv = info(v)
    img = quadro_em(v, int(t * iv.fps))
    if img is None:
        raise HTTPException(404, "Quadro inexistente")
    ok, buf = cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, 88])
    return Response(buf.tobytes(), media_type="image/jpeg")


class PedidoAnalise(BaseModel):
    aro: dict | None = None     # {cx, cy, largura} em pixels do vídeo normalizado
    mao: str = "d"


@app.post("/api/sessoes/{sid}/analisar")
def pedir_analise(sid: str, pedido: PedidoAnalise):
    p = pasta_de(sid)
    if pedido.mao not in ("d", "e"):
        raise HTTPException(400, "mao deve ser 'd' ou 'e'")
    meta = gravar_meta(p, aro=pedido.aro, mao=pedido.mao)
    if meta["status"] in ("detectado", "pronto", "erro") and (p / "deteccoes.npz").exists():
        gravar_meta(p, status="na_fila", etapa="Na fila", progresso=0, erro=None)
        fila.submit(trabalho_analisar, p)
    elif meta["status"] == "erro":
        # falhou antes de terminar a detecção (ex.: servidor fechado no meio): recomeça do zero
        originais = list(p.glob("original.*"))
        if not originais:
            raise HTTPException(409, "O vídeo original deste treino não existe mais")
        gravar_meta(p, status="na_fila", etapa="Na fila", progresso=0, erro=None, analise_pedida=True)
        fila.submit(trabalho_preparar, p, originais[0])
    else:
        gravar_meta(p, analise_pedida=True)   # roda assim que a detecção terminar
    return ler_meta(p)


VELOCIDADES = (1.0, 0.5, 0.25, 0.125)


class PedidoReferencia(BaseModel):
    referencia: str | None = None   # nome da referência; vazio/None = deixa de ser referência
    velocidade: float = 1.0         # 1 = tempo real; 0.25 = câmera lenta 4x


@app.post("/api/sessoes/{sid}/referencia")
def definir_referencia(sid: str, pedido: PedidoReferencia):
    p = pasta_de(sid)
    if pedido.velocidade not in VELOCIDADES:
        raise HTTPException(400, f"velocidade deve ser uma de {VELOCIDADES}")
    nome = (pedido.referencia or "").strip()[:60] or None
    antes = ler_meta(p)
    meta = gravar_meta(p, referencia=nome, velocidade=pedido.velocidade)
    # mudou a velocidade de um treino já analisado: refaz as medidas de tempo (rápido, usa o cache)
    if antes.get("velocidade", 1.0) != pedido.velocidade and meta["status"] == "pronto":
        gravar_meta(p, status="na_fila", etapa="Na fila", progresso=0)
        fila.submit(trabalho_analisar, p)
    return ler_meta(p)


@app.delete("/api/sessoes/{sid}")
def apagar(sid: str):
    p = pasta_de(sid)
    if ler_meta(p).get("status") == "processando":
        raise HTTPException(409, "Este treino está sendo processado agora. Espere terminar para apagar.")
    # "na_fila" pode ser apagado: o trabalho vê que a pasta sumiu e é ignorado
    shutil.rmtree(p)
    return {"ok": True}


@app.get("/api/referencias")
def referencias():
    return {"ordem": ORDEM_EXIBICAO, "metricas": METRICAS}


@app.get("/arquivos/{sid}/{nome}")
def arquivo(sid: str, nome: str):
    p = pasta_de(sid)
    permitido = nome in ("anotado.mp4", "video.mp4") or (nome.startswith("soltura_") and nome.endswith(".jpg"))
    alvo = p / nome
    if not permitido or not alvo.exists():
        raise HTTPException(404)
    return FileResponse(alvo)


app.mount("/", StaticFiles(directory=RAIZ / "web", html=True), name="web")


def retomar_pendentes():
    """Se o servidor caiu no meio de um processamento, reenfileira."""
    for p in SESSOES.iterdir():
        if not (p / "meta.json").exists():
            continue
        meta = ler_meta(p)
        interrompido = meta.get("status") == "erro" and "shutdown" in str(meta.get("erro", ""))
        if meta.get("status") in ("na_fila", "processando") or interrompido:
            gravar_meta(p, status="na_fila", etapa="Na fila", progresso=0, erro=None)
            originais = list(p.glob("original.*"))
            if (p / "deteccoes.npz").exists():
                fila.submit(trabalho_analisar, p)
            elif originais:
                fila.submit(trabalho_preparar, p, originais[0])


if __name__ == "__main__":
    from shotlab.modelos import garantir_modelos

    garantir_modelos()
    retomar_pendentes()
    url = f"http://127.0.0.1:{PORTA}"

    def abrir_navegador():
        # espera o servidor responder antes de abrir a página
        import urllib.request
        import webbrowser
        for _ in range(60):
            try:
                urllib.request.urlopen(url, timeout=1)
                break
            except Exception:
                time.sleep(0.5)
        print(f"ShotLab pronto em {url}")
        webbrowser.open(url)

    if "--sem-navegador" not in sys.argv:
        threading.Thread(target=abrir_navegador, daemon=True).start()
    print("Carregando modelos e iniciando o servidor...")
    uvicorn.run(app, host="127.0.0.1", port=PORTA, log_level="warning")
