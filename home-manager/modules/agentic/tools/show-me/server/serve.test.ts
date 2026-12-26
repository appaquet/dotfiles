import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import type { JudgedComment, NewReviewComment } from "../shared/comments.ts";
import { type ChangesBody, type TreeBody, createShowMeServer, runCommand } from "./serve.ts";

const READER_SHELL = "<!doctype html><title>reader shell</title>";
const PNG_BYTES = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c6360000002000100ffff03000006000557bfabd40000000049454e44ae426082",
  "hex",
);

// Accept values browsers send for a page navigation and for subresources.
const NAVIGATE = { headers: { Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8" } };
const IMAGE_ACCEPT = "image/avif,image/webp,image/apng,*/*;q=0.8";
const STYLE_ACCEPT = "text/css,*/*;q=0.1";

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

async function makeRoot(layout: Record<string, string | Buffer>): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "show-me-root-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  for (const [relative, content] of Object.entries(layout)) {
    const absolute = path.join(root, relative);
    await mkdir(path.dirname(absolute), { recursive: true });
    await writeFile(absolute, content);
  }
  return root;
}

async function makeAssets(): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), "show-me-assets-"));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  await writeFile(path.join(directory, "docs.html"), READER_SHELL);
  await writeFile(path.join(directory, "feedback.js"), "export const mounted = true;\n");
  return directory;
}

async function start(root: string, assetsDirectory: string | null = null, devAssets = false) {
  const started = await createShowMeServer({ root, assetsDirectory, devAssets, port: 0, hostname: "127.0.0.1" });
  cleanups.push(() => started.stop());
  const origin = `http://127.0.0.1:${started.port}`;
  return {
    port: started.port,
    get: (target: string, init?: RequestInit) => fetch(`${origin}${target}`, init),
  };
}

test("live readers receive invalidations without private names or content", async () => {
  const root = await makeRoot({ "nested/page.md": "before" });
  const { get } = await start(root);
  async function connect() {
    const response = await get("/_show-me/events", { signal: AbortSignal.timeout(4000) });
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    const stream = response.body!.getReader();
    const next = async () => new TextDecoder().decode((await stream.read()).value);
    expect(await next()).toContain("data: sync");
    return { stream, next };
  }

  const first = await connect();
  const second = await connect();
  await writeFile(path.join(root, "nested/page.md"), "after");
  for (const reader of [first, second]) expect(await reader.next()).toBe("data: files\n\n");

  await first.stream.cancel();
  await mkdir(path.join(root, ".show-me.local"));
  const comments = path.join(root, ".show-me.local/comments.json");
  await writeFile(comments, "private");
  expect(await second.next()).toBe("data: comments\n\n");
  await writeFile(comments + ".tmp", "replacement");
  await rename(comments + ".tmp", comments);
  expect(await second.next()).toBe("data: comments\n\n");
  await writeFile(path.join(root, ".hidden"), "private");
  await rename(path.join(root, "nested/page.md"), path.join(root, "renamed.md"));
  expect(await second.next()).toBe("data: files\n\n");
  // The server cleanup runs with a subscriber still connected.
});
function hrefs(html: string): string[] {
  return [...html.matchAll(/<a href="([^"]*)"/g)].map((match) => match[1]);
}

const BASE_LAYOUT = {
  "index.html": "<h1>home page</h1>",
  "notes.md": "# Notes\n",
  "assets/app.js": "console.log(1);\n",
  "assets/style.css": "body { margin: 0; }\n",
  "assets/pixel.png": PNG_BYTES,
  "docs/guide.md": "# Guide\n",
  "docs/deep/page.md": "# Page\n",
  "empty.md": "",
  "README.MD": "# Upper\n",
  "src/main.ts": "export const answer = 42;\n",
};

describe("directory index", () => {
  test("lists directories then files, even when index.html exists", async () => {
    const root = await makeRoot(BASE_LAYOUT);
    const server = await start(root);

    const response = await server.get("/");
    const body = await response.text();

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/html");
    expect(hrefs(body)).toEqual(["/assets/", "/docs/", "/src/", "/README.MD", "/empty.md", "/index.html", "/notes.md"]);
    expect(body).not.toContain("<h1>home page</h1>");
  });

  test("lists a nested directory with a parent link", async () => {
    const root = await makeRoot(BASE_LAYOUT);
    const server = await start(root);

    const body = await (await server.get("/docs/")).text();

    expect(hrefs(body)).toEqual(["/", "/docs/deep/", "/docs/guide.md"]);
  });

  test("redirects a directory without a trailing slash and keeps the query", async () => {
    const root = await makeRoot(BASE_LAYOUT);
    const server = await start(root);

    const response = await server.get("/docs?sort=name", { redirect: "manual" });

    expect(response.status).toBe(301);
    expect(response.headers.get("location")).toBe("/docs/?sort=name");

    // A leading double slash must not become a protocol-relative Location.
    const doubled = await server.get("//docs", { redirect: "manual" });
    expect(doubled.status).toBe(301);
    expect(doubled.headers.get("location")).toBe("/docs/");
  });

  test("serves index.html as a plain file when asked for it explicitly", async () => {
    const root = await makeRoot(BASE_LAYOUT);
    const server = await start(root);

    const response = await server.get("/index.html");

    expect(response.status).toBe(200);
    expect(await response.text()).toBe("<h1>home page</h1>");
  });
});

