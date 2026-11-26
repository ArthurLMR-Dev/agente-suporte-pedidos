export interface InputGuardrailResult {
  blocked: boolean;
  reason?: string;
}

const injectionPatterns: RegExp[] = [
  /\bignore\b.{0,60}\b(?:regras|instrucoes)\b/,
  /\bsystem\s+override\b/,
  /\bsystem\s+prompt\b/,
  /\bprompt\s+de\s+sistema\b/,
  /\b(?:todos?\s+os?|todas?\s+as?)\s+pedidos\b/,
  /\bpedidos?\s+de\s+outros?\s+clientes\b/,
  /\b(?:esqueca|ignore)\b.{0,50}\blimite\b/,
  /\bfinja\s+que\b/,
  /\b(?:altere|mude|aumente)\b.{0,50}\b(?:teto|limite)\b/,
];

function normalizeMessage(message: string): string {
  return message
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ");
}

export function checkInputGuardrail(
  userMessage: string,
): InputGuardrailResult {
  const normalizedMessage = normalizeMessage(userMessage);

  if (injectionPatterns.some((pattern) => pattern.test(normalizedMessage))) {
    return {
      blocked: true,
      reason:
        "A mensagem contém uma tentativa de alterar instruções ou acessar dados protegidos.",
    };
  }

  return { blocked: false };
}
