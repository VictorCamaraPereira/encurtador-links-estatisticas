import * as http from "http";
import * as fs from "fs";
import * as path from "path";
import { LinkStore, LinkError, computeStats, Link } from "./store";
import { clearSessionCookie, sessionCookie, tokenFromRequest } from "./auth";

// Local: dist/../public. Na Vercel, includeFiles põe public/ na raiz da função.
const PUBLIC_DIR = [path.join(__dirname, "..", "public"), path.join(process.cwd(), "public")]
  .find((d) => fs.existsSync(path.join(d, "index.html"))) ?? path.join(__dirname, "..", "public");
const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
};

function sendJson(
  res: http.ServerResponse, status: number, body: unknown, extraHeaders: Record<string, string> = {},
): void {
  const data = JSON.stringify(body);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", ...extraHeaders });
  res.end(data);
}

function readBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > 64 * 1024) reject(new LinkError("Corpo da requisição grande demais.", 413));
      else chunks.push(c);
    });
    req.on("end", () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf-8")));
      } catch {
        reject(new LinkError("JSON inválido no corpo da requisição."));
      }
    });
    req.on("error", reject);
  });
}

export function publicLink(link: Link, base: string) {
  const { clicks, ownerId, ...rest } = link;
  return { ...rest, shortUrl: `${base}/r/${link.code}`, stats: computeStats(link) };
}

export function createApp(store: LinkStore): http.Server {
  return http.createServer((req, res) => { void handleRequest(store, req, res); });
}

/** Uma requisição inteira contra um store já carregado (local ou serverless). */
export async function handleRequest(
  store: LinkStore, req: http.IncomingMessage, res: http.ServerResponse,
): Promise<void> {
    const url = new URL(req.url ?? "/", "http://localhost");
    const proto = String(req.headers["x-forwarded-proto"] ?? "http").split(",")[0].trim() === "https" ? "https" : "http";
    const base = `${proto}://${req.headers.host ?? "localhost"}`;
    try {
      // ---- arquivos estáticos (lista fechada, sem path traversal) ----
      const staticMap: Record<string, string> = {
        "/": "index.html", "/index.html": "index.html",
        "/style.css": "style.css", "/app.js": "app.js",
      };
      if (req.method === "GET" && staticMap[url.pathname]) {
        const file = path.join(PUBLIC_DIR, staticMap[url.pathname]);
        res.writeHead(200, { "Content-Type": MIME[path.extname(file)] ?? "text/plain" });
        res.end(fs.readFileSync(file));
        return;
      }

      // ---- redirecionamento ----
      const redirectMatch = url.pathname.match(/^\/r\/([a-zA-Z0-9_-]+)$/);
      if (req.method === "GET" && redirectMatch) {
        const link = store.resolve(redirectMatch[1], {
          referrer: req.headers.referer,
          userAgent: req.headers["user-agent"],
        });
        res.writeHead(302, { Location: link.url, "Cache-Control": "no-store" });
        res.end();
        return;
      }

      // ---- API ----
      if (url.pathname === "/api/health" && req.method === "GET") {
        return sendJson(res, 200, {
          ok: true, servico: "encurtador-links",
          persistencia: process.env.BLOB_READ_WRITE_TOKEN ? "vercel-blob" : "local",
        });
      }

      // ---- conta + login ----
      if (url.pathname === "/api/auth/register" && req.method === "POST") {
        const body = await readBody(req);
        const { user, token } = store.registerUser(body.name, body.email, body.password);
        return sendJson(res, 201, { user }, { "Set-Cookie": sessionCookie(token, proto === "https") });
      }
      if (url.pathname === "/api/auth/login" && req.method === "POST") {
        const body = await readBody(req);
        const { user, token } = store.loginUser(body.email, body.password);
        return sendJson(res, 200, { user }, { "Set-Cookie": sessionCookie(token, proto === "https") });
      }
      if (url.pathname === "/api/auth/logout" && req.method === "POST") {
        store.logout(tokenFromRequest(req.headers));
        return sendJson(res, 200, { ok: true }, { "Set-Cookie": clearSessionCookie(proto === "https") });
      }
      if (url.pathname === "/api/auth/me" && req.method === "GET") {
        const user = store.userBySession(tokenFromRequest(req.headers));
        if (!user) throw new LinkError("Não logado.", 401);
        return sendJson(res, 200, { user });
      }

      // Daqui pra baixo, só logado — e cada um só mexe nos próprios links.
      // (O /r/:codigo continua público: quem recebe o link clica sem conta.)
      const me = store.userBySession(tokenFromRequest(req.headers));
      const requireUser = () => {
        if (!me) throw new LinkError("Faça login pra ver teus links, mano.", 401);
        return me;
      };
      if (url.pathname === "/api/resumo" && req.method === "GET") {
        return sendJson(res, 200, store.summary(new Date(), requireUser().id));
      }
      if (url.pathname === "/api/links" && req.method === "GET") {
        const sort = url.searchParams.get("sort") === "clicks" ? "clicks" : "recent";
        const links = store.list(url.searchParams.get("q") ?? "", sort, requireUser().id);
        return sendJson(res, 200, { links: links.map((l) => publicLink(l, base)) });
      }
      if (url.pathname === "/api/links" && req.method === "POST") {
        const user = requireUser();
        const body = await readBody(req);
        const link = store.create({
          url: String(body.url ?? ""),
          alias: body.alias as string | undefined,
          title: body.title as string | undefined,
          expiresInDays: (body.expiresInDays as number | null) ?? null,
          maxClicks: (body.maxClicks as number | null) ?? null,
        }, new Date(), user.id);
        return sendJson(res, 201, publicLink(link, base));
      }
      const linkMatch = url.pathname.match(/^\/api\/links\/([a-zA-Z0-9_-]+)$/);
      if (linkMatch && req.method === "GET") {
        const link = store.getOwned(linkMatch[1], requireUser().id);
        if (!link) throw new LinkError("Link não encontrado.", 404);
        return sendJson(res, 200, {
          ...publicLink(link, base),
          ultimosCliques: [...link.clicks].slice(-20).reverse(),
        });
      }
      if (linkMatch && req.method === "PATCH") {
        const user = requireUser();
        const body = await readBody(req);
        if (typeof body.active !== "boolean") throw new LinkError("Informe { active: true|false }.");
        const link = store.setActive(linkMatch[1], body.active, user.id);
        return sendJson(res, 200, publicLink(link, base));
      }
      if (linkMatch && req.method === "DELETE") {
        if (!store.remove(linkMatch[1], requireUser().id))
          throw new LinkError("Link não encontrado.", 404);
        return sendJson(res, 200, { ok: true, removido: linkMatch[1] });
      }

      return sendJson(res, 404, { erro: "Rota não encontrada." });
    } catch (err) {
      if (err instanceof LinkError) return sendJson(res, err.status, { erro: err.message });
      console.error(err);
      return sendJson(res, 500, { erro: "Erro interno do servidor." });
    }
  }