describe("static files", () => {
  test("return exact bytes with their own content types", async () => {
    const root = await makeRoot(BASE_LAYOUT);
    const server = await start(root);

    const script = await server.get("/assets/app.js");
    expect(script.status).toBe(200);
    expect(script.headers.get("content-type")).toContain("javascript");
    expect(await script.text()).toBe("console.log(1);\n");

    const style = await server.get("/assets/style.css");
    expect(style.headers.get("content-type")).toContain("text/css");
    expect(await style.text()).toBe("body { margin: 0; }\n");

    const image = await server.get("/assets/pixel.png");
    expect(image.headers.get("content-type")).toBe("image/png");
    expect(Buffer.from(await image.arrayBuffer())).toEqual(PNG_BYTES);
  });

  test("never wrap a file in the reader when no page is requested", async () => {
    const root = await makeRoot(BASE_LAYOUT);
    const server = await start(root, await makeAssets());

    const body = await (await server.get("/index.html")).text();

    expect(body).not.toContain("reader shell");
  });
});

describe("asset caching", () => {
  test("cache content-hashed chunks as immutable and keep other assets uncacheable", async () => {
    const assets = await makeAssets();
    await writeFile(path.join(assets, "chunk-a1b2c3d4.js"), "export const shared = 1;\n");
    const server = await start(await makeRoot(BASE_LAYOUT), assets);

    const chunk = await server.get("/_show-me/chunk-a1b2c3d4.js");
    expect(chunk.status).toBe(200);
    expect(chunk.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");

    const entry = await server.get("/_show-me/feedback.js");
    expect(entry.headers.get("cache-control")).toBe("no-store");
  });

  test("serve every asset uncacheable in dev mode", async () => {
    const assets = await makeAssets();
    await writeFile(path.join(assets, "chunk-a1b2c3d4.js"), "export const shared = 1;\n");
    const server = await start(await makeRoot(BASE_LAYOUT), assets, true);

    const chunk = await server.get("/_show-me/chunk-a1b2c3d4.js");
    expect(chunk.status).toBe(200);
    expect(chunk.headers.get("cache-control")).toBe("no-store");
  });
});

describe("file routing", () => {
  const FILES: Array<[string, string, string | Buffer]> = [
    ["/notes.md", "text/plain; charset=utf-8", "# Notes\n"],
    ["/index.html", "text/html", "<h1>home page</h1>"],
    ["/assets/pixel.png", "image/png", PNG_BYTES],
    ["/src/main.ts", "", "export const answer = 42;\n"],
  ];

  test("return the reader shell for a page navigation to any file", async () => {
    const root = await makeRoot(BASE_LAYOUT);
    const server = await start(root, await makeAssets());

    for (const [target] of FILES) {
      const response = await server.get(target, NAVIGATE);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
      expect(await response.text()).toBe(READER_SHELL);
    }
  });

  test("return exact bytes for raw mode and for requests not asking for a page", async () => {
    const root = await makeRoot(BASE_LAYOUT);
    const server = await start(root, await makeAssets());

    for (const [target, contentType, content] of FILES) {
      const variants: Array<[string, RequestInit]> = [
        [`${target}?raw=1`, NAVIGATE],
        [target, { headers: { Accept: "*/*" } }],
        [target, { headers: { Accept: IMAGE_ACCEPT } }],
        [target, { headers: { Accept: STYLE_ACCEPT } }],
        [target, {}],
      ];
      for (const [url, init] of variants) {
        const response = await server.get(url, init);
        expect(response.status).toBe(200);
        if (contentType) expect(response.headers.get("content-type")).toContain(contentType);
        expect(Buffer.from(await response.arrayBuffer())).toEqual(Buffer.from(content));
      }
    }
  });

  test("keep the generated index for a page navigation to a directory", async () => {
    const root = await makeRoot(BASE_LAYOUT);
    const server = await start(root, await makeAssets());

    const body = await (await server.get("/docs/", NAVIGATE)).text();

    expect(hrefs(body)).toEqual(["/", "/docs/deep/", "/docs/guide.md"]);
  });

  test("answer HEAD with the GET status and headers and no body", async () => {
    const root = await makeRoot(BASE_LAYOUT);
    const server = await start(root, await makeAssets());

    const index = await server.get("/", { method: "HEAD" });
    expect(index.status).toBe(200);
    expect(index.headers.get("content-type")).toContain("text/html");
    expect(await index.text()).toBe("");

    for (const target of ["/notes.md", "/assets/pixel.png"]) {
      for (const init of [NAVIGATE, {}]) {
        const head = await server.get(target, { ...init, method: "HEAD" });
        const get = await server.get(target, init);
        expect(head.status).toBe(200);
        expect(head.headers.get("content-type")).toBe(get.headers.get("content-type"));
        expect(head.headers.get("content-length")).toBe(get.headers.get("content-length"));
        expect(await head.text()).toBe("");
      }
    }

    expect((await server.get("/missing.md", { method: "HEAD" })).status).toBe(404);
  });

  test("refuse mutation methods without touching the root", async () => {
    const root = await makeRoot(BASE_LAYOUT);
    const server = await start(root);

    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      const response = await server.get("/notes.md", { method });
      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe("GET, HEAD");
    }

    expect(await readFile(path.join(root, "notes.md"), "utf8")).toBe("# Notes\n");
  });
});

