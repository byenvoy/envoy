import { NextResponse } from "next/server";
import OpenAI from "openai";
import { withAuth } from "@/lib/db/helpers";
import { getOrgApiKey } from "@/lib/api-keys";
import { BASETEN_URL, getModelConfig, SUPPORTED_MODELS } from "@/lib/llm/models";
import { requireOwner } from "@/lib/permissions";

/** Models on Baseten beyond the recommended ones, listed with the org's own key. */
export async function GET() {
  const auth = await withAuth();
  if (!auth.success) return auth.response;
  const { orgId, role } = auth.context;

  const denied = requireOwner(role);
  if (denied) return denied;

  const apiKey = await getOrgApiKey(orgId, "BASETEN_API_KEY", { allowEnvFallback: false });
  if (!apiKey) return NextResponse.json({ models: [] });

  try {
    const client = new OpenAI({ apiKey, baseURL: BASETEN_URL, timeout: 10_000, maxRetries: 1 });
    const { data } = await client.models.list();
    const models = data
      .map((m) => m.id)
      .filter(
        (id) =>
          !Object.hasOwn(SUPPORTED_MODELS, id) &&
          getModelConfig(id) !== null &&
          // These answer fixed questions and can't write replies
          !id.startsWith("decision-models/")
      )
      .sort((a, b) => a.localeCompare(b));
    return NextResponse.json({ models });
  } catch (error) {
    console.error("Failed to list Baseten models:", error);
    return NextResponse.json({ error: "Couldn't load models from Baseten" }, { status: 502 });
  }
}
