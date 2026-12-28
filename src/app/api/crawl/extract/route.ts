import { NextResponse } from "next/server";
import { withAuth, enqueueCrawlJob } from "@/lib/db/helpers";
import { parseCrawlUrl } from "@/lib/net/public-address";

export async function POST(request: Request) {
  const auth = await withAuth();
  if (!auth.success) return auth.response;
  const { orgId } = auth.context;

  const body = await request.json();
  const urls = body.urls as string[];

  if (!urls || !Array.isArray(urls) || urls.length === 0) {
    return NextResponse.json(
      { error: "URLs array is required" },
      { status: 400 }
    );
  }

  // Drop anything that isn't a crawlable URL. Hostnames are resolved and
  // checked by the worker when it opens each page.
  const crawlable = urls.filter(
    (url) => typeof url === "string" && parseCrawlUrl(url)
  );
  if (crawlable.length === 0) {
    return NextResponse.json(
      { error: "No valid public URLs provided" },
      { status: 400 }
    );
  }

  const jobId = await enqueueCrawlJob(orgId, "initial", crawlable);

  return NextResponse.json({ jobId });
}
