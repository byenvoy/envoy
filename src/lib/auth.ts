import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { nextCookies } from "better-auth/next-js";
import { createAuthMiddleware } from "better-auth/api";
import { db } from "@/lib/db";
import { organizations, profiles, teamInvites } from "@/lib/db/schema";
import { and, eq, gt, isNull } from "drizzle-orm";
import { verifyEmail, resetPassword } from "@/lib/email/templates";
import { sendTransactionalEmail } from "@/lib/email/send-transactional";
import { getPostHogClient, isPostHogEnabled } from "@/lib/posthog-server";

// Stash companyName from the signup request so the databaseHooks user.create.after
// hook can access it (databaseHooks don't have access to the HTTP request body).
const pendingCompanyNames = new Map<string, string>();

/** Whether a signup's callback URL is a pending invite for this email address. */
async function isOpenInvite(callbackURL: unknown, email: string) {
  const prefix = "/api/invite/";
  if (typeof callbackURL !== "string" || !callbackURL.startsWith(prefix)) return false;

  const invite = await db
    .select({ email: teamInvites.email })
    .from(teamInvites)
    .where(
      and(
        eq(teamInvites.token, callbackURL.slice(prefix.length)),
        isNull(teamInvites.acceptedAt),
        gt(teamInvites.expiresAt, new Date())
      )
    )
    .then((r) => r[0]);
  return invite?.email.trim().toLowerCase() === email.toLowerCase();
}

export const auth = betterAuth({
  database: drizzleAdapter(db, {
    provider: "pg",
  }),
  emailAndPassword: {
    enabled: true,
    requireEmailVerification: true,
    revokeSessionsOnPasswordReset: true,
    sendResetPassword: async ({ user, url }) => {
      const { subject, html, text } = resetPassword({ url });
      await sendTransactionalEmail({ to: user.email, subject, html, text });
    },
  },
  emailVerification: {
    autoSignInAfterVerification: true,
    sendOnSignUp: true,
    sendVerificationEmail: async ({ user, url }) => {
      const { subject, html, text } = verifyEmail({ url });
      await sendTransactionalEmail({ to: user.email, subject, html, text });
    },
  },
  hooks: {
    before: createAuthMiddleware(async (ctx) => {
      if (ctx.path === "/sign-up/email") {
        const body = ctx.body as Record<string, unknown> | undefined;
        // Stash companyName so databaseHooks can access it
        if (body?.companyName && body?.email) {
          pendingCompanyNames.set(body.email as string, body.companyName as string);
        }
      }
    }),
  },
  databaseHooks: {
    user: {
      create: {
        after: async (user, ctx) => {
          // Skip org+profile creation for invite signups (handled by invite acceptance route).
          // They still verify their email: owners can copy invite links, so having
          // one doesn't prove the address is yours.
          const body = ctx?.body as Record<string, unknown> | undefined;
          if (await isOpenInvite(body?.callbackURL, user.email)) return;

          // Idempotency check
          const existing = await db
            .select({ id: profiles.id })
            .from(profiles)
            .where(eq(profiles.id, user.id))
            .then((r) => r[0]);
          if (existing) return;

          const companyName = pendingCompanyNames.get(user.email);
          pendingCompanyNames.delete(user.email);

          const [org] = await db
            .insert(organizations)
            .values({ name: companyName || "My Organization" })
            .returning({ id: organizations.id });

          await db.insert(profiles).values({
            id: user.id,
            orgId: org.id,
            fullName: user.name ?? "",
            role: "owner",
          });

          // Register the organization as a PostHog group
          if (isPostHogEnabled()) {
            getPostHogClient().groupIdentify({
              distinctId: user.id,
              groupType: "organization",
              groupKey: org.id,
              properties: {
                name: companyName || "My Organization",
              },
            });
          }
        },
      },
    },
  },
  rateLimit: {
    window: 60,
    max: 100,
    customRules: {
      "/sign-up/email": { window: 60, max: 3 },
      "/sign-in/email": { window: 10, max: 5 },
      "/forgot-password": { window: 60, max: 3 },
      "/reset-password": { window: 60, max: 5 },
      "/verify-email": { window: 60, max: 5 },
      "/get-session": false,
    },
  },
  plugins: [nextCookies()],
});
