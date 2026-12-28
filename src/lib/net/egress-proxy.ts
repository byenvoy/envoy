import http from "node:http";
import net, { type AddressInfo } from "node:net";
import {
  assertAllowedHost,
  guardedLookup,
  isPublicAddress,
  type AddressPolicy,
} from "./public-address";

/**
 * A loopback-only forward proxy that refuses disallowed addresses. Chrome
 * resolves names and follows redirects itself, so sending all of its traffic
 * through here is what stops a page (or its scripts) reaching internal services.
 */
export async function startEgressProxy(
  isAllowed: AddressPolicy = isPublicAddress
): Promise<{ url: string; server: http.Server }> {
  const lookup = guardedLookup(isAllowed);

  // Plain http:// requests arrive with an absolute URL.
  const server = http.createServer((req, res) => {
    const refuse = () => {
      if (res.headersSent) return void res.destroy();
      res.writeHead(502).end();
    };

    let target: URL;
    try {
      target = new URL(req.url ?? "");
      if (target.protocol !== "http:") return refuse();
      assertAllowedHost(target.hostname, isAllowed);
    } catch {
      return refuse();
    }

    const headers = { ...req.headers };
    delete headers["proxy-connection"];
    delete headers["proxy-authorization"];

    const upstream = http.request(
      target,
      { method: req.method, headers, lookup, agent: false },
      (upstreamRes) => {
        res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);
        upstreamRes.on("error", () => res.destroy());
        upstreamRes.pipe(res);
      }
    );
    upstream.on("error", refuse);
    res.on("close", () => upstream.destroy());
    req.pipe(upstream);
  });

  // https:// and WebSocket connections arrive as CONNECT host:port.
  server.on("connect", (req, clientSocket, head) => {
    clientSocket.on("error", () => clientSocket.destroy());

    let host: string;
    let port: number;
    try {
      const target = new URL(`http://${req.url}`);
      host = target.hostname.replace(/^\[|\]$/g, "");
      port = Number(target.port || 80);
      assertAllowedHost(host, isAllowed);
    } catch {
      clientSocket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
      return;
    }

    let connected = false;
    const upstream = net.connect({ host, port, lookup }, () => {
      connected = true;
      clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      upstream.write(head);
      upstream.pipe(clientSocket);
      clientSocket.pipe(upstream);
    });
    upstream.on("error", () => {
      if (connected) clientSocket.destroy();
      else clientSocket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
    });
    upstream.on("close", () => clientSocket.destroy());
    clientSocket.on("close", () => upstream.destroy());
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  server.unref(); // never keep the process alive

  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, server };
}

let shared: Promise<string> | null = null;

/** URL of the process-wide proxy, started on first use. */
export function getEgressProxyUrl(): Promise<string> {
  shared ??= startEgressProxy().then(
    (proxy) => proxy.url,
    (err) => {
      shared = null;
      throw err;
    }
  );
  return shared;
}
