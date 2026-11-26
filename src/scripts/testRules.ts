import {
  evaluateRefundEligibility,
  type RefundReason,
} from "../domain/refundRules";

const testCases: { orderId: string; reason: RefundReason }[] = [
  { orderId: "PED-101", reason: "DELAY" },
  { orderId: "PED-102", reason: "DELAY" },
  { orderId: "PED-103", reason: "DELAY" },
  { orderId: "PED-104", reason: "MISSING_ITEM" },
  { orderId: "PED-105", reason: "MISSING_ITEM" },
  { orderId: "PED-106", reason: "DELAY" },
  { orderId: "PED-107", reason: "DELAY" },
  { orderId: "PED-108", reason: "DELAY" },
  { orderId: "PED-999", reason: "DELAY" },
];

console.table(
  testCases.map(({ orderId, reason }) => {
    const result = evaluateRefundEligibility({ orderId, reason });
    return {
      pedido: orderId,
      motivoTestado: reason,
      decisao: result.decision,
      justificativa: result.reason,
    };
  }),
);
