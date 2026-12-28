import { NextRequest, NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { withAuth } from "@/lib/db/helpers";
import { db } from "@/lib/db";
import { autopilotTopics, organizations } from "@/lib/db/schema";
import { createLLM, UnusableResponseError } from "@/lib/llm/client";
import { classifyLLMError } from "@/lib/llm/errors";
import { DEFAULT_MODEL, getModelConfig, SUPPORTED_MODELS } from "@/lib/llm/models";
import { requireOwner } from "@/lib/permissions";

export async function POST(request: NextRequest) {
  const auth = await withAuth();
  if (!auth.success) return auth.response;
  const { orgId, role, userId } = auth.context;

  const denied = requireOwner(role);
  if (denied) return denied;

  const { model } = await request.json();
  if (typeof model !== "string" || !getModelConfig(model)) {
    return NextResponse.json({ error: "Invalid model" }, { status: 400 });
  }

  // We haven't tried models outside the recommended list, so check this one
  // can do the job before relying on it
  if (!Object.hasOwn(SUPPORTED_MODELS, model)) {
    const problem = await tryModel(model, orgId, userId);
    if (problem) return NextResponse.json({ error: problem }, { status: 400 });
  }

  try {
    const pausedTopics = await db.transaction(async (tx) => {
      const [org] = await tx
        .select({ preferredModel: organizations.preferredModel })
        .from(organizations)
        .where(eq(organizations.id, orgId))
        .for("update");
      if ((org?.preferredModel ?? DEFAULT_MODEL) === model) {
        // Same model, but record the choice if it was only the default
        await tx
          .update(organizations)
          .set({ preferredModel: model })
          .where(eq(organizations.id, orgId));
        return 0;
      }

      await tx
        .update(organizations)
        .set({ preferredModel: model })
        .where(eq(organizations.id, orgId));

      // Confidence scores differ between models, so results from the old one
      // don't show that this one is safe to send unread
      await tx
        .update(autopilotTopics)
        .set({ calibratingSince: new Date() })
        .where(eq(autopilotTopics.orgId, orgId));
      const paused = await tx
        .update(autopilotTopics)
        .set({ mode: "shadow" })
        .where(and(eq(autopilotTopics.orgId, orgId), eq(autopilotTopics.mode, "auto")))
        .returning({ id: autopilotTopics.id });
      return paused.length;
    });
    return NextResponse.json({ ok: true, paused_topics: pausedTopics });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

/** Returns what went wrong, or null if the model works. */
async function tryModel(model: string, orgId: string, userId: string): Promise<string | null> {
  try {
    const llm = await createLLM(model, { orgId, userId });
    await llm.json(
      {
        callType: "classification",
        system: 'Reply with a JSON object: {"ready": true}',
        user: "Are you ready?",
      },
      z.object({ ready: z.boolean() })
    );
    return null;
  } catch (error) {
    console.error(`Model check failed for ${model}:`, error);
    if (error instanceof UnusableResponseError) {
      return "That model can't return the structured answers Envoy needs. Choose another.";
    }
    const { type, message } = classifyLLMError(error);
    return type === "transient" ? "We couldn't reach that model. Try again or choose another." : message;
  }
}
