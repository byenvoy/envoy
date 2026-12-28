import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { launchCrawlBrowser } from "@/lib/crawl/browser";
import { extractPages } from "@/lib/crawl/extract";
import { ShopifyClient } from "@/lib/integrations/shopify-client";
import { startEgressProxy } from "./egress-proxy";
import { assertPublicUrl, isPublicAddress, parseCrawlUrl } from "./public-address";
import { createGuardedFetch, publicFetch } from "./public-fetch";

// 127.0.0.2 stands in for a public website and 127.0.0.1 for an internal
// service, so allowed and refused traffic can both be tested offline.
const allowSite = (address: string) => address === "127.0.0.2";

let internal: http.Server;
let site: http.Server;
let internalUrl: string;
let internalPort: number;
let siteUrl: string;
let internalHits = 0;

const listen = (server: http.Server, host: string) =>
  new Promise<number>((resolve) =>
    server.listen(0, host, () => resolve((server.address() as AddressInfo).port))
  );

before(async () => {
  internal = http.createServer((_req, res) => {
    internalHits++;
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.end("SECRET");
  });
  internalPort = await listen(internal, "127.0.0.1");
  internalUrl = `http://127.0.0.1:${internalPort}/`;

  site = http.createServer((req, res) => {
    if (req.url === "/redirect") {
      res.writeHead(302, { Location: internalUrl }).end();
    } else if (req.url === "/redirect-name") {
      res.writeHead(302, { Location: `http://localhost:${internalPort}/` }).end();
    } else if (req.url === "/page") {
      res.setHeader("Content-Type", "text/html");
      res.end(`<p id="out">pending</p><iframe src="${internalUrl}"></iframe><script>
        Promise.allSettled([
          fetch("${internalUrl}").then(r => r.ok ? r.text() : "refused"),
          fetch("http://localhost:${internalPort}/").then(r => r.ok ? r.text() : "refused"),
          new Promise((ok, no) => { const w = new WebSocket("ws://127.0.0.1:${internalPort}/"); w.onopen = ok; w.onerror = no; }),
        ]).then(r => { document.getElementById("out").textContent = "done " + JSON.stringify(r); });
      </script>`);
    } else {
      res.end("hello");
    }
  });
  siteUrl = `http://127.0.0.2:${await listen(site, "127.0.0.2")}`;
});

after(() => {
  for (const server of [internal, site]) {
    server.closeAllConnections();
    server.close();
  }
});

test("classifies addresses", () => {
  for (const address of [
    "0.0.0.0", "10.1.2.3", "100.64.0.1", "127.0.0.1", "169.254.169.254",
    "172.16.0.1", "172.31.255.255", "192.0.0.1", "192.0.2.1", "192.88.99.1",
    "192.168.1.1", "198.18.0.1", "198.51.100.1", "203.0.113.1", "224.0.0.1",
    "255.255.255.255", "::", "::1", "::ffff:127.0.0.1", "::ffff:8.8.8.8",
    "64:ff9b::a00:1", "fc00::1", "fd12::1", "fe80::1", "ff02::1", "2001::1",
    "2001:db8::1", "2002:7f00:1::", "3fff::1", "not-an-ip", "",
  ]) {
    assert.equal(isPublicAddress(address), false, address);
  }
  for (const address of [
    "1.1.1.1", "8.8.8.8", "172.15.0.1", "172.32.0.1", "100.128.0.1",
    "2606:4700:4700::1111", "2a00:1450::1",
  ]) {
    assert.equal(isPublicAddress(address), true, address);
  }
});

test("rejects unsafe URLs", async () => {
  for (const url of [
    "file:///etc/passwd", "ftp://example.com", "javascript:alert(1)", "nope",
    "http://localhost", "http://LOCALHOST./", "http://a.localhost",
    "http://127.0.0.1", "http://2130706433", "http://0x7f.1", "http://0177.0.0.1",
    "http://[::1]", "http://[::ffff:127.0.0.1]", "http://169.254.169.254/latest",
    "https://user@10.0.0.1/",
  ]) {
    assert.equal(parseCrawlUrl(url), null, url);
    await assert.rejects(assertPublicUrl(url), /public website/, url);
  }
  for (const url of ["https://example.com/faq", "http://172.com", "https://10.example.com"]) {
    assert.ok(parseCrawlUrl(url), url);
  }
});

test("fetch refuses internal addresses, by IP and by name", async () => {
  internalHits = 0;
  await assert.rejects(publicFetch(internalUrl));
  await assert.rejects(publicFetch(`http://localhost:${internalPort}/`));
  assert.equal(internalHits, 0);
});

test("fetch works for allowed sites but not when they redirect inside", async () => {
  internalHits = 0;
  const guarded = createGuardedFetch(allowSite);
  assert.equal(await (await guarded(siteUrl)).text(), "hello");
  await assert.rejects(guarded(`${siteUrl}/redirect`));
  await assert.rejects(guarded(`${siteUrl}/redirect-name`));
  assert.equal(internalHits, 0);
});

test("Chrome loads allowed sites but can't reach internal services", { timeout: 60_000 }, async () => {
  internalHits = 0;
  const proxy = await startEgressProxy(allowSite);
  const browser = await launchCrawlBrowser(proxy.url);
  try {
    const page = await browser.newPage();
    await page.goto(`${siteUrl}/page`);
    await page.waitForFunction(
      () => document.getElementById("out")?.textContent?.startsWith("done")
    );
    const text = await page.evaluate(() => document.getElementById("out")!.textContent!);
    assert.ok(!text.includes("SECRET"), text);

    for (const url of [internalUrl, `http://localhost:${internalPort}/`, `${siteUrl}/redirect`]) {
      const response = await page.goto(url).catch(() => null);
      assert.ok(!response?.ok(), url);
    }
    await page.goto(`https://127.0.0.1:${internalPort}/`).then(
      () => assert.fail("https to an internal address should fail"),
      (err: Error) => assert.match(err.message, /TUNNEL/)
    );
    assert.equal(internalHits, 0);
  } finally {
    await browser.close();
    proxy.server.closeAllConnections();
    proxy.server.close();
  }
});

test("page extraction refuses internal URLs", { timeout: 60_000 }, async () => {
  internalHits = 0;
  const [page] = await extractPages([internalUrl]);
  assert.match(page.error ?? "", /public website/);
  assert.equal(page.markdown, null);
  assert.equal(internalHits, 0);
});

test("Shopify client only accepts myshopify.com domains", () => {
  for (const shop of ["127.0.0.1", "evil.com", "evil.com/x.myshopify.com", "a.myshopify.com.evil.com", "a.myshopify.com:80", "x@a.myshopify.com"]) {
    assert.throws(() => new ShopifyClient(shop, "t"), /Invalid shop domain/, shop);
  }
  assert.ok(new ShopifyClient("my-store.myshopify.com", "t"));
});
