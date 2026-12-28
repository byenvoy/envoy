import { Agent, buildConnector, fetch as undiciFetch, type RequestInit } from "undici";
import {
  assertAllowedHost,
  guardedLookup,
  isPublicAddress,
  type AddressPolicy,
} from "./public-address";

/** `fetch` that can only connect to allowed addresses, including on redirects. */
export function createGuardedFetch(isAllowed: AddressPolicy = isPublicAddress) {
  const connect = buildConnector({ lookup: guardedLookup(isAllowed) });
  const dispatcher = new Agent({
    connect(options, callback) {
      try {
        assertAllowedHost(options.hostname, isAllowed);
      } catch (err) {
        return callback(err as Error, null);
      }
      connect(options, callback);
    },
  });

  return async (
    url: string,
    init: Omit<RequestInit, "dispatcher"> = {}
  ): Promise<Response> =>
    (await undiciFetch(url, { ...init, dispatcher })) as unknown as Response;
}

/** Use this instead of `fetch` for any URL that came from a user or a website. */
export const publicFetch = createGuardedFetch();