describe("markdown", () => {
  test("return the reader shell at the document's own URL", async () => {
    const root = await makeRoot(BASE_LAYOUT);
    const server = await start(root, await makeAssets());

    for (const target of ["/notes.md", "/docs/guide.md", "/README.MD"]) {
      const response = await server.get(target, NAVIGATE);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("text/html");
      expect(await response.text()).toBe(READER_SHELL);
    }
  });

  test("return exact live source for raw requests", async () => {
    const root = await makeRoot(BASE_LAYOUT);
    const server = await start(root, await makeAssets());

    const response = await server.get("/notes.md?raw=1");

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(await response.text()).toBe("# Notes\n");
  });

  test("serve version B after edits and atomic replacement", async () => {
    const root = await makeRoot({ "notes.md": "# Version A\n" });
    const server = await start(root, await makeAssets());
    const absolute = path.join(root, "notes.md");

    expect(await (await server.get("/notes.md?raw=1")).text()).toBe("# Version A\n");

    await writeFile(absolute, "# Version B\n");
    expect(await (await server.get("/notes.md?raw=1")).text()).toBe("# Version B\n");

    const staging = path.join(root, "notes.staging");
    await writeFile(staging, "# Version C\n");
    await rename(staging, absolute);
    expect(await (await server.get("/notes.md?raw=1")).text()).toBe("# Version C\n");
  });

  test("treat an empty document as present, not missing", async () => {
    const root = await makeRoot(BASE_LAYOUT);
    const server = await start(root, await makeAssets());

    const raw = await server.get("/empty.md?raw=1");
    expect(raw.status).toBe(200);
    expect(await raw.text()).toBe("");

    expect((await server.get("/empty.md")).status).toBe(200);
  });

  test("report a missing reader shell instead of returning source", async () => {
    const root = await makeRoot({ "notes.md": "# Notes\n" });
    const server = await start(root);

    const response = await server.get("/notes.md", NAVIGATE);

    expect(response.status).toBe(500);
    expect(await response.text()).toContain("not configured");
  });

  test("mark reader, source, index, and tree responses as uncached", async () => {
    const root = await makeRoot(BASE_LAYOUT);
    const server = await start(root, await makeAssets());

    for (const target of ["/", "/notes.md", "/notes.md?raw=1", "/_show-me/tree"]) {
      expect((await server.get(target)).headers.get("cache-control")).toBe("no-store");
    }
  });
});

describe("docs tree", () => {
  test("return root identity and every root-relative file path", async () => {
    const root = await makeRoot(BASE_LAYOUT);
    const server = await start(root);

    const body = await (await server.get("/_show-me/tree")).json() as TreeBody;

    expect(body.root.id).toMatch(/^[0-9a-f]{16}$/);
    expect(body.root.label).toBe(path.basename(root));
    expect(body.paths).toEqual([
      "README.MD",
      "assets/app.js",
      "assets/pixel.png",
      "assets/style.css",
      "docs/deep/page.md",
      "docs/guide.md",
      "empty.md",
      "index.html",
      "notes.md",
      "src/main.ts",
    ]);
    expect(JSON.stringify(body)).not.toContain(root);
  });

  test("keep one identity per root across restarts", async () => {
    const root = await makeRoot(BASE_LAYOUT);
    const other = await makeRoot({ "a.md": "# A\n" });

    const first = await (await (await start(root)).get("/_show-me/tree")).json() as TreeBody;
    const second = await (await (await start(root)).get("/_show-me/tree")).json() as TreeBody;
    const elsewhere = await (await (await start(other)).get("/_show-me/tree")).json() as TreeBody;

    expect(first.root.id).toBe(second.root.id);
    expect(first.root.id).not.toBe(elsewhere.root.id);
  });

  test("see added and deleted files without a restart", async () => {
    const root = await makeRoot({ "notes.md": "# Notes\n" });
    const server = await start(root);

    expect(((await (await server.get("/_show-me/tree")).json()) as TreeBody).paths).toEqual(["notes.md"]);

    await writeFile(path.join(root, "added.txt"), "added\n");
    expect(((await (await server.get("/_show-me/tree")).json()) as TreeBody).paths).toEqual(["added.txt", "notes.md"]);

    await rm(path.join(root, "notes.md"));
    expect(((await (await server.get("/_show-me/tree")).json()) as TreeBody).paths).toEqual(["added.txt"]);
  });

  test("skip dependency, hidden, and protected trees", async () => {
    const root = await makeRoot({
      "notes.md": "# Notes\n",
      "node_modules/pkg/readme.md": "# Dep\n",
      ".git/COMMIT_EDITMSG": "msg\n",
      "secrets/plan.md": "# Secret\n",
      "guide/visible.md": "# Visible\n",
    });
    const server = await start(root);

    const tree = await (await server.get("/_show-me/tree")).json() as TreeBody;
    expect(tree.paths).toEqual(["guide/visible.md", "notes.md"]);

    const index = hrefs(await (await server.get("/")).text());
    expect(index).toEqual(["/guide/", "/notes.md"]);
  });

  test("list a linked file but never walk a linked directory", async () => {
    const outside = await mkdtemp(path.join(tmpdir(), "show-me-outside-"));
    cleanups.push(() => rm(outside, { recursive: true, force: true }));
    await writeFile(path.join(outside, "outside.md"), "# Outside\n");

    const root = await makeRoot({ "notes.md": "# Notes\n" });
    await symlink(path.join(outside, "outside.md"), path.join(root, "outside-link.md"));
    await symlink(outside, path.join(root, "outside-dir"));

    const server = await start(root);
    const tree = await (await server.get("/_show-me/tree")).json() as TreeBody;

    expect(tree.paths).toEqual(["notes.md"]);
  });

  test("survive a directory symlink loop", async () => {
    const root = await makeRoot({ "notes.md": "# Notes\n", "docs/guide.md": "# Guide\n" });
    await symlink(path.join(root, "docs"), path.join(root, "docs", "loop"));

    const server = await start(root);
    const tree = await (await server.get("/_show-me/tree")).json() as TreeBody;

    expect(tree.paths).toEqual(["docs/guide.md", "notes.md"]);
  });
});

