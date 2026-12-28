import path from "node:path";
import { unescape } from "node:querystring";
import type { Request, Route } from "playwright-core";
import { setupName } from "./project.js";
import { withoutTokens } from "./report.js";
import { PIXEL } from "./runtime/values.js";
import type { Bundle } from "./types.js";

export const ORIGIN = "http://localhost";
/** What Chrome insists on; it recognizes pictures and fonts by itself. */
export const CONTENT_TYPES: Record<string, string> = {
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".json": "application/json",
  ".wasm": "application/wasm",
};
const EMPTY_IMAGE = Buffer.from(PIXEL.replace(/.*,/, ""), "base64");
/** A WAV file of 50 ms of silence, in place of videos and sounds that are not there. */
const SILENCE = Buffer.concat([
  Buffer.from("UklGRrQBAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YZABAAA=", "base64"),
  Buffer.alloc(400, 128),
]);
const plainAddress = (url: string) =>
  withoutTokens(url.replace(/[?#].*/s, "").replace(/^http:\/\/localhost(?=\/)/, ""));

const listed = (what: string, found: Set<string>) => {
  const names = [...found];
  const more = names.length > 3 ? ` and ${names.length - 3} more` : "";
  return names.length ? [`${what}: ${names.slice(0, 3).join(", ")}${more}.`] : [];
};

export class Network {
  readonly requests = new Set<string>();
  /** The same by what the page asked with, since a stub of `fetch` answers no other; and what else waits for a server. */
  private readonly asked = new Map<string, Set<string>>();
  /** All that got no answer or a made-up one, not only what the notes have room for. */
  readonly all = new Set<string>();
  readonly missing = new Set<string>();
  private isLoaded = false;

  constructor(private readonly bundle: Bundle) {}

  /** What to replace for data of one's own. */
  get stub(): string {
    return this.asked.has("fetch") ? "fetch" : ([...this.asked.keys()][0] ?? "fetch");
  }

  get gaps(): string[] {
    const setup = setupName(this.bundle);
    return [
      // Which one comes first differs from run to run.
      ...[...this.asked]
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .flatMap(([api, found]) => listed(`No network here. To measure with data, stub ${api} in ${setup} for`, found)),
      ...listed("Not in the project and no network here, so what these show or do is missing", this.missing),
    ];
  }

  private noteAsked(api: string, what: string): void {
    this.asked.set(api, (this.asked.get(api) ?? new Set()).add(what));
  }

  noteFrame(request: Request): void {
    this.note(request, plainAddress(request.url()));
  }

  noteSocket(url: string): void {
    this.all.add(`WebSocket ${plainAddress(url)}`);
    this.noteAsked("WebSocket", plainAddress(url));
  }

  private note(request: Request, shown: string): void {
    this.all.add(`${request.method()} ${plainAddress(request.url())}`);
    this.missing.add(shown);
  }

  async answer(route: Route): Promise<void> {
    const request = route.request();
    const { origin, host, pathname } = new URL(request.url());
    const isOwn = origin === ORIGIN;
    if (request.isNavigationRequest()) {
      // Any later one comes from a link, a new tab or an iframe: 204 keeps the page as it is.
      if (this.isLoaded) return route.fulfill({ status: 204 });
      this.isLoaded = true;
      const headers = { "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "credentialless" };
      return route.fulfill({ contentType: "text/html", body: this.bundle.html, headers });
    }
    const name = unescape(pathname);
    const asset = isOwn && (this.bundle.assets.get(name) ?? this.bundle.publicFile(name));
    if (asset) {
      const contentType = CONTENT_TYPES[path.extname(pathname)] ?? "application/octet-stream";
      // Without the header Chrome does not start a worker under the policy of the page.
      const headers = { "Cross-Origin-Embedder-Policy": "credentialless" };
      return route.fulfill({ contentType, body: Buffer.from(asset), headers });
    }
    const type = request.resourceType();
    const address = plainAddress(request.url());
    // Data requests stay open: the component shows its loading state instead of choking on a made-up answer.
    if (/^(fetch|xhr)$/.test(type)) {
      const asked = `${request.method()} ${address}`;
      for (const list of [this.requests, this.all]) list.add(asked);
      return this.noteAsked(type === "xhr" ? "XMLHttpRequest" : "fetch", asked);
    }
    if (type === "eventsource") {
      this.all.add(`GET ${address}`);
      this.noteAsked("EventSource", address);
    }
    if (/^(image|media|font|stylesheet|script|ping)$/.test(type)) this.note(request, isOwn ? address : host);
    if (type === "image") return route.fulfill({ contentType: "image/gif", body: EMPTY_IMAGE });
    if (type === "media") return route.fulfill({ contentType: "audio/wav", body: SILENCE });
    const headers = { "Access-Control-Allow-Origin": "*" };
    return route.fulfill({ status: 404, contentType: "application/json", body: "null", headers });
  }
}
