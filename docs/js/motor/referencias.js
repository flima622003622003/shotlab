// GERADO a partir de shotlab/referencias.py (python ferramentas/gerar_referencias.py). Não edite à mão.
export const METRICAS = {
  "joelho_dip": {
    "rotulo": "Joelho no agachamento",
    "unidade": "°",
    "faixa": [
      105,
      140
    ],
    "explica": "Menor ângulo quadril–joelho–tornozelo antes de subir (180° = perna esticada).",
    "baixo": "Agachamento profundo demais: gasta tempo e energia. Flexione um pouco menos.",
    "alto": "Pouca flexão de joelho: a força está vindo dos braços. Dobre mais os joelhos para gerar impulso com as pernas."
  },
  "cotovelo_set": {
    "rotulo": "Cotovelo no set point",
    "unidade": "°",
    "faixa": [
      70,
      105
    ],
    "explica": "Ângulo ombro–cotovelo–punho no ponto de armação (bola acima do ombro, antes de estender).",
    "baixo": "Cotovelo muito fechado no set point: a bola fica atrás da cabeça. Arme a bola um pouco mais à frente.",
    "alto": "Cotovelo aberto demais no set point: você está empurrando a bola, não arremessando. Busque um 'L' perto de 90°."
  },
  "extensao_cotovelo": {
    "rotulo": "Extensão do braço",
    "unidade": "°",
    "faixa": [
      160,
      null
    ],
    "explica": "Maior ângulo do cotovelo logo após a soltura (180° = braço todo esticado).",
    "baixo": "Braço não estende por completo: termine o movimento com o cotovelo travado, acima da linha dos olhos.",
    "alto": ""
  },
  "angulo_soltura": {
    "rotulo": "Ângulo de saída da bola",
    "unidade": "°",
    "faixa": [
      45,
      56
    ],
    "explica": "Ângulo da trajetória em relação ao chão no momento da soltura.",
    "baixo": "Arremesso 'reto' (arco baixo): diminui a área útil do aro. Solte a bola mais para cima.",
    "alto": "Arco alto demais: exige mais força e piora o controle da distância."
  },
  "angulo_entrada": {
    "rotulo": "Ângulo de entrada no aro",
    "unidade": "°",
    "faixa": [
      40,
      55
    ],
    "explica": "Ângulo de descida da bola quando cruza a altura do aro (precisa do aro marcado).",
    "baixo": "A bola chega 'deitada' no aro: a margem de erro cai muito. Aumente o arco.",
    "alto": "Entrada muito vertical: o arco está exagerado."
  },
  "velocidade_soltura": {
    "rotulo": "Velocidade de saída",
    "unidade": "m/s",
    "faixa": null,
    "explica": "Velocidade da bola na soltura. Depende da distância; compare entre arremessos da mesma posição."
  },
  "altura_soltura": {
    "rotulo": "Altura da soltura",
    "unidade": "m",
    "faixa": null,
    "explica": "Altura da bola em relação ao chão no momento da soltura."
  },
  "apice_arco": {
    "rotulo": "Altura do arco",
    "unidade": "m",
    "faixa": null,
    "explica": "Quanto a bola sobe acima do ponto de soltura."
  },
  "salto": {
    "rotulo": "Altura do salto na soltura",
    "unidade": "m",
    "faixa": null,
    "explica": "Quanto os pés estão acima do chão quando a bola sai da mão."
  },
  "tempo_salto": {
    "rotulo": "Soltura × topo do salto",
    "unidade": "s",
    "faixa": [
      -0.12,
      0.06
    ],
    "explica": "Negativo = soltou subindo; positivo = soltou já descendo. Perto de 0 = soltou no topo.",
    "baixo": "Soltura cedo, ainda subindo: ok para arremesso rápido, mas pode perder controle se for exagerado.",
    "alto": "Soltura tarde, já caindo: a força das pernas se perde e o braço compensa. Solte no topo do salto."
  },
  "tempo_dip_soltura": {
    "rotulo": "Tempo do agachamento à soltura",
    "unidade": "s",
    "faixa": [
      0.3,
      0.75
    ],
    "explica": "Duração do movimento, do ponto mais baixo até a bola sair da mão.",
    "baixo": "Movimento muito rápido: confira se não está 'empurrando' a bola.",
    "alto": "Movimento lento/em duas etapas: busque um movimento contínuo (one-motion)."
  },
  "inclinacao_tronco": {
    "rotulo": "Inclinação do tronco",
    "unidade": "°",
    "faixa": [
      -8,
      12
    ],
    "explica": "Inclinação do tronco em relação à vertical na soltura (positivo = para a frente, rumo à cesta).",
    "baixo": "Tronco caindo para trás (fade): use só quando necessário; tira consistência.",
    "alto": "Tronco muito à frente: tende a deixar o arremesso baixo e longo."
  },
  "follow_through": {
    "rotulo": "Duração da finalização",
    "unidade": "s",
    "faixa": [
      0.35,
      null
    ],
    "explica": "Tempo que o braço fica estendido e alto após a soltura ('mão na cesta').",
    "baixo": "Finalização curta: segure o braço estendido, punho quebrado, até a bola chegar ao aro.",
    "alto": ""
  },
  "distancia": {
    "rotulo": "Distância até o aro",
    "unidade": "m",
    "faixa": null,
    "explica": "Distância horizontal do ponto de soltura até o centro do aro (precisa do aro marcado)."
  }
};

export const ORDEM = ["angulo_soltura", "angulo_entrada", "joelho_dip", "cotovelo_set", "extensao_cotovelo", "tempo_salto", "tempo_dip_soltura", "follow_through", "inclinacao_tronco", "velocidade_soltura", "altura_soltura", "apice_arco", "salto", "distancia"];

export function avaliar(chave, valor) {
  const ref = METRICAS[chave];
  if (valor === null || valor === undefined) return { status: "indisponivel", dica: "" };
  const faixa = ref.faixa;
  if (!faixa) return { status: "sem_ref", dica: "" };
  const [lo, hi] = faixa;
  if (valor < lo) return { status: "atencao", dica: ref.baixo || "" };
  if (hi !== null && valor > hi) return { status: "atencao", dica: ref.alto || "" };
  return { status: "ok", dica: "" };
}