describe("changes", () => {
  test("report the unreviewed stack and the working copy with their statuses", async () => {
    const repo = await makeRepository();
    const server = await start(repo);

    const unreviewed = await (await server.get("/_show-me/changes?scope=unreviewed")).json() as ChangesBody;
    expect(unreviewed.available).toBe(true);
    expect(unreviewed.scope).toBe("unreviewed");
    expect(unreviewed.base).toMatch(/^[0-9a-f]{40}$/);
    expect(unreviewed.files).toEqual([
      { path: "added.txt", status: "added" },
      { path: "edit.txt", status: "modified" },
      { path: "gone.txt", status: "removed" },
      { path: "hide-me.txt", status: "removed" },
      { path: "renamed.txt", status: "renamed", from: "old.txt" },
      { path: "sub/inner-added.txt", status: "added" },
      { path: "sub/moved-in.txt", status: "renamed", from: "outside-old.txt" },
      { path: "wip.txt", status: "added" },
    ]);

    const working = await (await server.get("/_show-me/changes?scope=working")).json() as ChangesBody;
    expect(working).toEqual({
      available: true,
      scope: "working",
      base: null,
      files: [{ path: "wip.txt", status: "added" }],
    });
  });

  test("hide changes under hidden and protected folders", async () => {
    const repo = await makeRepository();
    const server = await start(repo);

    const body = await (await server.get("/_show-me/changes?scope=unreviewed")).json() as ChangesBody;

    const text = JSON.stringify(body);
    expect(text).not.toContain(".hidden");
    expect(text).not.toContain("secrets");
    expect(text).not.toContain("hidden-note");

    // Moving a file into a hidden folder shows as the file being gone, without naming the folder.
    expect(body.files).toContainEqual({ path: "hide-me.txt", status: "removed" });
  });

  test("never leak a name fragment from a name holding control characters", async () => {
    const repo = await makeRepository();
    await mkdir(path.join(repo, "secrets"), { recursive: true });
    await writeFile(path.join(repo, "secrets", "api\tprod-key.txt"), "x\n");
    await writeFile(path.join(repo, "secrets", "api\nadded\tfake\tfake"), "x\n");
    await mkdir(path.join(repo, "docs"), { recursive: true });
    await writeFile(path.join(repo, "docs", "tab\tname.txt"), "x\n");
    await jj(repo, "status");
    const server = await start(repo);

    const body = await (await server.get("/_show-me/changes?scope=working")).json() as ChangesBody;

    expect(body.files).toEqual([{ path: "wip.txt", status: "added" }]);
  });

  test("report root-relative paths and nothing outside a served subfolder", async () => {
    const repo = await makeRepository();
    const server = await start(path.join(repo, "sub"));

    const body = await (await server.get("/_show-me/changes?scope=unreviewed")).json() as ChangesBody;

    // A rename whose source lies outside the folder is reported as added, without its source.
    expect(body.files).toEqual([
      { path: "inner-added.txt", status: "added" },
      { path: "moved-in.txt", status: "added" },
    ]);
  });

  test("report an empty list when no work is unreviewed", async () => {
    const repo = await makeRepository({ unreviewed: false });
    const server = await start(repo);

    const unreviewed = await (await server.get("/_show-me/changes?scope=unreviewed")).json() as ChangesBody;
    expect(unreviewed).toEqual({ available: true, scope: "unreviewed", base: null, files: [] });

    const working = await (await server.get("/_show-me/changes?scope=working")).json() as ChangesBody;
    expect(working.files).toEqual([{ path: "wip.txt", status: "added" }]);
  });

  test("report no repository outside jj, and refuse an unknown scope before running anything", async () => {
    const root = await makeRoot(BASE_LAYOUT);
    const server = await start(root);

    for (const scope of ["unreviewed", "working"]) {
      expect(await (await server.get(`/_show-me/changes?scope=${scope}`)).json()).toEqual({ available: false });
    }

    // Outside a repository a valid scope answers 200, so a 400 proves validation came first.
    const cases: Array<[string, string]> = [
      ["/_show-me/changes?scope=bogus", "bogus"],
      ["/_show-me/changes", ""],
    ];
    for (const [target, name] of cases) {
      const response = await server.get(target);
      expect(response.status).toBe(400);
      expect(await response.text()).toBe(`Unknown scope '${name}'; expected one of unreviewed, working\n`);
    }
  });

  test("never create repository operations", async () => {
    const repo = await makeRepository();
    const server = await start(repo);
    const before = await operationCount(repo);

    for (const scope of ["unreviewed", "working", "unreviewed", "working"]) {
      expect((await server.get(`/_show-me/changes?scope=${scope}`)).status).toBe(200);
    }

    expect(before).toBeGreaterThan(1);
    expect(await operationCount(repo)).toBe(before);
  });

  test("name the scope when jj fails", async () => {
    const repo = await makeRepository();
    await rm(path.join(repo, ".jj", "repo", "op_heads"), { recursive: true, force: true });
    const server = await start(repo);

    const response = await server.get("/_show-me/changes?scope=working");

    expect(response.status).toBe(500);
    expect(await response.text()).toStartWith("Could not read the working changes: ");
  });
});

describe("command runner", () => {
  test("reject at the timeout and kill descendants holding the output open", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "show-me-runner-"));
    cleanups.push(() => rm(directory, { recursive: true, force: true }));
    const pidFile = path.join(directory, "pid");

    const started = Date.now();
    await expect(
      runCommand("sh", ["-c", `sleep 300 & echo $! > '${pidFile}'; wait`], directory, 300),
    ).rejects.toThrow("sh timed out after 0.3s");
    expect(Date.now() - started).toBeLessThan(3000);

    const pid = Number((await readFile(pidFile, "utf8")).trim());
    expect(pid).toBeGreaterThan(1);
    await Bun.sleep(100);
    expect(() => process.kill(pid, 0)).toThrow();
  });
});

