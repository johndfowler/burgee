import { Actions, Button, Card, CardText, Chat, type Adapter } from "chat";
import { createSlackAdapter, type SlackAdapter } from "@chat-adapter/slack";
import { createMemoryState } from "@chat-adapter/state-memory";
import { createWebAdapter } from "@chat-adapter/web";
import {
  listTier2Approvals,
  resolveTier2Approval,
  type PendingApprovalRecord,
} from "./approval-store";

type CreatedBot = {
  chat: Chat<Record<string, Adapter>>;
  slack?: SlackAdapter;
};

const globalChat = globalThis as typeof globalThis & {
  __burgeeChatHolder?: CreatedBot;
};

function createBurgeeChatBot(): CreatedBot {
  const web = createWebAdapter({
    userName: "burgee",
    getUser: (request: Request) => {
      const id = request.headers.get("x-burgee-reviewer") || "reviewer-web";
      return { id: id.slice(0, 64), name: "Reviewer" };
    },
  });

  const slack =
    process.env.SLACK_BOT_TOKEN && process.env.SLACK_SIGNING_SECRET
      ? createSlackAdapter({
          botToken: process.env.SLACK_BOT_TOKEN,
          signingSecret: process.env.SLACK_SIGNING_SECRET,
        })
      : undefined;

  const adapters: Record<string, Adapter> = { web };
  if (slack) {
    adapters.slack = slack;
  }

  const chat = new Chat<Record<string, Adapter>>({
    userName: "burgee",
    adapters,
    state: createMemoryState(),
  });

  const handleReviewerText = async (
    text: string,
    responder: string,
    reply: (msg: string) => Promise<unknown>,
  ) => {
    const trimmed = text.trim();
    const parts = trimmed.split(/\s+/);
    const cmd = (parts[0] ?? "").toLowerCase();
    const token = parts[1];

    if (cmd === "pending" || cmd === "list" || cmd === "status") {
      const pending = listTier2Approvals().filter((r) => r.status === "pending");
      if (pending.length === 0) {
        await reply("No pending Tier 2 approvals right now.");
        return;
      }
      await reply(
        pending
          .map(
            (r) =>
              `- \`${r.hookToken}\` — tool \`${r.tool}\` (${r.kind}), signals: ${r.signals.join(", ") || "none"}, cost ${r.cost}`,
          )
          .join("\n"),
      );
      return;
    }

    if (token && (cmd === "approve" || cmd === "allow" || cmd === "reject")) {
      const outcome = cmd === "reject" ? "reject" : "allow_once";
      const res = await resolveTier2Approval({ hookToken: token, outcome, responder });
      await reply(
        `Resolved \`${token}\` -> **${res.outcome.outcome}**${res.outcome.downgraded ? " (downgraded from allow_always)" : ""}.`,
      );
      return;
    }

    await reply(
      "burgee Tier-2 reviewer ready. Send `pending` to list open requests, `approve <hookToken>`, or `reject <hookToken>`. Models never decide tiers.",
    );
  };

  chat.onDirectMessage(async (thread, message) => {
    await handleReviewerText(message.text, message.author.userId, (msg) => thread.post(msg));
  });

  chat.onNewMention(async (thread, message) => {
    await handleReviewerText(message.text, message.author.userId, (msg) => thread.post(msg));
  });

  chat.onAction(["burgee_approve_once", "burgee_approve_always", "burgee_reject"], async (event) => {
    const hookToken = event.value;
    if (!hookToken) return;
    const outcome =
      event.actionId === "burgee_reject"
        ? "reject"
        : event.actionId === "burgee_approve_always"
          ? "allow_always"
          : "allow_once";
    const res = await resolveTier2Approval({
      hookToken,
      outcome,
      responder: event.user.userId,
    });
    if (event.thread) {
      await event.thread.post(
        `Decision recorded for \`${hookToken}\`: **${res.outcome.outcome}**${res.outcome.downgraded ? " (downgraded to allow once by policy flag)" : ""}.`,
      );
    }
  });

  return { chat, slack };
}

function getHolder(): CreatedBot {
  if (!globalChat.__burgeeChatHolder) {
    globalChat.__burgeeChatHolder = createBurgeeChatBot();
  }
  return globalChat.__burgeeChatHolder;
}

export function getBurgeeChatBot(): Chat<Record<string, Adapter>> {
  return getHolder().chat;
}

export function buildTier2ApprovalCard(record: PendingApprovalRecord) {
  return Card({
    title: `Tier 2 approval required: ${record.tool}`,
    children: [
      CardText(`Session ${record.sessionId} · Signals: ${record.signals.join(", ") || "none"} · Cost ${record.cost}`),
      Actions([
        Button({ id: "burgee_approve_once", label: "Allow once", style: "primary", value: record.hookToken }),
        Button({ id: "burgee_approve_always", label: "Allow session", style: "default", value: record.hookToken }),
        Button({ id: "burgee_reject", label: "Reject", style: "danger", value: record.hookToken }),
      ]),
    ],
  });
}

export async function sendApprovalCardIfConfigured(record: PendingApprovalRecord): Promise<void> {
  const slackChannel = process.env.SLACK_APPROVAL_CHANNEL_ID;
  if (!slackChannel) return;
  const { slack } = getHolder();
  if (!slack) return;
  try {
    await slack.postChannelMessage(slackChannel, buildTier2ApprovalCard(record));
  } catch {
    /* Slack notification never blocks durable Workflow approval creation. */
  }
}
