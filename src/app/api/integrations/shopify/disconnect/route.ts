import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { integrations } from "@/lib/db/schema";
import { eq, and } from "drizzle-orm";
import { withAuth } from "@/lib/db/helpers";
import { decrypt } from "@/lib/email/encryption";
import { isValidShopDomain } from "@/lib/integrations/shopify-oauth-config";
import { captureEvent } from "@/lib/posthog-server";

async function revokeShopifyToken(shopDomain: string, accessToken: string) {
  try {
    await fetch(`https://${shopDomain}/admin/api/2025-01/access_tokens/current.json`, {
      method: "DELETE",
      headers: {
        "X-Shopify-Access-Token": accessToken,
        "Content-Type": "application/json",
      },
    });
  } catch (err) {
    console.error("Failed to revoke Shopify access token:", err);
  }
}

export async function POST() {
  const auth = await withAuth();
  if (!auth.success) return auth.response;
  const { orgId } = auth.context;

  const [existing] = await db
    .select()
    .from(integrations)
    .where(
      and(
        eq(integrations.orgId, orgId),
        eq(integrations.provider, "shopify")
      )
    )
    .limit(1);

  if (existing) {
    const accessToken = decrypt(existing.accessTokenEncrypted);
    const shopDomain = (existing.config as Record<string, unknown>)?.shop_domain as string;
    if (isValidShopDomain(shopDomain)) {
      await revokeShopifyToken(shopDomain, accessToken);
    }
  }

  await db
    .delete(integrations)
    .where(
      and(
        eq(integrations.orgId, orgId),
        eq(integrations.provider, "shopify")
      )
    );

  captureEvent(auth.context.userId, orgId, "shopify_disconnected");

  return NextResponse.json({ ok: true });
}
