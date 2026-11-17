"""Gera docs/js/motor/referencias.js a partir de shotlab/referencias.py.

Assim o app de PC (Python) e o app de celular (JavaScript) usam as mesmas faixas e dicas.
Rodar da raiz do projeto:  .venv\Scripts\python ferramentas/gerar_referencias.py
"""
import json
import sys
from pathlib import Path

RAIZ = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(RAIZ))
from shotlab.referencias import METRICAS, ORDEM_EXIBICAO  # noqa: E402

js = ("// GERADO a partir de shotlab/referencias.py (python ferramentas/gerar_referencias.py). Não edite à mão.\n"
      f"export const METRICAS = {json.dumps(METRICAS, ensure_ascii=False, indent=2)};\n\n"
      f"export const ORDEM = {json.dumps(ORDEM_EXIBICAO, ensure_ascii=False)};\n\n"
      """export function avaliar(chave, valor) {
  const ref = METRICAS[chave];
  if (valor === null || valor === undefined) return { status: "indisponivel", dica: "" };
  const faixa = ref.faixa;
  if (!faixa) return { status: "sem_ref", dica: "" };
  const [lo, hi] = faixa;
  if (valor < lo) return { status: "atencao", dica: ref.baixo || "" };
  if (hi !== null && valor > hi) return { status: "atencao", dica: ref.alto || "" };
  return { status: "ok", dica: "" };
}
""")
(RAIZ / "docs" / "js" / "motor" / "referencias.js").write_text(js, encoding="utf-8")
print("referencias.js gerado")
