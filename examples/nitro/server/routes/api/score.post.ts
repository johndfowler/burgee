import { defineEventHandler, readBody, setResponseHeader, setResponseStatus } from "h3";
import { ACTION_INPUT_ERRORS, ActionInputError, evaluateNitroAction } from "../../utils/score";

export default defineEventHandler(async (event) => {
  const body = await readBody(event).catch(() => null);
  try {
    return evaluateNitroAction(body);
  } catch (err) {
    if (err instanceof ActionInputError) {
      setResponseStatus(event, 400);
      return { error: ACTION_INPUT_ERRORS[err.code] };
    }
    /* Unexpected failure: generic body plus an opaque id; the real error stays in the server log. */
    const requestId = crypto.randomUUID();
    console.error("[burgee-example] POST /api/score failed", { requestId, error: err });
    setResponseStatus(event, 500);
    setResponseHeader(event, "x-request-id", requestId);
    return { error: "internal error", requestId };
  }
});
