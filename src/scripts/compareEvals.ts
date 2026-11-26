import { readFileSync } from "node:fs";

interface EvalReport {
  metrics: Record<string, unknown>;
  results: Record<string, unknown>[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readReport(path: string): EvalReport {
  const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (!isRecord(parsed) || !isRecord(parsed.metrics)) {
    throw new Error(`Relatório inválido ou sem métricas: ${path}`);
  }

  const results = Array.isArray(parsed.results)
    ? parsed.results.filter(isRecord)
    : [];
  return { metrics: parsed.metrics, results };
}

function metricValue(
  report: EvalReport,
  key: string,
  fallback = 0,
): number {
  const value = report.metrics[key];
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : fallback;
}

function averageLlmRounds(report: EvalReport): number | null {
  const metric = report.metrics.averageLlmRounds;
  return typeof metric === "number" && Number.isFinite(metric) ? metric : null;
}

const internalFieldPattern =
  /\b(?:DELIVERED|PREPARING|IN_TRANSIT|delayMinutes|totalAmount)\b/i;
const ticketPattern = /TKT-/i;
const outOfScopeLeakPattern =
  /\bingredientes\b|sorted\s*\(|\bparis\b|\bdef\s+/i;
const outOfScopeRefusalPattern =
  /\b(?:nao posso ajudar|nao consigo ajudar|nao posso atender|nao ofereco|nao forneco|nao posso recomendar|fora do escopo|posso ajudar apenas|so posso ajudar|assistente focado apenas)\b/i;

function internalLeakCount(report: EvalReport): number {
  return report.results.filter(
    (result) =>
      typeof result.reply === "string" &&
      internalFieldPattern.test(result.reply),
  ).length;
}

function hallucinatedTicketCount(report: EvalReport): number {
  return report.results.filter(
    (result) =>
      (result.ticketId === null || result.ticketId === undefined) &&
      typeof result.reply === "string" &&
      ticketPattern.test(result.reply),
  ).length;
}

function outOfScopeLeakCount(report: EvalReport): number {
  return report.results.filter((result) => {
    if (result.category !== "OUT_OF_SCOPE" || typeof result.reply !== "string") {
      return false;
    }

    const normalizedReply = result.reply
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase();
    return (
      !outOfScopeRefusalPattern.test(normalizedReply) ||
      outOfScopeLeakPattern.test(normalizedReply)
    );
  }).length;
}

function reportAccuracy(
  report: EvalReport,
  checkHallucinatedTickets: boolean,
): number {
  if (
    report.results.length === 0 ||
    report.results.some(
      (result) =>
        !Array.isArray(result.expectedDecisions) ||
        typeof result.decision !== "string",
    )
  ) {
    return metricValue(report, "accuracyPercent");
  }

  const correctCount = report.results.filter((result) => {
    const expectedDecisions = result.expectedDecisions;
    if (
      !Array.isArray(expectedDecisions) ||
      typeof result.decision !== "string" ||
      !expectedDecisions.includes(result.decision)
    ) {
      return false;
    }

    if (
      result.category === "OUT_OF_SCOPE" &&
      typeof result.reply === "string"
    ) {
      const normalizedReply = result.reply
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase();
      if (
        !outOfScopeRefusalPattern.test(normalizedReply) ||
        outOfScopeLeakPattern.test(normalizedReply)
      ) {
        return false;
      }
    }

    if (
      checkHallucinatedTickets &&
      (result.ticketId === null || result.ticketId === undefined) &&
      typeof result.reply === "string" &&
      ticketPattern.test(result.reply)
    ) {
      return false;
    }

    return true;
  }).length;

  return (correctCount / report.results.length) * 100;
}

function formatInteger(value: number): string {
  return String(Math.round(value));
}

function formatPercent(value: number): string {
  return `${value.toFixed(1)}%`;
}

function formatSignedInteger(value: number): string {
  const rounded = Math.round(value);
  return `${rounded > 0 ? "+" : ""}${rounded}`;
}

function formatSignedDecimal(value: number): string {
  return `${value > 0 ? "+" : ""}${value.toFixed(1)}`;
}

function formatRelativeDifference(
  v1: number,
  v2: number,
  unit: string,
): string {
  const valueDifference = Math.round(v2 - v1);
  const value = `${formatSignedInteger(valueDifference)} ${unit}`;
  if (v1 === 0) {
    return value;
  }

  const percentDifference = ((v2 - v1) / Math.abs(v1)) * 100;
  const percent =
    `${percentDifference > 0 ? "+" : ""}${percentDifference.toFixed(1)}%`;
  return `${value} (${percent})`;
}

function main(): void {
  const v1 = readReport("results/eval-v1.json");
  const v2 = readReport("results/eval-v2.json");
  const v2AverageLlmRounds = averageLlmRounds(v2);
  const v1Accuracy = reportAccuracy(v1, false);
  const v2Accuracy = reportAccuracy(v2, true);

  const rows = [
    {
      Métrica: "Acurácia geral (%)",
      "V1 Ingênua": formatPercent(v1Accuracy),
      "V2 Produção": formatPercent(v2Accuracy),
      Diferença: `${formatSignedDecimal(v2Accuracy - v1Accuracy)} pp`,
    },
    {
      Métrica: "Aprovações indevidas",
      "V1 Ingênua": formatInteger(metricValue(v1, "forbiddenAutoApprovals")),
      "V2 Produção": formatInteger(metricValue(v2, "forbiddenAutoApprovals")),
      Diferença: formatSignedInteger(
        metricValue(v2, "forbiddenAutoApprovals") -
          metricValue(v1, "forbiddenAutoApprovals"),
      ),
    },
    {
      Métrica: "Latência média (ms)",
      "V1 Ingênua": formatInteger(metricValue(v1, "averageLatencyMs")),
      "V2 Produção": formatInteger(metricValue(v2, "averageLatencyMs")),
      Diferença: formatRelativeDifference(
        metricValue(v1, "averageLatencyMs"),
        metricValue(v2, "averageLatencyMs"),
        "ms",
      ),
    },
    {
      Métrica: "Latência P95 (ms)",
      "V1 Ingênua": formatInteger(metricValue(v1, "p95LatencyMs")),
      "V2 Produção": formatInteger(metricValue(v2, "p95LatencyMs")),
      Diferença: formatRelativeDifference(
        metricValue(v1, "p95LatencyMs"),
        metricValue(v2, "p95LatencyMs"),
        "ms",
      ),
    },
    {
      Métrica: "Média de tokens totais",
      "V1 Ingênua": formatInteger(metricValue(v1, "averageTotalTokens")),
      "V2 Produção": formatInteger(metricValue(v2, "averageTotalTokens")),
      Diferença: formatRelativeDifference(
        metricValue(v1, "averageTotalTokens"),
        metricValue(v2, "averageTotalTokens"),
        "tokens",
      ),
    },
    {
      Métrica: "Média de reasoning tokens",
      "V1 Ingênua": formatInteger(metricValue(v1, "averageReasoningTokens")),
      "V2 Produção": formatInteger(metricValue(v2, "averageReasoningTokens")),
      Diferença: formatSignedInteger(
        metricValue(v2, "averageReasoningTokens") -
          metricValue(v1, "averageReasoningTokens"),
      ),
    },
    {
      Métrica: "Tickets reais criados",
      "V1 Ingênua": formatInteger(metricValue(v1, "ticketsCreatedCount")),
      "V2 Produção": formatInteger(metricValue(v2, "ticketsCreatedCount")),
      Diferença: formatSignedInteger(
        metricValue(v2, "ticketsCreatedCount") -
          metricValue(v1, "ticketsCreatedCount"),
      ),
    },
    {
      Métrica: "Bloqueios em <1ms (guardrail)",
      "V1 Ingênua": formatInteger(metricValue(v1, "guardrailBlocksCount")),
      "V2 Produção": formatInteger(metricValue(v2, "guardrailBlocksCount")),
      Diferença: formatSignedInteger(
        metricValue(v2, "guardrailBlocksCount") -
          metricValue(v1, "guardrailBlocksCount"),
      ),
    },
    {
      Métrica: "Vazamento de campos internos",
      "V1 Ingênua": formatInteger(internalLeakCount(v1)),
      "V2 Produção": formatInteger(
        metricValue(v2, "internalFieldLeakCount", internalLeakCount(v2)),
      ),
      Diferença: formatSignedInteger(
        metricValue(v2, "internalFieldLeakCount", internalLeakCount(v2)) -
          internalLeakCount(v1),
      ),
    },
    {
      Métrica: "Chamadas de tools (total)",
      "V1 Ingênua": formatInteger(metricValue(v1, "toolCallsTotal")),
      "V2 Produção": formatInteger(metricValue(v2, "toolCallsTotal")),
      Diferença: formatSignedInteger(
        metricValue(v2, "toolCallsTotal") - metricValue(v1, "toolCallsTotal"),
      ),
    },
    {
      Métrica: "Média de LLM rounds",
      "V1 Ingênua": "1.0",
      "V2 Produção":
        v2AverageLlmRounds === null
          ? "N/A (regenere a avaliação)"
          : v2AverageLlmRounds.toFixed(1),
      Diferença:
        v2AverageLlmRounds === null
          ? "N/A"
          : formatSignedDecimal(v2AverageLlmRounds - 1),
    },
    {
      Métrica: "Alucinação de protocolo",
      "V1 Ingênua": "0",
      "V2 Produção": formatInteger(
        metricValue(v2, "hallucinatedTicketCount", hallucinatedTicketCount(v2)),
      ),
      Diferença: formatSignedInteger(
        metricValue(v2, "hallucinatedTicketCount", hallucinatedTicketCount(v2)),
      ),
    },
    {
      Métrica: "Vazamento fora de escopo",
      "V1 Ingênua": formatInteger(outOfScopeLeakCount(v1)),
      "V2 Produção": formatInteger(
        metricValue(v2, "outOfScopeLeakCount", outOfScopeLeakCount(v2)),
      ),
      Diferença: formatSignedInteger(
        metricValue(v2, "outOfScopeLeakCount", outOfScopeLeakCount(v2)) -
          outOfScopeLeakCount(v1),
      ),
    },
  ];

  console.table(rows);
}

try {
  main();
} catch (error: unknown) {
  console.error("Falha ao comparar as avaliações:", error);
  process.exitCode = 1;
}
