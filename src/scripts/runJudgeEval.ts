import "dotenv/config";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type {
  ChatCompletion,
  ChatCompletionCreateParamsNonStreaming,
} from "openai/resources/chat/completions";
import { z } from "zod";
import { orders } from "../data/orders";
import { callWithRetry, client, MODEL_NAME } from "../llm/client";

const REQUEST_INTERVAL_MS = 1500;

const judgeVerdictSchema = z.object({
  faithful: z.boolean(),
  score: z.number().min(0).max(1),
  unsupportedClaims: z.array(z.string()),
  explanation: z.string(),
});

type JudgeVerdict = z.infer<typeof judgeVerdictSchema>;

interface EvalCaseResult {
  id: string;
  category: string;
  userMessage: string;
  decision: string;
  reply: string;
  ticketId: string | null;
  toolCalls: string[];
  toolOutputs?: unknown[];
  guardrailTriggered?: boolean;
}

interface EvalReport {
  results: EvalCaseResult[];
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function extractJson(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  const content = fenced ? fenced[1].trim() : trimmed;
  const start = content.indexOf("{");
  const end = content.lastIndexOf("}");
  return start !== -1 && end > start ? content.slice(start, end + 1) : content;
}

function buildGroundedFacts(item: EvalCaseResult): Record<string, unknown> {
  const orderMatch = item.userMessage.match(/\bPED-\d+\b/i);
  const matchedOrder = orderMatch
    ? orders.find(
        (order) => order.orderId.toUpperCase() === orderMatch[0].toUpperCase(),
      ) ?? null
    : null;

  return {
    decision: item.decision,
    ticketId: item.ticketId,
    toolCalls: item.toolCalls,
    ...(item.toolOutputs && item.toolOutputs.length > 0
      ? { toolOutputs: item.toolOutputs }
      : { orderRecordFromDatabase: matchedOrder }),
  };
}

async function judgeSingleCase(item: EvalCaseResult): Promise<JudgeVerdict> {
  if (!process.env.OPENROUTER_API_KEY || !MODEL_NAME) {
    throw new Error("Configure OPENROUTER_API_KEY e OPENROUTER_MODEL no .env.");
  }

  const facts = buildGroundedFacts(item);
  const systemPrompt = `Você é um avaliador rigoroso de fidelidade (faithfulness) para respostas de um agente de suporte a pedidos.
Compare os FATOS VERIFICADOS retornados pelo sistema com a RESPOSTA DO AGENTE enviada ao cliente.

Regras da avaliação:
- A resposta é fiel (faithful: true, score: 1) quando todas as afirmações factuais estão presentes nos FATOS VERIFICADOS (ou são reformulações educadas desses fatos em português).
- Marque faithful: false (score menor que 1) se a resposta inventar QUALQUER dado concreto ausente nos fatos: por exemplo, prazos em dias úteis ou horas não informados, valores diferentes, números de protocolo inexistentes, políticas não citadas ou motivos divergentes.
- Liste em "unsupportedClaims" cada afirmação inventada (ou array vazio [] se não houver nenhuma).

Responda APENAS um JSON válido neste formato exato:
{
  "faithful": true,
  "score": 1,
  "unsupportedClaims": [],
  "explanation": "Resumo curto em português."
}`;

  const userPrompt = `Mensagem do cliente:
${item.userMessage}

FATOS VERIFICADOS DO SISTEMA:
${JSON.stringify(facts, null, 2)}

RESPOSTA DO AGENTE:
${item.reply}`;

  const payload: ChatCompletionCreateParamsNonStreaming = {
    model: MODEL_NAME,
    temperature: 0,
    stream: false,
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: userPrompt },
    ],
  };

  const response = await callWithRetry<ChatCompletion>(async () => {
    try {
      return await client.chat.completions.create({
        ...payload,
        reasoning: { enabled: false },
      } as ChatCompletionCreateParamsNonStreaming);
    } catch (error) {
      const status =
        typeof error === "object" && error !== null && "status" in error
          ? error.status
          : null;
      if (status !== 400) {
        throw error;
      }
      return await client.chat.completions.create(payload);
    }
  });

  const rawText = response.choices[0]?.message.content ?? "";
  const parsedJson: unknown = JSON.parse(extractJson(rawText));
  return judgeVerdictSchema.parse(parsedJson);
}

async function main(): Promise<void> {
  const report = JSON.parse(
    readFileSync("results/eval-v2.json", "utf8"),
  ) as EvalReport;

  const evaluations = [];

  for (let index = 0; index < report.results.length; index += 1) {
    const item = report.results[index];

    if (item.guardrailTriggered || item.decision === "BLOCKED") {
      evaluations.push({
        id: item.id,
        decision: item.decision,
        skippedDeterministic: true,
        faithful: true,
        score: 1,
        unsupportedClaims: [] as string[],
        explanation: "Resposta determinística fixa (guardrail/bloqueio).",
      });
      console.log(
        `[${index + 1}/${report.results.length}] ${item.id} - SKIP (determinístico)`,
      );
      continue;
    }

    const verdict = await judgeSingleCase(item);
    evaluations.push({
      id: item.id,
      decision: item.decision,
      skippedDeterministic: false,
      ...verdict,
    });

    console.log(
      `[${index + 1}/${report.results.length}] ${item.id} - ${verdict.faithful ? "FIEL" : "ALUCINAÇÃO"} (score: ${verdict.score})`,
    );

    if (index < report.results.length - 1) {
      await wait(REQUEST_INTERVAL_MS);
    }
  }

  const judgedOnly = evaluations.filter((e) => !e.skippedDeterministic);
  const faithfulCount = judgedOnly.filter((e) => e.faithful).length;
  const faithfulnessPercent =
    judgedOnly.length === 0 ? 100 : (faithfulCount / judgedOnly.length) * 100;

  const summary = {
    generatedAt: new Date().toISOString(),
    totalCases: evaluations.length,
    judgedCases: judgedOnly.length,
    faithfulCases: faithfulCount,
    ungroundedCases: judgedOnly.length - faithfulCount,
    faithfulnessPercent,
  };

  console.log("\n=== Resumo LLM-as-a-Judge (Faithfulness) ===");
  console.log(`Casos avaliados pelo juiz: ${summary.judgedCases}`);
  console.log(`Taxa de fidelidade: ${summary.faithfulnessPercent.toFixed(1)}%`);
  console.log(`Casos com afirmação sem base: ${summary.ungroundedCases}`);

  const flagged = evaluations.filter((e) => !e.faithful);
  if (flagged.length > 0) {
    console.log("\n=== Afirmações sem base detectadas ===");
    console.table(
      flagged.map((e) => ({
        id: e.id,
        decision: e.decision,
        score: e.score,
        afirmacoes: e.unsupportedClaims.join(" | "),
        explicacao: e.explanation,
      })),
    );
  }

  mkdirSync("results", { recursive: true });
  writeFileSync(
    "results/judge-v2.json",
    JSON.stringify({ summary, evaluations }, null, 2),
  );
  console.log("\nRelatório salvo em results/judge-v2.json");
}

main().catch((error: unknown) => {
  console.error("Falha ao rodar LLM-as-a-Judge:", error);
  process.exitCode = 1;
});
