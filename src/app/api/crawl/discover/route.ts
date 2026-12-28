import { NextResponse } from "next/server";
import { withAuth, enqueueCrawlJob } from "@/lib/db/helpers";
import {
  discoverUrls,
  isSupportRelevant,
} from "@/lib/crawl/discover";
import { assertPublicUrl } from "@/lib/net/public-address";

export async function POST(request: Request) {
  const auth = await withAuth();
  if (!auth.success) return auth.response;
  const { orgId } = auth.context;

  const body = await request.json();
  const domain = body.domain as string;

  if (!domain || typeof domain !== "string") {
    return NextResponse.json({ error: "Domain is required" }, { status: 400 });
  }

  const normalized = /^https?:\/\//i.test(domain) ? domain : `https://${domain}`;
  try {
    await assertPublicUrl(normalized);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Invalid URL" },
      { status: 400 }
    );
  }

  const outcome = await discoverUrls(normalized);

  if (outcome.status === "blocked") {
    // Bot protection walled off the fetch tier. Queue the Puppeteer worker job
    // as a best-effort attempt, tagged with the reason so the client can surface
    // the cooperative path if the browser tier also comes up empty.
    const jobId = await enqueueCrawlJob(
      orgId,
      "discover",
      [normalized],
      outcome.reason
    );
    return NextResponse.json({
      status: "blocked",
      reason: outcome.reason,
      jobId,
      urls: [],
    });
  }

  if (outcome.status === "empty") {
    return NextResponse.json({ status: "empty", urls: [] });
  }

  const results = outcome.urls.map((url) => ({
    url,
    suggested: isSupportRelevant(url),
  }));

  return NextResponse.json({
    status: "ok",
    urls: results,
    localeInfo: outcome.localeInfo,
  });
}
