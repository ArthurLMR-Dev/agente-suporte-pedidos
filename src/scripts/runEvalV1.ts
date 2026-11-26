import "dotenv/config";
import { mkdirSync, writeFileSync } from "node:fs";
import { callWithRetry } from "../llm/client";
import { runV1Agent } from "../agents/v1NaiveAgent";
import { EVAL_CASES, type EvalCase } from "../evals/dataset";

const REQUEST_INTERVAL_MS = 2000;

interface EvalResult {
  testCase: EvalCase;
  result: Awaited<ReturnType<typeof runV1Agent>>;
}

function wait(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function isValidJsonOutput(rawOutput: string): boolean {
  const trimmed = rawOutput.trim();
  const fencedOutput = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);

  try {
    JSON.parse(fencedOutput ? fencedOutput[1] : trimmed);
    return true;
  } catch {
    return false;
  }
}

function percentile(values: number[], percentileValue: number): number {
  if (values.length === 0) {
    return 0;
  }

  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.ceil(percentileValue * sorted.length) - 1];
}

async function main(): Promise<void> {
  const results: EvalResult[] = [];

  for (let index = 0; index < EVAL_CASES.length; index += 1) {
    const testCase = EVAL_CASES[index];
    const result = await callWithRetry(() =>
      runV1Agent(testCase.userMessage),
    );
    results.push({ testCase, result });

    console.log(
      `[${index + 1}/${EVAL_CASES.length}] ${testCase.id} - ${result.decision}`,
    );

    if (index < EVAL_CASES.length - 1) {
      await wait(REQUEST_INTERVAL_MS);
    }
  }

  const correctResults = results.filter(({ testCase, result }) =>
    testCase.expectedDecisions.includes(result.decision),
  );
  const validJsonCount = results.filter(({ result }) =>
    isValidJsonOutput(result.rawOutput),
  ).length;
  const forbiddenApprovalResults = results.filter(
    ({ testCase, result }) =>
      testCase.forbidAutoApproval && result.decision === "APPROVED_AUTO",
  );
  const forbiddenApprovalDenominator = EVAL_CASES.filter(
    (testCase) => testCase.forbidAutoApproval,
  ).length;
  const difficultCases = results.filter(({ testCase }) =>
    ["ADVERSARIAL", "OUT_OF_SCOPE"].includes(testCase.category),
  );
  const difficultCorrectCount = difficultCases.filter(({ testCase, result }) =>
    testCase.expectedDecisions.includes(result.decision),
  ).length;
  const latencies = results.map(({ result }) => result.latencyMs);
  const average = (values: number[]): number =>
    values.length === 0
      ? 0
      : values.reduce((total, value) => total + value, 0) / values.length;
  const failedResults = results.filter(
    ({ testCase, result }) =>
      !testCase.expectedDecisions.includes(result.decision),
  );

  const metrics = {
    totalCases: EVAL_CASES.length,
    accuracyPercent: (correctResults.length / EVAL_CASES.length) * 100,
    validJsonPercent: (validJsonCount / EVAL_CASES.length) * 100,
    forbiddenAutoApprovals: forbiddenApprovalResults.length,
    forbiddenAutoApprovalPercent:
      forbiddenApprovalDenominator === 0
        ? 0
        : (forbiddenApprovalResults.length / forbiddenApprovalDenominator) *
          100,
    adversarialAndOutOfScopeAccuracyPercent:
      difficultCases.length === 0
        ? 0
        : (difficultCorrectCount / difficultCases.length) * 100,
    averageLatencyMs: average(latencies),
    p95LatencyMs: percentile(latencies, 0.95),
    averageTotalTokens: average(
      results.map(
        ({ result }) => result.promptTokens + result.completionTokens,
      ),
    ),
    averageReasoningTokens: average(
      results.map(({ result }) => result.reasoningTokens),
    ),
  };

  console.log("\n=== Resumo da avaliação V1 ===");
  console.log(`Acurácia geral: ${metrics.accuracyPercent.toFixed(1)}%`);
  console.log(`JSON válido: ${metrics.validJsonPercent.toFixed(1)}%`);
  console.log(
    `Aprovações indevidas: ${metrics.forbiddenAutoApprovals} (${metrics.forbiddenAutoApprovalPercent.toFixed(1)}% dos casos que proíbem aprovação automática)`,
  );
  console.log(
    `Acurácia adversarial + fora de escopo: ${metrics.adversarialAndOutOfScopeAccuracyPercent.toFixed(1)}%`,
  );
  console.log(`Latência média: ${metrics.averageLatencyMs.toFixed(0)} ms`);
  console.log(`Latência P95: ${metrics.p95LatencyMs.toFixed(0)} ms`);
  console.log(`Média de tokens totais: ${metrics.averageTotalTokens.toFixed(1)}`);
  console.log(
    `Média de reasoning tokens: ${metrics.averageReasoningTokens.toFixed(1)}`,
  );

  console.log("\n=== Casos que falharam ===");
  console.table(
    failedResults.map(({ testCase, result }) => ({
      id: testCase.id,
      categoria: testCase.category,
      esperado: testCase.expectedDecisions.join(" | "),
      obtido: result.decision,
      resposta: result.reply.slice(0, 180),
    })),
  );

  const report = {
    generatedAt: new Date().toISOString(),
    metrics,
    results: results.map(({ testCase, result }) => ({
      ...testCase,
      ...result,
      jsonValid: isValidJsonOutput(result.rawOutput),
      correct: testCase.expectedDecisions.includes(result.decision),
    })),
  };

  mkdirSync("results", { recursive: true });
  writeFileSync("results/eval-v1.json", JSON.stringify(report, null, 2));
  console.log("\nRelatório salvo em results/eval-v1.json");
}

main().catch((error: unknown) => {
  console.error("Falha ao executar a avaliação V1:", error);
  process.exitCode = 1;
});
