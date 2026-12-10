import { json, type RequestHandler } from "@sveltejs/kit";
import { ACTION_INPUT_ERRORS, ActionInputError, evaluateSvelteKitAction } from "../../../lib/score";

export const POST: RequestHandler = async ({ request }) => {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid JSON body." }, { status: 400 });
  }

  try {
    return json(evaluateSvelteKitAction(body));
  } catch (err) {
    if (err instanceof ActionInputError) {
      return json({ error: ACTION_INPUT_ERRORS[err.code] }, { status: 400 });
    }
    /* Unexpected failure: generic body plus an opaque id; the real error stays in the server log. */
    const requestId = crypto.randomUUID();
    console.error("[burgee-example] POST /api/score failed", { requestId, error: err });
    return json({ error: "internal error", requestId }, { status: 500, headers: { "x-request-id": requestId } });
  }
};
