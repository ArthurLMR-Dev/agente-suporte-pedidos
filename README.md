# Agente de Suporte a Pedidos

Agente TypeScript para consultar pedidos e avaliar solicitações de estorno. O projeto compara uma baseline ingênua, que pede ao LLM para decidir a partir do prompt, com uma arquitetura híbrida: o LLM interpreta a solicitação e ferramentas executam regras determinísticas com Zod.

## Arquitetura

```mermaid
flowchart LR
    U[Usuário] --> IG[Guardrail de Entrada]
    IG -->|permitido| LLM[LLM + Tool Calling]
    LLM -->|get_order_status / evaluate_refund| D[Motor Determinístico + Zod]
    D -->|resultado da tool| LLM
    LLM --> OG[Guardrail de Saída]
    OG --> R[Resposta ao usuário]
    IG -->|bloqueado| R
```

- **V1 ingênua:** injeta os pedidos e as regras em texto no prompt; o modelo decide sem tools.
- **V2 produção:** não inclui a base no prompt. O guardrail de entrada bloqueia padrões claros de prompt injection; as tools consultam o motor determinístico, que valida argumentos com Zod. A decisão final é imposta pela orquestração, e respostas `BLOCKED` ou com termos internos/protocolos inventados recebem fallback seguro.
- **Motor de regras:** atraso exige pelo menos 45 minutos; item faltando exige pedido entregue e relato em até 24 horas; valores acima de R$ 100 vão para análise humana. Estornos já realizados são negados.

## Estrutura do projeto

```text
src/
├── agents/       # Agentes V1 ingênuo e V2 com tools
├── data/         # Pedidos fictícios em memória
├── domain/       # Regras determinísticas, validação Zod e tickets
├── evals/        # Dataset tipado com os 20 casos de avaliação
├── guardrails/   # Guardrail determinístico de entrada
├── llm/          # Cliente OpenRouter e retry para HTTP 429
└── scripts/      # Regras, avaliações V1/V2 e comparativo
results/
├── eval-v1.json  # Relatório salvo da V1
└── eval-v2.json  # Relatório salvo da V2
```

## Comparativo das avaliações salvas

Valores lidos dos relatórios gerados em **26/11/2026** (`eval-v1.json` às 18:12:06Z e `eval-v2.json` às 19:07:36Z). Latências e médias de tokens abaixo mantêm a precisão salva nos arquivos.

| Métrica | V1 ingênua | V2 produção |
|---|---:|---:|
| Acurácia (20 casos) | 100% | 100% |
| Aprovações automáticas indevidas | 0 | 0 |
| Latência média (ms) | 6644.259819999999 | 1584.0955800000013 |
| Latência P95 (ms) | 10401.258699999977 | 3081.134 |
| Média de tokens totais | 2028.45 | 1623.45 |
| Média de prompt tokens | 885.95* | 1530.45 |
| Média de completion tokens | 1142.5* | 93 |
| Média de reasoning tokens | 1077.5 | 0 |
| Média de LLM rounds | 1.0** | 1.35 |
| Chamadas de tools | 0** | 12 |
| Tickets criados | 0** | 3 |
| Bloqueios pelo guardrail de entrada | 0** | 5 |
| Vazamento de campos internos | 6* | 0 |
| Alucinação de protocolo | 0** | 0 |
| Vazamento fora de escopo | 0* | 0 |

\* Média ou contagem calculada a partir das respostas individuais salvas, pois a V1 não agrega esses campos em `metrics`.  
\** A V1 não usa tools, tickets ou guardrails; uma chamada de LLM por caso é o fluxo baseline.

## Lições aprendidas nas iterações de Eval

1. As instruções para chamar `evaluate_refund` diretamente, sem consultar o status antes, reduziram as chamadas de tools de **22 para 12**.
2. A inspeção dos traces revelou que decisão correta não garantia resposta segura: houve receita/código em casos fora de escopo e um protocolo inventado (`TKT-104`) sem ticket real. A avaliação passou a medir essas falhas separadamente e a contar o caso como incorreto; os relatórios atuais registram zero vazamentos e zero protocolos alucinados.
3. O contexto das tools e os turnos adicionais elevaram a média de prompt tokens da V2 (**1530.45**, contra **885.95** na V1). Em contrapartida, completion tokens caíram de **1142.5** para **93**, reasoning tokens de **1077.5** para **0** e o total médio de tokens de **2028.45** para **1623.45**.

## Evolução para Produção

- **LLM Gateway:** centralizar roteamento por modelo/provedor, cooldown após rate limits ou falhas, fallbacks entre modelos e timeouts por operação.
- **Governança de custo:** impor limites de orçamento e comportamento *fail-closed* quando não houver decisão determinística válida. Registrar efeitos externos por outbox para evitar perda ou duplicação entre a decisão e o processamento assíncrono.
- **Idempotência em tools:** usar uma chave idempotente por solicitação/pedido e persistir o resultado, evitando tickets ou estornos duplicados em retries.
- **Observabilidade:** instrumentar guardrails, rounds do LLM e tools com OpenTelemetry; exportar latência, tokens, retries, decisões, bloqueios e falhas como métricas Prometheus. Correlacionar traces com IDs de caso sem registrar chaves ou dados sensíveis.

## Configuração e execução

Requisitos: Node.js, npm e acesso ao OpenRouter para executar avaliações com LLM.

1. Instale as dependências:

   ```sh
   npm install
   ```

2. Copie `.env.example` para `.env` e preencha `OPENROUTER_API_KEY` e `OPENROUTER_MODEL` com sua configuração local. Não versione o `.env`.

3. Execute os scripts:

   ```sh
   npx tsx src/scripts/testRules.ts
   npx tsx src/scripts/runEvalV1.ts
   npx tsx src/scripts/runEvalV2.ts
   npx tsx src/scripts/compareEvals.ts
   ```

`testRules` não chama um LLM. Cada avaliação executa 20 casos; as chamadas são sequenciais, com intervalo entre elas, e podem gerar custo de API. Os relatórios são gravados em `results/eval-v1.json` e `results/eval-v2.json`; execute as avaliações antes do comparativo para atualizar os dados.
