# ShotLab — análise de mecânica de arremesso

Analisa vídeos de treino de arremesso gravados no celular, usando visão computacional. Duas versões:

| | **Celular** (`docs/`) | **PC** (raiz do projeto) |
|---|---|---|
| Onde roda | no navegador do celular (GitHub Pages) | no Windows, servidor Python local |
| Vídeo | nunca sai do aparelho | fica no PC |
| Modelos | MediaPipe JS + YOLO11n (ONNX) + OpenCV.js | MediaPipe + YOLO11s + OpenCV |
| Saída | desenho por cima do vídeo original | vídeo anotado (MP4) |

As duas usam a **mesma análise** (a de JavaScript é um porte da de Python; os testes de paridade dão
resultados idênticos) e as **mesmas faixas de referência** (`shotlab/referencias.py` →
`ferramentas/gerar_referencias.py` → `docs/js/motor/referencias.js`).

## Versão celular

Abra o endereço do GitHub Pages no celular (Chrome no Android, Safari no iPhone) e, se quiser,
"Adicionar à tela inicial" — ele vira um aplicativo e funciona sem internet depois do primeiro uso.

1. **Gravar agora** ou **Escolher vídeo**.
2. Escolha um quadro, toque nas bordas do aro (segure o dedo para ver com lupa) → **Analisar**.
3. Deixe a tela aberta enquanto analisa (o celular faz tudo sozinho).

Publicar: em *Settings → Pages* do repositório, *Deploy from a branch* → `main` / pasta `/docs`.

Testar no PC: `cd docs` e `..\.venv\Scripts\python -m http.server 8800`, depois abrir <http://localhost:8800>.

## Versão PC

App local, usando visão computacional:

- **MediaPipe Pose**: 33 pontos do corpo por quadro → ângulos de joelho, cotovelo, tronco, salto.
- **YOLO11 (classe "sports ball")**: posição da bola por quadro → trajetória, soltura, arco, cesta/erro.
- Inspirado em [How to Build an AI Basketball Shot Evaluator (Roboflow)](https://roboflow.com/blog/how-to-build-an-ai-basketball-shot-evaluator):
  soltura detectada pela separação bola–mão (0,35 m) subindo; aro (45,72 cm) como régua; parábola ajustada à trajetória.

## Como usar

1. Dê dois cliques em `iniciar.bat` (na primeira vez ele cria o ambiente e baixa os modelos).
2. O navegador abre em <http://127.0.0.1:8765>.
3. **+ Novo treino** → envie o vídeo → enquanto ele processa, **clique nas bordas esquerda e direita do aro** → **Analisar**.

Linha de comando (testes): `.venv\Scripts\python cli.py VIDEO.mp4 --aro CX,CY,LARGURA`

## Como filmar

- **De lado**, câmera perpendicular à linha arremessador–cesta, a 4–6 m; você e a cesta a distâncias parecidas da câmera.
- Celular **parado** de preferência (tripé ou apoiado; na mão também funciona), **horizontal**, corpo inteiro + aro sempre no quadro.
- **60 fps** se possível.

## Métricas

| Métrica | Como é medida | Referência |
|---|---|---|
| Ângulo de saída | parábola ajustada à bola logo após a soltura | 45–56° |
| Ângulo de entrada | descida da parábola na altura do aro | 40–55° |
| Joelho no agachamento | menor ângulo quadril–joelho–tornozelo antes da soltura | 105–140° |
| Cotovelo no set point | menor ângulo ombro–cotovelo–punho com a mão acima do ombro | 70–105° |
| Extensão do braço | maior ângulo do cotovelo logo após a soltura | ≥ 160° |
| Soltura × topo do salto | tempo entre a soltura e o ponto mais alto dos pés | −0,12 a +0,06 s |
| Tempo agachamento → soltura | | 0,30–0,75 s |
| Finalização | tempo com braço estendido acima do ombro | ≥ 0,35 s |
| Inclinação do tronco | ombros × quadril em relação à vertical | −8 a 12° |
| Velocidade, altura de soltura, altura do arco, salto, distância | sem faixa: compare entre seus arremessos | |

As faixas ficam em `shotlab/referencias.py`, são referências gerais e podem ser ajustadas.
O app destaca também a **métrica menos repetível** e, com ≥ 2 cestas e ≥ 2 erros, **o que muda entre cesta e erro**.

## Referência e comparação lado a lado

- Em qualquer treino analisado, **☆ Usar como referência** dá um nome a ele (ex.: "Meu melhor – lance livre") e informa se o clipe está em **câmera lenta** (2×, 4×, 8×). A análise passa a usar o fps
  real (fps do arquivo ÷ velocidade), então tempos e velocidades ficam certos.
- **⇄ Comparar arremessos** abre uma página própria: dois arremessos do mesmo treino (ex.: cesta × erro) ou
  um arremesso seu contra o seu treino de referência; dois vídeos anotados lado a lado,
  sincronizados pelo momento da soltura (tempo 0), com câmera lenta, quadro a quadro, linha do tempo
  e opção de espelhar a referência (útil se ela foi filmada do outro lado).
- **📱 Como posicionar o celular**: simulação do enquadramento (posição, orientação, distância, altura) com
  checklist e distância mínima recomendada.

## Limitações conhecidas

- **Cesta/erro é "provável"**: de lado só se vê erro curto/longo, não para a esquerda/direita.
- A escala vem do aro; se o aro estiver bem mais longe/perto da câmera que você, distâncias e velocidades
  ficam distorcidas (o app avisa usando a gravidade estimada pela queda da bola). Ângulos não são afetados.
- **Câmera na mão**: o movimento da câmera (tremida, panorâmica, zoom) é compensado com pontos do cenário
  (ORB + RANSAC, `shotlab/movimento.py`) e o próprio aro é rastreado quadro a quadro (correlação com o
  recorte marcado), corrigindo o erro da compensação no ponto da cesta; o aro pode ser marcado em qualquer quadro. Não funciona se a câmera
  seguir a bola bruscamente ou se o aro sair do quadro. Celular apoiado continua sendo o mais preciso.
- Roda na CPU: ~7 s de processamento por segundo de vídeo a 24–30 fps (mais em 60 fps).

## Estrutura

```
servidor.py          FastAPI + interface (web/)
cli.py               análise pela linha de comando
shotlab/video.py     conversão (ffmpeg), leitura e escrita H.264
shotlab/deteccao.py  MediaPipe Pose + YOLO
shotlab/rastreio.py  suavização da pose e rastreio da bola
shotlab/movimento.py compensação do movimento da câmera
shotlab/analise.py   soltura, parábola, métricas, cesta/erro, resumo
shotlab/render.py    vídeo anotado
shotlab/referencias.py  faixas e dicas
dados/sessoes/<id>/  vídeos, detecções em cache, resultado.json
```
