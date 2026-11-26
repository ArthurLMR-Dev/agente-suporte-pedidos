import "dotenv/config";
import OpenAI from "openai";

const client = new OpenAI({
  baseURL: "https://openrouter.ai/api/v1",
  apiKey: process.env.OPENROUTER_API_KEY,
});

async function main() {
  const apiKey = process.env.OPENROUTER_API_KEY;
  const model = process.env.OPENROUTER_MODEL;

  if (!apiKey || !model) {
    console.error("Verifique se OPENROUTER_API_KEY e OPENROUTER_MODEL estão preenchidos no .env");
    return;
  }

  console.log(`Testando modelo: ${model}...`);

  const res = await client.chat.completions.create({
    model,
    messages: [{ role: "user", content: "Responda apenas: API conectada!" }],
  });

  console.log("SUCESSO:", res.choices[0]?.message?.content);
  console.log("Tokens:", res.usage);
}

main().catch((err) => {
  console.error("ERRO:", err.status ?? "", err.message);
});