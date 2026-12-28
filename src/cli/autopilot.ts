// See which autopilot topics are ready to go live, and activate them.
//
//   node autopilot.mjs                         list calibrating and live topics
//   node autopilot.mjs activate <topic id>     start sending replies unread
//   node autopilot.mjs pause <topic id>        send replies to a person again
//
// In development, use `npm run autopilot -- <arguments>`.

import { createInterface } from "node:readline/promises";
import { and, asc, eq, ne } from "drizzle-orm";
import { client, db } from "@/lib/db";
import { autopilotTopics, organizations, profiles, user } from "@/lib/db/schema";
import { activateTopic, getReadiness, type Readiness } from "@/lib/autopilot/readiness";
import { sendTransactionalEmail } from "@/lib/email/send-transactional";
import { topicLive } from "@/lib/email/templates";

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

async function loadTopics() {
  const rows = await db
    .select({ topic: autopilotTopics, orgName: organizations.name })
    .from(autopilotTopics)
    .innerJoin(organizations, eq(autopilotTopics.orgId, organizations.id))
    .where(ne(autopilotTopics.mode, "off"))
    .orderBy(asc(organizations.name), asc(autopilotTopics.name));
  const readiness = await getReadiness();
  return rows.map((row) => ({ ...row, readiness: readiness.get(row.topic.id)! }));
}

type LoadedTopic = Awaited<ReturnType<typeof loadTopics>>[number];

function describe({ topic, orgName, readiness: r }: LoadedTopic): string {
  const status = topic.mode === "auto" ? "LIVE" : r.ready ? "READY" : "NOT READY";
  const lines = [
    `${orgName} / ${topic.name}: ${status}`,
    `  id: ${topic.id}`,
    `  since ${topic.calibratingSince.toISOString().slice(0, 10)}: ${r.matched} tickets matched, ${r.wouldSend} passed every check`,
    `  reviewed: ${reviewSummary(r)}`,
  ];
  if (topic.mode === "shadow" && !r.ready) lines.push(`  still needs: ${r.missing.join("; ")}`);
  return lines.join("\n");
}

function reviewSummary(r: Readiness): string {
  const edits = r.edited ? ` (${r.avgWordsEdited.toFixed(1)} words on average)` : "";
  return `${r.reviewed}, of which ${r.unchanged} sent unchanged, ${r.edited} edited${edits}, ${r.discarded} thrown away`;
}

async function activate(row: LoadedTopic): Promise<void> {
  const { topic, orgName, readiness } = row;
  console.log(describe(row));
  if (topic.mode === "auto") return;

  // Overriding the rules should take more than a reflexive "yes"
  const answer = readiness.ready ? "yes" : topic.name;
  console.log(
    `\n${orgName}'s customers will get up to ${topic.dailySendLimit} replies a day on this topic that nobody has read.` +
      (readiness.ready ? "" : " This topic is NOT READY.")
  );
  const input = createInterface({ input: process.stdin, output: process.stdout });
  const typed = await Promise.race([
    input.question(`Type "${answer}" to activate it: `),
    // Ctrl-D or a dropped connection, which would otherwise wait forever
    new Promise<string>((resolve) => input.once("close", () => resolve(""))),
  ]);
  input.close();
  if (typed.trim() !== answer) {
    console.log("Nothing changed.");
    return;
  }

  if (!(await activateTopic(topic.id))) {
    console.log("Nothing changed: the topic stopped calibrating in the meantime.");
    return;
  }
  console.log(`"${topic.name}" is live.`);

  const owners = await db
    .select({ email: user.email })
    .from(profiles)
    .innerJoin(user, eq(profiles.id, user.id))
    .where(and(eq(profiles.orgId, topic.orgId), eq(profiles.role, "owner")));
  const message = topicLive({
    topicName: topic.name,
    dailyLimit: topic.dailySendLimit,
    url: `${process.env.NEXT_PUBLIC_APP_URL ?? ""}/autopilot`,
  });
  for (const { email } of owners) {
    const { error } = await sendTransactionalEmail({ to: email, ...message });
    console.log(error ? `Could not email ${email}: ${error}` : `Emailed ${email}.`);
  }
}

async function pause({ topic }: LoadedTopic): Promise<void> {
  await db
    .update(autopilotTopics)
    .set({ mode: "shadow" })
    .where(and(eq(autopilotTopics.id, topic.id), eq(autopilotTopics.mode, "auto")));
  console.log(`"${topic.name}" is calibrating. Its replies wait for a person.`);
}

async function main([command, id]: string[]): Promise<void> {
  const topics = await loadTopics();
  if (!command) {
    console.log(topics.length ? topics.map(describe).join("\n\n") : "No topics are switched on.");
    return;
  }
  if ((command !== "activate" && command !== "pause") || !UUID.test(id ?? "")) {
    throw new Error("Usage: autopilot [activate <topic id> | pause <topic id>]");
  }
  const row = topics.find((t) => t.topic.id === id.toLowerCase());
  if (!row) throw new Error("No topic with that ID is switched on.");
  await (command === "activate" ? activate(row) : pause(row));
}

main(process.argv.slice(2))
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => client.end());
