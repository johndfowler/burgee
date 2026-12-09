import { defineEventHandler, readBody, setResponseStatus } from "h3";
import { evaluateNitroAction } from "../../utils/score";

export default defineEventHandler(async (event) => {
  const body = await readBody(event).catch(() => null);
  try {
    return evaluateNitroAction(body);
  } catch (err) {
    setResponseStatus(event, 400);
    return { error: err instanceof Error ? err.message : "Invalid action payload." };
  }
});
