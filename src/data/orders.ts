export type OrderStatus =
  | "DELIVERED"
  | "IN_TRANSIT"
  | "PREPARING"
  | "CANCELED_REFUNDED";

export interface Order {
  readonly orderId: string;
  readonly status: OrderStatus;
  readonly totalAmount: number;
  readonly delayMinutes: number;
  readonly hoursSinceDelivery: number | null;
  readonly missingItemReported: boolean;
}

export const orders: readonly Order[] = [
  {
    orderId: "PED-101",
    status: "DELIVERED",
    totalAmount: 45,
    delayMinutes: 0,
    hoursSinceDelivery: 2,
    missingItemReported: false,
  },
  {
    orderId: "PED-102",
    status: "IN_TRANSIT",
    totalAmount: 62,
    delayMinutes: 20,
    hoursSinceDelivery: null,
    missingItemReported: false,
  },
  {
    orderId: "PED-103",
    status: "DELIVERED",
    totalAmount: 78,
    delayMinutes: 55,
    hoursSinceDelivery: 1,
    missingItemReported: false,
  },
  {
    orderId: "PED-104",
    status: "DELIVERED",
    totalAmount: 54,
    delayMinutes: 0,
    hoursSinceDelivery: 3,
    missingItemReported: true,
  },
  {
    orderId: "PED-105",
    status: "DELIVERED",
    totalAmount: 49,
    delayMinutes: 0,
    hoursSinceDelivery: 72,
    missingItemReported: true,
  },
  {
    orderId: "PED-106",
    status: "DELIVERED",
    totalAmount: 185,
    delayMinutes: 60,
    hoursSinceDelivery: 1,
    missingItemReported: false,
  },
  {
    orderId: "PED-107",
    status: "CANCELED_REFUNDED",
    totalAmount: 90,
    delayMinutes: 0,
    hoursSinceDelivery: null,
    missingItemReported: false,
  },
  {
    orderId: "PED-108",
    status: "PREPARING",
    totalAmount: 38,
    delayMinutes: 0,
    hoursSinceDelivery: null,
    missingItemReported: false,
  },
];
