import { evaluateNuxtAction } from "../utils/score";

export default defineEventHandler(async (event) => {
  const body = await readBody(event).catch(() => null);
  try {
    return evaluateNuxtAction(body);
  } catch (err) {
    setResponseStatus(event, 400);
    return { error: err instanceof Error ? err.message : "Invalid action payload." };
  }
});
