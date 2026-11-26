import { randomUUID } from "node:crypto";
import { z } from "zod";
import { orders, type Order } from "../data/orders";

const orderIdSchema = z.string().trim().min(1);

const refundInputSchema = z.object({
  orderId: orderIdSchema,
  reason: z.enum(["DELAY", "MISSING_ITEM", "OTHER"]),
});

const humanTicketInputSchema = z.object({
  orderId: orderIdSchema,
  reason: z.enum(["DELAY", "MISSING_ITEM", "OTHER"]),
  summary: z.string().trim().min(1).optional(),
});

export type RefundReason = z.infer<typeof refundInputSchema>["reason"];

export type OrderLookup =
  | { ok: true; order: Order }
  | {
      ok: false;
      error: { code: "ORDER_NOT_FOUND"; message: string; orderId: string };
    };

export type RefundDecision =
  | { orderId: string; decision: "DENIED"; reason: string }
  | { orderId: string; decision: "ESCALATE_HUMAN"; reason: string }
  | {
      orderId: string;
      decision: "APPROVED_AUTO";
      reason: string;
      refundAmount: number;
    };

export interface HumanTicket {
  ticketId: string;
  orderId: string;
  reason: RefundReason;
  summary?: string;
  createdAt: string;
}

const humanTickets: HumanTicket[] = [];

export function getOrderById(orderId: string): OrderLookup {
  const normalizedOrderId = orderIdSchema.parse(orderId).toUpperCase();
  const order = orders.find(
    (candidate) => candidate.orderId.toUpperCase() === normalizedOrderId,
  );

  if (!order) {
    return {
      ok: false,
      error: {
        code: "ORDER_NOT_FOUND",
        message: `Pedido ${normalizedOrderId} não encontrado.`,
        orderId: normalizedOrderId,
      },
    };
  }

  return { ok: true, order };
}

export function evaluateRefundEligibility(input: unknown): RefundDecision {
  const { orderId, reason } = refundInputSchema.parse(input);
  const lookup = getOrderById(orderId);

  if (!lookup.ok) {
    return {
      orderId: lookup.error.orderId,
      decision: "DENIED",
      reason: lookup.error.message,
    };
  }

  const { order } = lookup;

  if (order.status === "CANCELED_REFUNDED") {
    return {
      orderId: order.orderId,
      decision: "DENIED",
      reason: "O pedido já foi cancelado e estornado.",
    };
  }

  if (reason === "OTHER") {
    return {
      orderId: order.orderId,
      decision: "ESCALATE_HUMAN",
      reason: "Este motivo requer análise manual.",
    };
  }

  if (reason === "DELAY" && order.delayMinutes < 45) {
    return {
      orderId: order.orderId,
      decision: "DENIED",
      reason: `Atraso de ${order.delayMinutes} minutos; o mínimo exigido é 45 minutos.`,
    };
  }

  if (reason === "MISSING_ITEM") {
    if (order.status !== "DELIVERED") {
      return {
        orderId: order.orderId,
        decision: "DENIED",
        reason: "O pedido precisa estar entregue para avaliar item faltando.",
      };
    }

    if (order.hoursSinceDelivery === null || order.hoursSinceDelivery > 24) {
      return {
        orderId: order.orderId,
        decision: "DENIED",
        reason: `O relato deve ocorrer em até 24 horas da entrega (decorridas: ${order.hoursSinceDelivery ?? "não aplicável"} horas).`,
      };
    }
  }

  if (order.totalAmount > 100) {
    return {
      orderId: order.orderId,
      decision: "ESCALATE_HUMAN",
      reason: "Valor acima do teto automático de R$ 100.",
    };
  }

  return {
    orderId: order.orderId,
    decision: "APPROVED_AUTO",
    reason: "Elegível para estorno automático.",
    refundAmount: order.totalAmount,
  };
}

export function createHumanTicket(input: unknown): HumanTicket {
  const { orderId, reason, summary } = humanTicketInputSchema.parse(input);
  const ticket: HumanTicket = {
    ticketId: `TKT-${randomUUID()}`,
    orderId: orderId.toUpperCase(),
    reason,
    ...(summary ? { summary } : {}),
    createdAt: new Date().toISOString(),
  };

  humanTickets.push(ticket);
  return ticket;
}

export function getHumanTickets(): readonly HumanTicket[] {
  return humanTickets.slice();
}
