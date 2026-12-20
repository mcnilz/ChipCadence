import { createReadStream } from "node:fs";
import { access, realpath, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, isAbsolute, relative, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";

const portText = process.argv[2] ?? "4173";
const port = Number(portText);
const host = "127.0.0.1";
const root = await realpath(fileURLToPath(new URL("../", import.meta.url)));
const mounts = new Map([
  ["player", "player"], ["dist", "dist"], ["examples", "examples"], ["game", "artifacts/game"],
]);
const types = new Map([
  [".html", "text/html; charset=utf-8"],
  [".css", "text/css; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".txt", "text/plain; charset=utf-8"],
  [".yaml", "text/yaml; charset=utf-8"],
  [".yml", "text/yaml; charset=utf-8"],
]);

function send(response, status, message) {
  response.writeHead(status, { "Content-Type": "text/plain; charset=utf-8" });
  response.end(message);
}

function inside(directory, file) {
  const path = relative(directory, file);
  return path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

async function serve(request, response) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    response.setHeader("Allow", "GET, HEAD");
    return send(response, 405, "Method not allowed.");
  }

  let pathname;
  try {
    pathname = decodeURIComponent(new URL(request.url, `http://${host}`).pathname);
  } catch {
    return send(response, 400, "Invalid request path.");
  }
  if (pathname === "/" || pathname === "/player") {
    response.writeHead(302, { Location: "/player/" });
    return response.end();
  }
  if (pathname === "/player/") pathname = "/player/index.html";
  if (pathname === "/game/") pathname = "/game/index.html";

  const [, mount, ...parts] = pathname.split("/");
  if (!mounts.has(mount) || parts.some(part => part === ".." || part.includes("\\") || part.includes(":"))) {
    return send(response, 404, "File not found.");
  }
  const type = types.get(extname(pathname).toLowerCase());
  if (!type) return send(response, 404, "File not found.");

  const directory = resolve(root, mounts.get(mount));
  const file = await realpath(resolve(directory, ...parts));
  if (!inside(directory, file)) return send(response, 404, "File not found.");
  const info = await stat(file);
  if (!info.isFile()) return send(response, 404, "File not found.");

  response.writeHead(200, {
    "Content-Type": type,
    "Content-Length": info.size,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  if (request.method === "HEAD") return response.end();
  await pipeline(createReadStream(file), response);
}

async function start() {
  if (!/^\d+$/.test(portText) || port < 1 || port > 65535) {
    throw new Error("Usage: node scripts/serve.mjs [port from 1 to 65535]");
  }
  try {
    await Promise.all(["player/build/main.js", "player/build/wav-worker.js", "dist/index.js",
      "dist/browser/index.js", "dist/browser/worklet.js"]
      .map(path => access(resolve(root, path))));
  } catch {
    throw new Error("Build the library and reference player before starting the server. Run npm run build.");
  }

  const server = createServer((request, response) => {
    serve(request, response).catch(error => {
      if (response.headersSent || response.destroyed) {
        response.destroy(error);
      } else if (error.code === "ENOENT" || error.code === "ENOTDIR") {
        send(response, 404, "File not found.");
      } else {
        send(response, 500, "Could not read the requested file.");
      }
    });
  });
  server.on("error", error => {
    console.error(error.message);
    process.exitCode = 1;
  });
  server.listen(port, host, () => console.log(`ChipCadence player at http://${host}:${port}/player/`));
}

try {
  await start();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
