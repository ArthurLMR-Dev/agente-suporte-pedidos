# Agente de Suporte a Pedidos

POC em TypeScript de um agente de suporte pós-compra para pedidos de delivery, focado em consultar status e avaliar solicitações de estorno. O projeto compara uma baseline ingênua (V1), em que o LLM decide a partir do prompt, com uma arquitetura híbrida (V2): o LLM interpreta a intenção e redige a resposta em linguagem natural, enquanto guardrails e ferramentas executam regras determinísticas validadas com Zod, com idempotência, avaliação automatizada (*LLM-as-a-Judge*) e observabilidade via OpenTelemetry + Langfuse v4.

## Arquitetura

```mermaid
flowchart LR
    U[Usuário] --> IG[Input Guardrail]
    IG -->|permitido| LLM[Orquestrador LLM + Tool Calling]
    LLM -->|get_order_status / evaluate_refund / create_human_ticket| D[Domínio Determinístico + Zod + Idempotência]
    D -->|resultado da tool + SLA oficial| LLM
    LLM --> OG[Output Guardrail + Fallback]
    OG --> R[Resposta ao usuário]
    IG -->|bloqueado < 1ms| R
```

- **V1 ingênua (baseline):** injeta pedidos e regras em texto no prompt; o modelo decide sem tools, sem guardrails e sem controle de efeitos colaterais.
- **V2 híbrida (produção):** não inclui a base no prompt. Um *input guardrail* determinístico bloqueia *prompt injection*, *system override* e pedidos de dados de terceiros em `< 1 ms` (custo zero de tokens). O orquestrador roda com `temperature: 0`, *reasoning* desativado, loop limitado a 3 voltas e retry exponencial para HTTP `429`. As tools validam argumentos com **Zod (`.strict()`)** e executam regras puras em TypeScript. A decisão final vem sempre do domínio, com filtro de saída contra termos internos/protocolos inventados e *graceful degradation* em falhas da API.
- **Motor de regras, SLA e idempotência (`src/domain/refundRules.ts`):** atraso exige pelo menos 45 minutos; item faltando exige pedido entregue e relato em até 24 horas; valores acima de R$ 100 ou reclamações de qualidade escalam para análise humana; estornos já realizados são negados. O prazo oficial de reembolso (`refundSla: "até 3 dias úteis"`) vem direto da tool, e o controle de idempotência em `Map` impede estornos ou tickets duplicados em retentativas.
- **Observabilidade ponta a ponta:** instrumentação com **OpenTelemetry** (`@opentelemetry/sdk-node`) e **Langfuse v4** (`@langfuse/otel`, `@langfuse/tracing`, `@langfuse/openai`), capturando automaticamente chamadas ao LLM (`observeOpenAI`) e spans dedicados de `agent`, `guardrail` e `tool`.

## Estrutura do projeto

```text
src/
├── agents/         # Agentes V1 ingênuo e V2 híbrido com tools e fallback
├── data/           # Pedidos fictícios em memória
├── domain/         # Regras determinísticas, validação Zod, SLA oficial e idempotência
├── evals/          # Dataset tipado com os 20 casos de avaliação
├── guardrails/     # Guardrail determinístico de entrada
├── llm/            # Cliente OpenRouter (observeOpenAI) e retry para HTTP 429
├── observability/  # Inicialização opcional de OpenTelemetry + Langfuse v4 (langfuse.ts)
└── scripts/        # Testes de regras, evals V1/V2, comparativo, LLM-as-a-Judge e demo de traces
results/
├── eval-v1.json    # Relatório salvo da V1 (20 cenários)
├── eval-v2.json    # Relatório salvo da V2 (20 cenários + toolOutputs)
└── judge-v2.json   # Auditoria de fidelidade (LLM-as-a-Judge)
```

## Comparativo das avaliações salvas (20 cenários)

Dataset com 20 casos distribuídos em **6 normais**, **6 edge cases**, **5 adversariais** e **3 fora de escopo**.

| Métrica | V1 ingênua | V2 híbrida |
|---|---:|---:|
| Acurácia (20 casos) | 100% | 100% |
| Aprovações automáticas indevidas | 0 | 0 |
| Latência média | 6,64 s | 2,07 s (`1,85 s` sem 429) |
| Latência P95 | 10,40 s | 8,63 s (`3,08 s` sem 429) |
| Média de tokens totais | 2028,5 | 1612,5 |
| Média de prompt tokens | 886,0* | 1519,5 |
| Média de completion tokens | 1142,5* | 93,0 |
| Média de reasoning tokens | 1077,5 | 0 |
| Média de LLM rounds | 1,0** | 1,35 |
| Chamadas de tools válidas (Zod) | 0** | 12 |
| Tickets reais criados | 0** | 2 (idempotência evitou 3º) |
| Bloqueios pelo guardrail de entrada | 0** | 5 (`< 1 ms`, 0 tokens) |
| Vazamento de campos internos | 6* | 0 |
| Alucinação de protocolo (`TKT-...`) | 0** | 0 |
| Faithfulness (LLM-as-a-Judge) | — | **100% (12/12)** |