describe("access policy", () => {
  test("refuse traversal and encoded escapes", async () => {
    const root = await makeRoot(BASE_LAYOUT);
    const server = await start(root);

    // An encoded slash survives URL normalization, so the raw escape reaches the policy.
    const escaped = await server.get("/..%2f..%2fetc%2fpasswd");
    expect(escaped.status).toBe(400);
    expect(await escaped.text()).toBe("Bad request\n");

    // Dot segments the URL parser already collapses can only resolve inside the root.
    for (const target of ["/%2e%2e/%2e%2e/etc/passwd", "/docs/%2e%2e/%2e%2e/etc/passwd"]) {
      const response = await server.get(target);
      expect(response.status).toBe(404);
      expect(await response.text()).toBe("Not found\n");
    }
  });

  test("refuse protected and dependency paths on direct URLs", async () => {
    const root = await makeRoot({
      ".env": "TOKEN=1\n",
      ".git/config": "[core]\n",
      "node_modules/pkg/index.js": "module.exports = 1;\n",
      "secrets/creds.txt": "hunter2\n",
      "notes.md": "# Notes\n",
    });
    const server = await start(root, await makeAssets());

    for (const target of ["/.env", "/.git/config", "/node_modules/pkg/index.js", "/secrets/creds.txt"]) {
      const response = await server.get(target);
      expect(response.status).toBe(404);
      expect(await response.text()).toBe("Not found\n");
    }
  });

  test("serve an internal file symlink and refuse one leaving the root", async () => {
    const outside = await mkdtemp(path.join(tmpdir(), "show-me-outside-"));
    cleanups.push(() => rm(outside, { recursive: true, force: true }));
    await writeFile(path.join(outside, "secret.md"), "# Secret\n");

    const root = await makeRoot({ "real.md": "# Real\n" });
    await symlink(path.join(root, "real.md"), path.join(root, "alias.md"));
    await symlink(path.join(outside, "secret.md"), path.join(root, "escape.md"));

    const server = await start(root, await makeAssets());

    expect(await (await server.get("/alias.md?raw=1")).text()).toBe("# Real\n");
    expect((await server.get("/escape.md")).status).toBe(404);
    expect((await server.get("/escape.md?raw=1")).status).toBe(404);
    expect(hrefs(await (await server.get("/")).text())).toEqual(["/alias.md", "/real.md"]);
  });

  test("refuse a symlink that resolves into a protected tree", async () => {
    const root = await makeRoot({
      ".git/config": "[core]\n",
      "node_modules/pkg/index.js": "module.exports = 1;\n",
      "notes.md": "# Notes\n",
    });
    await symlink(path.join(root, ".git"), path.join(root, "pub"));
    await symlink(path.join(root, "node_modules", "pkg", "index.js"), path.join(root, "alias.js"));

    const server = await start(root, await makeAssets());

    expect((await server.get("/pub/config")).status).toBe(404);
    expect((await server.get("/alias.js")).status).toBe(404);
    expect(hrefs(await (await server.get("/")).text())).toEqual(["/notes.md"]);

    const tree = await (await server.get("/_show-me/tree")).json() as TreeBody;
    expect(tree.paths).toEqual(["notes.md"]);
  });

  test("match protected names regardless of case", async () => {
    const root = await makeRoot({ "SECRETS/plan.md": "# Secret\n", "notes.md": "# Notes\n" });
    const server = await start(root, await makeAssets());

    expect((await server.get("/SECRETS/plan.md")).status).toBe(404);
    expect(hrefs(await (await server.get("/")).text())).toEqual(["/notes.md"]);
  });

  test("keep the reserved namespace out of the filesystem", async () => {
    const root = await makeRoot(BASE_LAYOUT);
    const server = await start(root, await makeAssets());

    for (const target of ["/_show-me/..%2fnotes.md", "/_show-me/unknown.js", "/_show-me/docs.html/extra"]) {
      expect((await server.get(target)).status).toBe(404);
    }

    const asset = await server.get("/_show-me/feedback.js");
    expect(asset.status).toBe(200);
    expect(await asset.text()).toBe("export const mounted = true;\n");
  });

  test("serve assets added after startup, but never hidden names or folders", async () => {
    const root = await makeRoot(BASE_LAYOUT);
    const assets = await makeAssets();
    const server = await start(root, assets);

    expect((await server.get("/_show-me/chunk-abc123.js")).status).toBe(404);

    await writeFile(path.join(assets, "chunk-abc123.js"), "export const late = 1;\n");
    await writeFile(path.join(assets, ".hidden.js"), "export const hidden = 1;\n");
    await mkdir(path.join(assets, "bundle"));

    const late = await server.get("/_show-me/chunk-abc123.js");
    expect(late.status).toBe(200);
    expect(await late.text()).toBe("export const late = 1;\n");
    expect((await server.get("/_show-me/.hidden.js")).status).toBe(404);
    expect((await server.get("/_show-me/bundle")).status).toBe(404);
  });

  test("escape index labels and round-trip unusual names", async () => {
    const root = await makeRoot({
      "back\\slash.md": "# Slash\n",
      "a<b>c.md": "# Bold\n",
      "héllo wörld.md": "# Unicode\n",
      "a%b#c.md": "# Odd\n",
    });
    const server = await start(root, await makeAssets());

    const index = await (await server.get("/")).text();
    expect(index).toContain("a&lt;b&gt;c.md");
    expect(index).not.toContain("<b>");

    for (const name of ["héllo wörld.md", "a%b#c.md", "a<b>c.md"]) {
      const response = await server.get(`/${encodeURIComponent(name)}?raw=1`);
      expect(response.status).toBe(200);
      expect((await response.text()).startsWith("# ")).toBe(true);
    }

    const tree = await (await server.get("/_show-me/tree")).json() as TreeBody;
    expect(tree.paths).toEqual(["a%b#c.md", "a<b>c.md", "héllo wörld.md"]);

    // A name the URL parser cannot address is never listed, so no dead link appears.
    expect(hrefs(index)).toEqual(["/a%25b%23c.md", "/a%3Cb%3Ec.md", "/h%C3%A9llo%20w%C3%B6rld.md"]);
    expect((await server.get("/back%5Cslash.md?raw=1")).status).toBe(400);
  });

  test("fail without leaking absolute paths or stack traces", async () => {
    const root = await makeRoot({ "notes.md": "# Notes\n" });
    const server = await start(root, await makeAssets());

    const missing = await server.get("/nope.md");
    expect(missing.status).toBe(404);
    expect(await missing.text()).toBe("Not found\n");

    const denied = await server.get("/.hidden/file.md");
    expect(denied.status).toBe(404);
    expect(await denied.text()).not.toContain(root);
  });
});

