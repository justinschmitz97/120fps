import { readFileSync } from "node:fs";
import path from "node:path";
import { unescape } from "node:querystring";
import type { Request, Route } from "playwright-core";
import { isFile } from "./files.js";
import { setupName } from "./project.js";
import { PIXEL } from "./runtime/values.js";
import type { Bundle } from "./types.js";

export const ORIGIN = "http://localhost";
/** What Chrome insists on; it recognizes pictures and fonts by itself. */
const CONTENT_TYPES: Record<string, string> = {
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
/** A part of a path that no person would write. */
const SECRET = /(?<=\/)(?=[^/]*\d)(?=[^/]*[a-z])(?![^/]*\.[a-z]\w{1,4}(\/|$))[^/]{20,}/gi;
const plainAddress = (url: string) =>
  url
    .replace(/[?#].*/s, "")
    .replace(/^http:\/\/localhost(?=\/)/, "")
    .replace(SECRET, "…");

const listed = (what: string, found: Set<string>) => {
  const names = [...found];
  const more = names.length > 3 ? ` and ${names.length - 3} more` : "";
  return names.length ? [`${what}: ${names.slice(0, 3).join(", ")}${more}.`] : [];
};

/** Answers with the files of the bundle and notes everything else a page asks for. */
export class Network {
  readonly requests = new Set<string>();
  /** Everything else that is not part of the project. */
  readonly missing = new Set<string>();
  private isLoaded = false;

  constructor(private readonly bundle: Bundle) {}

  /** What the component asked for and did not get. */
  get gaps(): string[] {
    return [
      ...listed(`No network here. To measure with data, stub fetch in ${setupName(this.bundle)} for`, this.requests),
      ...listed("Not in the project and no network here, so what these show or do is missing", this.missing),
    ];
  }

  noteFrame(request: Request): void {
    this.missing.add(plainAddress(request.url()));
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
    const file = path.join(this.bundle.publicDir, name);
    const asset = isOwn && (this.bundle.assets.get(name) ?? (isFile(file) && readFileSync(file)));
    if (asset) {
      const contentType = CONTENT_TYPES[path.extname(pathname)] ?? "application/octet-stream";
      // Without the header Chrome does not start a worker under the policy of the page.
      const headers = { "Cross-Origin-Embedder-Policy": "credentialless" };
      return route.fulfill({ contentType, body: Buffer.from(asset), headers });
    }
    const type = request.resourceType();
    const address = plainAddress(request.url());
    // Data requests stay open: the component shows its loading state instead of choking on a made-up answer.
    if (/^(fetch|xhr)$/.test(type)) return void this.requests.add(`${request.method()} ${address}`);
    if (/^(image|media|font|stylesheet|script|eventsource|ping)$/.test(type)) this.missing.add(isOwn ? address : host);
    if (type === "image") return route.fulfill({ contentType: "image/gif", body: EMPTY_IMAGE });
    if (type === "media") return route.fulfill({ contentType: "audio/wav", body: SILENCE });
    const headers = { "Access-Control-Allow-Origin": "*" };
    return route.fulfill({ status: 404, contentType: "application/json", body: "null", headers });
  }
}
