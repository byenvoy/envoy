import { NextRequest, NextResponse } from "next/server";
import { withAuth } from "@/lib/db/helpers";
import { db } from "@/lib/db";
import { autopilotTopics } from "@/lib/db/schema";
import { eq, and } from "drizzle-orm";
import { embedText } from "@/lib/rag/embeddings";
import { isCloud } from "@/lib/config";

export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const auth = await withAuth();
  if (!auth.success) return auth.response;
  const { orgId } = auth.context;

  const body = await request.json();
  const { name, description, mode, confidence_threshold, daily_send_limit } = body;

  if (mode && !["off", "shadow", "auto"].includes(mode)) {
    return NextResponse.json({ error: "Invalid mode" }, { status: 400 });
  }

  // On the hosted version we decide when a topic is ready (src/cli/autopilot.ts)
  if (mode === "auto" && isCloud()) {
    return NextResponse.json({ error: "Topics go live once calibration completes" }, { status: 403 });
  }

  const existing = await db
    .select({
      name: autopilotTopics.name,
      description: autopilotTopics.description,
      confidenceThreshold: autopilotTopics.confidenceThreshold,
      mode: autopilotTopics.mode,
    })
    .from(autopilotTopics)
    .where(and(eq(autopilotTopics.id, id), eq(autopilotTopics.orgId, orgId)))
    .then((r) => r[0]);

  if (!existing) {
    return NextResponse.json({ error: "Topic not found" }, { status: 404 });
  }

  const update: Record<string, unknown> = {};
  if (name !== undefined) update.name = name;
  if (description !== undefined) update.description = description;
  if (mode !== undefined) update.mode = mode;
  if (confidence_threshold !== undefined) update.confidenceThreshold = String(confidence_threshold);
  if (daily_send_limit !== undefined) update.dailySendLimit = daily_send_limit;

  // These decide which tickets match, so earlier results no longer apply
  const matchingChanged =
    (name !== undefined && name !== existing.name) ||
    (description !== undefined && description !== existing.description) ||
    (confidence_threshold !== undefined &&
      Number(confidence_threshold) !== Number(existing.confidenceThreshold));
  if (matchingChanged) {
    update.calibratingSince = new Date();
    if ((mode ?? existing.mode) === "auto") update.mode = "shadow";
  }

  // Re-embed if description changed
  if (description && description !== existing.description) {
    try {
      const embedding = await embedText(description);
      update.embedding = embedding;
    } catch (error) {
      console.error("Failed to re-embed topic description:", error);
    }
  }

  try {
    await db
      .update(autopilotTopics)
      .set(update)
      .where(and(eq(autopilotTopics.id, id), eq(autopilotTopics.orgId, orgId)));
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    return NextResponse.json({ error: message }, { status: 500 });
  }

  return NextResponse.json({ ok: true, mode: update.mode ?? existing.mode });
}

export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const auth = await withAuth();
  if (!auth.success) return auth.response;
  const { orgId } = auth.context;

  try {
    await db
      .delete(autopilotTopics)
      .where(and(eq(autopilotTopics.id, id), eq(autopilotTopics.orgId, orgId)));
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    return NextResponse.json({ error: message }, { status: 500 });
  }

  return NextResponse.json({ ok: true });
}
