import { json, type RequestHandler } from "@sveltejs/kit";
import { evaluateSvelteKitAction } from "../../../lib/score";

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
    return json(
      { error: err instanceof Error ? err.message : "Invalid action payload." },
      { status: 400 },
    );
  }
};
