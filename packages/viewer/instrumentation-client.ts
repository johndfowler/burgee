import { initBotId } from "botid/client/core";

initBotId({
  protect: [
    { path: "/api/explain", method: "POST" },
    { path: "/api/sandbox/run", method: "POST" },
  ],
});