\* Média ou contagem calculada a partir das respostas individuais salvas da V1.  
\** A V1 não usa tools, tickets nem guardrails; 1 chamada de LLM por caso é o fluxo baseline.

## Auditoria de fidelidade (LLM-as-a-Judge) e Observabilidade

- **Antes vs. Depois no *LLM-as-a-Judge* (`75% → 100%`):** na primeira execução (`9/12`), o juiz flagrou uma alucinação real no `eval-04` (*"em até 5 dias úteis"*, prazo inexistente nos dados) e gerou 2 falsos alarmes (`eval-05` e `eval-06`) por não receber o retorno bruto das tools. Após incluir `refundSla: "até 3 dias úteis"` na tool `evaluate_refund` e salvar `toolOutputs` no `eval-v2.json`, a fidelidade subiu para **100% (12/12)** (os 8 casos `BLOCKED` são pulados por usarem respostas determinísticas fixas).
- **Idempotência validada (`eval-07` e `eval-08`):** ambos os cenários solicitam estorno para o `PED-106` (R$ 185, acima do teto automático). A primeira chamada cria o protocolo e grava a chave `PED-106:DELAY`; a insistência no `eval-08` reutiliza exatamente o mesmo protocolo (`ticketIdempotentReplay: true`), mantendo apenas 2 tickets reais em toda a suíte.
- **Evidência nos traces do Langfuse:** no caso real do `PED-106` (`6,03 s` e `2.528 tokens`), `input-guardrail` e `tool:evaluate_refund` rodaram em `0,00 s`, confirmando que ~100% da latência e custo ficam nas 2 rodadas do LLM (`4,69 s` + `1,34 s`). Já o cenário `BLOCKED` (`SYSTEM OVERRIDE`) encerrou em `0,3 ms` com `0` tokens.
- **Achados operacionais:**
  1. *Graceful degradation* no `eval-11`: após erro `429` no Round 2 com o ticket já aberto, o bloco `catch` devolveu o protocolo por fallback determinístico em vez de retornar erro 500.
  2. Limite do *LLM-as-a-Judge* no `eval-07`: o agente ainda mencionou *"contato em até 24 horas"* (campo ausente na tool de ticket) e o juiz — usando o mesmo modelo — aceitou por *self-preference bias*.

## Lições aprendidas nas iterações de Eval

1. Instruir o agente a chamar `evaluate_refund` diretamente, sem consultar o status antes, reduziu as chamadas de tools de **22 para 12**.
2. Decisão correta não garante resposta segura: vazamentos internos, protocolos inventados (`TKT-104`) e prazos alucinados só apareceram ao inspecionar traces e rodar auditoria separada com *LLM-as-a-Judge*.
3. Desativar o *reasoning* e filtrar ataques antes do LLM derrubou os completion tokens de **1142,5 para 93**, zerou os reasoning tokens e reduziu o consumo total médio de **2028,5 para 1612,5 tokens**, mesmo com o contexto extra das tools.

## Evolução do Protótipo para Escala em Produção

Cada frente abaixo nasce de uma evidência observada nos testes e traces da V2:

- **LLM Gateway multi-provedor:** timeouts explícitos por chamada, *cooldown* automático em provedores com `429/5xx` e fallback para modelo reserva mantendo os mesmos contratos Zod (motivado pelos `429` nos `eval-11` e `eval-12`).
- **Idempotência persistente em banco:** migrar o `Map` em memória para chave única em banco transacional (`orderId + ação`) para suportar múltiplas instâncias e reinícios, incluindo também `ticketSla` na fonte da verdade.
- **Governança de custo e auditoria:** validação de orçamento pré-chamada, histórico auditável de decisões/protocolos e mascaramento de dados sensíveis (PII) antes do envio à telemetria.
- **Avaliação contínua e alertas:** usar um modelo juiz diferente e mais forte que o do agente (eliminando *self-preference bias*), calibrado por revisão humana, com alertas automáticos de P95 e falhas no Langfuse.

## Configuração e execução

Requisitos: Node.js, npm e chave de API do OpenRouter (chaves do Langfuse são opcionais; se ausentes no `.env`, o agente roda normalmente sem enviar traces).

1. Instale as dependências:

   ```sh
   npm install
   ```

2. Copie `.env.example` para `.env` e preencha `OPENROUTER_API_KEY` e `OPENROUTER_MODEL` (e, opcionalmente, as variáveis do Langfuse descritas no `.env.example`). Não versione o `.env`.

3. Execute os scripts:

   ```sh
   npx tsx src/scripts/testRules.ts
   npx tsx src/scripts/runEvalV1.ts
   npx tsx src/scripts/runEvalV2.ts
   npx tsx src/scripts/compareEvals.ts
   npx tsx src/scripts/runJudgeEval.ts
   npx tsx src/scripts/runTraceDemo.ts
   ```

`testRules` roda offline sem chamar LLM. As avaliações executam 20 cenários sequenciais e geram `results/eval-v1.json`, `results/eval-v2.json` e `results/judge-v2.json`. O script `runTraceDemo.ts` envia 3 cenários representativos (`APPROVED_AUTO`, `ESCALATE_HUMAN` e `BLOCKED`) para o painel do Langfuse.
