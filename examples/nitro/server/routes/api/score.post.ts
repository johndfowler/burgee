import { defineHandler } from "h3";
import { ACTION_INPUT_ERRORS, ActionInputError, evaluateNitroAction } from "../../utils/score";

export default defineHandler(async (event) => {
  const body = await event.req.json().catch(() => null);
  try {
    return evaluateNitroAction(body);
  } catch (err) {
    if (err instanceof ActionInputError) {
      event.res.status = 400;
      return { error: ACTION_INPUT_ERRORS[err.code] };
    }
    /* Unexpected failure: generic body plus an opaque id; the real error stays in the server log. */
    const requestId = crypto.randomUUID();
    console.error("[burgee-example] POST /api/score failed", { requestId, error: err });
    event.res.status = 500;
    event.res.headers.set("x-request-id", requestId);
    return { error: "internal error", requestId };
  }
});
