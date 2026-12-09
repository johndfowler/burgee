import { getBurgeeChatBot } from "@/lib/chat-bot";

export async function POST(
  request: Request,
  context: { params: Promise<{ platform: string }> },
): Promise<Response> {
  const { platform } = await context.params;
  const bot = getBurgeeChatBot();
  const handler = (bot.webhooks as Record<string, ((req: Request) => Promise<Response>) | undefined>)[platform];
  if (!handler) {
    return Response.json(
      { error: `Chat adapter "${platform}" is not active on this deployment.` },
      { status: 404 },
    );
  }
  return await handler(request);
}
