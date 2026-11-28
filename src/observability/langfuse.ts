import { LangfuseSpanProcessor } from "@langfuse/otel";
import { NodeSDK } from "@opentelemetry/sdk-node";

let sdk: NodeSDK | null = null;
let shutdownPromise: Promise<void> | null = null;

export function initLangfuse(): void {
  if (sdk || shutdownPromise) {
    return;
  }

  const publicKey = process.env.LANGFUSE_PUBLIC_KEY;
  const secretKey = process.env.LANGFUSE_SECRET_KEY;
  if (!publicKey || !secretKey) {
    return;
  }

  sdk = new NodeSDK({
    spanProcessors: [
      new LangfuseSpanProcessor({
        publicKey,
        secretKey,
        baseUrl: process.env.LANGFUSE_BASE_URL,
      }),
    ],
  });
  sdk.start();
}

export async function flushLangfuse(): Promise<void> {
  if (!sdk) {
    return;
  }

  shutdownPromise ??= sdk.shutdown();
  await shutdownPromise;
}
