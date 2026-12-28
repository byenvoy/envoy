import puppeteer, { type Browser } from "puppeteer";
import { getEgressProxyUrl } from "@/lib/net/egress-proxy";

/**
 * Launch local Chrome for crawling. All traffic goes through the egress proxy,
 * so pages can't reach internal addresses. Always use this instead of calling
 * `puppeteer.launch` directly.
 */
export async function launchCrawlBrowser(proxyUrl?: string): Promise<Browser> {
  return puppeteer.launch({
    headless: "shell",
    executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || undefined,
    args: [
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--disable-gpu",
      "--disable-dev-shm-usage",
      "--disable-software-rasterizer",
      "--disable-blink-features=AutomationControlled",
      `--proxy-server=${proxyUrl ?? (await getEgressProxyUrl())}`,
      // Chrome skips the proxy for localhost unless told otherwise.
      "--proxy-bypass-list=<-loopback>",
      // WebRTC would otherwise send UDP around the proxy.
      "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
    ],
  });
}