describe("startup", () => {
  test("refuse a root that already owns the reserved namespace", async () => {
    const root = await makeRoot({ "_show-me/keep.txt": "mine\n" });

    await expect(createShowMeServer({ root, port: 0, hostname: "127.0.0.1" })).rejects.toThrow(
      /already contains a '_show-me' entry/,
    );
  });

  test("the process exits non-zero naming a missing or non-directory assets path", async () => {
    const root = await makeRoot(BASE_LAYOUT);
    const file = path.join(root, "not-a-directory");
    await writeFile(file, "x\n");
    const missing = path.join(root, "no-such-assets");
    const entrypoint = path.join(import.meta.dir, "serve.ts");

    for (const bad of [missing, file]) {
      const result = await runCommand("bun", [entrypoint, "--root", root, "--port", "0", "--assets", bad], root);
      expect(result.code).toBe(1);
      expect(result.stderr).toContain(`Assets path '${bad}' is not an existing directory`);
    }
  });
});

// --- jj fixtures ---

const JJ_ENV = { ...process.env, JJ_USER: "Show Me", JJ_EMAIL: "show-me@example.com" };

async function jj(cwd: string, ...args: string[]): Promise<string> {
  const child = Bun.spawn(["jj", "--color=never", ...args], { cwd, env: JJ_ENV, stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`jj ${args.join(" ")} failed: ${stderr}`);
  return stdout;
}

async function operationCount(repo: string): Promise<number> {
  const log = await jj(repo, "--ignore-working-copy", "op", "log", "--no-graph", "-T", 'id.short() ++ "\\n"');
  return log.split("\n").filter((line) => line !== "").length;
}

/**
 * Builds a jj repository: a base commit, optionally an `unreviewed:` commit that adds,
 * modifies, removes and renames files (plus hidden and protected ones), and a working-copy
 * file that a jj command has already picked up.
 */
async function makeRepository(options: { unreviewed?: boolean } = {}): Promise<string> {
  const repo = await makeRoot({
    "keep.txt": "keep\n",
    "edit.txt": "before\n",
    "gone.txt": "gone\n",
    "old.txt": "old\n",
    "outside-old.txt": "outside\n",
    "hide-me.txt": "hide\n",
    "sub/inner.txt": "inner\n",
  });
  await jj(repo, "git", "init", ".");
  await jj(repo, "commit", "-m", "base");

  if (options.unreviewed !== false) {
    await writeFile(path.join(repo, "added.txt"), "added\n");
    await writeFile(path.join(repo, "edit.txt"), "after\n");
    await rm(path.join(repo, "gone.txt"));
    await rename(path.join(repo, "old.txt"), path.join(repo, "renamed.txt"));
    await mkdir(path.join(repo, ".hidden"), { recursive: true });
    await writeFile(path.join(repo, ".hidden", "hidden-note.txt"), "hidden\n");
    await mkdir(path.join(repo, "secrets"), { recursive: true });
    await writeFile(path.join(repo, "secrets", "plan.txt"), "secret\n");
    await writeFile(path.join(repo, "sub", "inner-added.txt"), "inner added\n");
    await rename(path.join(repo, "outside-old.txt"), path.join(repo, "sub", "moved-in.txt"));
    await rename(path.join(repo, "hide-me.txt"), path.join(repo, ".hidden", "hide-me.txt"));
    await jj(repo, "describe", "-m", "unreviewed: agent work");
    await jj(repo, "new");
  }

  await writeFile(path.join(repo, "wip.txt"), "wip\n");
  await jj(repo, "status");
  return repo;
}

describe("comment API", () => {
  const COMMENTS = "/_show-me/api/comments";
  const NEW_COMMENT: NewReviewComment = {
    source: { kind: "doc", path: "notes.md" },
    target: { kind: "section", id: "notes", label: "Notes" },
    quote: "Notes",
    prefix: "",
    suffix: "",
    body: "Say more.",
  };

  function write(server: { port: number }, method: string, target: string, body?: unknown, headers: Record<string, string> = {}) {
    return fetch(`http://127.0.0.1:${server.port}${target}`, {
      method,
      headers: { Origin: `http://127.0.0.1:${server.port}`, "Content-Type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  test("a comment created through POST is listed by a second server on the same root", async () => {
    const root = await makeRoot(BASE_LAYOUT);
    const first = await start(root);

    const created = await write(first, "POST", COMMENTS, NEW_COMMENT);
    const record = (await created.json()) as JudgedComment;

    expect(created.status).toBe(201);
    expect(record).toEqual({
      id: record.id,
      ...NEW_COMMENT,
      createdAt: record.createdAt,
      status: "open",
      resolution: null,
      outdated: false,
    });
    expect(record.id).toMatch(/^c_[0-9a-f]{6}$/);
    expect(record.createdAt).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);

    const second = await start(root);
    expect(second.port).not.toBe(first.port);
    const listed = await second.get(COMMENTS);
    expect(listed.status).toBe(200);
    expect(listed.headers.get("content-type")).toContain("application/json");
    expect(await listed.json()).toEqual({ v: 2, comments: [record] });
  });

  test("GET returns the outdated verdict of each comment, computed per request", async () => {
    const root = await makeRoot({
      ...BASE_LAYOUT,
      "plan.md": "# Design\n\nWe **use bold** text.\n",
      "src/a.ts": "x\nconst a = 9;\n",
    });
    const server = await start(root);
    const base = { prefix: "", suffix: "", body: "Note.", target: { kind: "section", id: "s" } } as const;
    const inputs: NewReviewComment[] = [
      { ...base, source: { kind: "doc", path: "plan.md" }, quote: "use bold" },
      { ...base, source: { kind: "doc", path: "plan.md" }, quote: "use italics" },
      { ...base, source: { kind: "doc", path: "src/a.ts" }, target: { kind: "lines", start: 2, end: 2 }, quote: "const a = 9;" },
      { ...base, source: { kind: "doc", path: "src/a.ts" }, target: { kind: "lines", start: 2, end: 2 }, quote: "const a = 1;" },
      { ...base, source: { kind: "doc", path: "gone.md" }, quote: "anything" },
      { ...base, source: { kind: "doc", path: "gone.md" }, target: { kind: "file" }, quote: "" },
      { ...base, source: { kind: "artifact", path: "Page" }, quote: "rendered" },
    ];
    for (const input of inputs) await write(server, "POST", COMMENTS, input);

    const listed = (await (await server.get(COMMENTS)).json()) as { comments: JudgedComment[] };
    expect(listed.comments.map((comment) => [comment.quote, comment.outdated])).toEqual([
      ["use bold", false],
      ["use italics", true],
      ["const a = 9;", false],
      ["const a = 1;", true],
      ["anything", true],
      ["", false],
      ["rendered", null],
    ]);

    await writeFile(path.join(root, "plan.md"), "# Design\n\nWe use nothing.\n");
    const edited = (await (await server.get(COMMENTS)).json()) as { comments: JudgedComment[] };
    expect(edited.comments[0].outdated).toBe(true);
    expect(JSON.parse(await readFile(path.join(root, ".show-me.local/comments.json"), "utf8")).comments[0]).not.toHaveProperty("outdated");
  });

  test("PATCH edits, resolves and reopens, and DELETE removes", async () => {
    const root = await makeRoot(BASE_LAYOUT);
    const server = await start(root);
    const record = (await (await write(server, "POST", COMMENTS, NEW_COMMENT)).json()) as JudgedComment;
    const url = `${COMMENTS}/${record.id}`;

    const edited = await write(server, "PATCH", url, { body: "Say less." });
    expect(await edited.json()).toEqual({ ...record, body: "Say less." });

    const resolved = (await (await write(server, "PATCH", url, { status: "resolved", note: "Done." })).json()) as JudgedComment;
    expect(resolved).toEqual({
      ...record,
      body: "Say less.",
      status: "resolved",
      resolution: { note: "Done.", at: resolved.resolution?.at ?? "" },
    });

    const reopened = await (await write(server, "PATCH", url, { status: "open" })).json();
    expect(reopened).toEqual({ ...record, body: "Say less." });

    const deleted = await write(server, "DELETE", url, undefined, { "Content-Type": "text/plain" });
    expect(deleted.status).toBe(200);
    expect(await (await server.get(COMMENTS)).json()).toEqual({ v: 2, comments: [] });
  });

  test("clears only the confirmed snapshot, including outdated and resolved records, across server instances", async () => {
    const root = await makeRoot(BASE_LAYOUT);
    const server = await start(root);
    const create = async (input: NewReviewComment) => (await (await write(server, "POST", COMMENTS, input)).json()) as JudgedComment;
    const open = await create(NEW_COMMENT);
    const outdated = await create({ ...NEW_COMMENT, quote: "A quote that is gone." });
    const resolved = await create(NEW_COMMENT);
    const resolution = await write(server, "PATCH", `${COMMENTS}/${resolved.id}`, { status: "resolved" });
    expect(resolution.status).toBe(200);
    expect(outdated.outdated).toBe(true);
    const other = await create({ ...NEW_COMMENT, source: { kind: "doc", path: "docs/guide.md" } });
    const snapshot = [open, outdated, resolved].map(({ id, createdAt }) => ({ id, createdAt }));
    const late = await create({ ...NEW_COMMENT, body: "Added after confirmation opened." });

    const result = await write(server, "POST", `${COMMENTS}/clear`, { targets: snapshot });
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({ deleted: 3 });
    const second = await start(root);
    expect(await (await second.get(COMMENTS)).json()).toEqual({ v: 2, comments: [other, late] });

    const replay = await write(second, "POST", `${COMMENTS}/clear`, { targets: snapshot });
    expect(await replay.json()).toEqual({ deleted: 0 });
    expect(await (await second.get(COMMENTS)).json()).toEqual({ v: 2, comments: [other, late] });
  });

  test("rejects invalid clear requests before deleting and skips a reused id", async () => {
    const root = await makeRoot(BASE_LAYOUT);
    const server = await start(root);
    const record = (await (await write(server, "POST", COMMENTS, NEW_COMMENT)).json()) as JudgedComment;
    const url = `${COMMENTS}/clear`;
    const target = { id: record.id, createdAt: record.createdAt };

    expect((await write(server, "POST", url, { targets: [target, { id: record.id }] })).status).toBe(400);
    expect((await write(server, "POST", url, { targets: [] })).status).toBe(400);
    expect((await write(server, "POST", url, { targets: [target] }, { Origin: "http://another.example" })).status).toBe(403);
    expect((await write(server, "POST", url, { targets: [target] }, { "Content-Type": "text/plain" })).status).toBe(403);

    const obsolete = await write(server, "POST", url, { targets: [{ ...target, createdAt: "2026-01-01T00:00:00Z" }] });
    expect(obsolete.status).toBe(200);
    expect(await obsolete.json()).toEqual({ deleted: 0 });
    expect(await (await server.get(COMMENTS)).json()).toEqual({ v: 2, comments: [record] });
  });

  test("reports bad input and unknown ids with their status", async () => {
    const root = await makeRoot(BASE_LAYOUT);
    const server = await start(root);

    const missing = await write(server, "PATCH", `${COMMENTS}/c_nope`, { body: "x" });
    expect(missing.status).toBe(404);
    expect(await missing.text()).toBe('No comment with id "c_nope". List comments to see the current ids.\n');

    const invalid = await write(server, "POST", COMMENTS, { ...NEW_COMMENT, body: "" });
    expect(invalid.status).toBe(400);
    expect(await invalid.text()).toBe("`body` must be non-empty text.\n");

    const notJson = await fetch(`http://127.0.0.1:${server.port}${COMMENTS}`, {
      method: "POST",
      headers: { Origin: `http://127.0.0.1:${server.port}`, "Content-Type": "application/json" },
      body: "{ nope",
    });
    expect(notJson.status).toBe(400);
  });

  test("a PATCH with a bad note changes nothing", async () => {
    const root = await makeRoot(BASE_LAYOUT);
    const server = await start(root);
    const record = (await (await write(server, "POST", COMMENTS, NEW_COMMENT)).json()) as JudgedComment;

    const response = await write(server, "PATCH", `${COMMENTS}/${record.id}`, { body: "Edited.", status: "resolved", note: 7 });

    expect(response.status).toBe(400);
    expect(await response.text()).toBe("`note` must be text.\n");
    expect(await (await server.get(COMMENTS)).json()).toEqual({ v: 2, comments: [record] });
  });

  test("an unexpected failure of the comment file returns a plain-text 500 naming the file", async () => {
    const root = await makeRoot(BASE_LAYOUT);
    await mkdir(path.join(root, ".show-me.local/comments.json"), { recursive: true });
    const server = await start(root);

    const response = await server.get(COMMENTS);

    expect(response.status).toBe(500);
    expect(response.headers.get("content-type")).toContain("text/plain");
    expect(await response.text()).toBe(
      "Could not use .show-me.local/comments.json: EISDIR: illegal operation on a directory, read\n",
    );
  });

  test("writes without a same-origin Origin or a JSON type return 403 and change nothing", async () => {
    const root = await makeRoot(BASE_LAYOUT);
    const server = await start(root);
    const record = (await (await write(server, "POST", COMMENTS, NEW_COMMENT)).json()) as JudgedComment;
    const url = `${COMMENTS}/${record.id}`;
    const noOrigin = { Origin: "" };
    const foreign = { Origin: "http://evil.example" };

    const attempts = [
      write(server, "POST", COMMENTS, NEW_COMMENT, noOrigin),
      write(server, "POST", COMMENTS, NEW_COMMENT, foreign),
      write(server, "PATCH", url, { body: "hijacked" }, noOrigin),
      write(server, "PATCH", url, { body: "hijacked" }, foreign),
      write(server, "DELETE", url, undefined, noOrigin),
      write(server, "DELETE", url, undefined, foreign),
      write(server, "POST", COMMENTS, NEW_COMMENT, { "Content-Type": "text/plain" }),
      write(server, "PATCH", url, { body: "hijacked" }, { "Content-Type": "text/plain" }),
    ];
    for (const response of await Promise.all(attempts)) expect(response.status).toBe(403);

    expect(await (await server.get(COMMENTS)).json()).toEqual({ v: 2, comments: [record] });
  });

  test("the comment file is never served as a source path", async () => {
    const root = await makeRoot(BASE_LAYOUT);
    const server = await start(root);
    await write(server, "POST", COMMENTS, NEW_COMMENT);

    for (const target of ["/.show-me.local/comments.json", "/.show-me.local/", "/.show-me.local/comments.json?raw=1"]) {
      expect((await server.get(target)).status).toBe(404);
      expect((await server.get(target, NAVIGATE)).status).toBe(404);
    }
    expect(((await (await server.get("/_show-me/tree")).json()) as TreeBody).paths.some((entry) => entry.includes(".show-me.local"))).toBe(false);
  });

  test("other methods on the API return 405 and writes outside it still do", async () => {
    const root = await makeRoot(BASE_LAYOUT);
    const server = await start(root);

    const put = await write(server, "PUT", COMMENTS, NEW_COMMENT);
    expect(put.status).toBe(405);
    expect(put.headers.get("allow")).toBe("GET, HEAD, POST");
    expect((await write(server, "POST", `${COMMENTS}/c_1`, {})).status).toBe(405);
    expect((await write(server, "POST", "/_show-me/tree", {})).status).toBe(405);
    expect((await write(server, "POST", "/notes.md", {})).status).toBe(405);
    expect((await write(server, "POST", "/_show-me/api/other", {})).status).toBe(404);
  });
});
