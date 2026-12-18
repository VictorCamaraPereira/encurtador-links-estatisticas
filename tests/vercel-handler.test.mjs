import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createVercelHandler } from "../dist/vercel-handler.js";

/** Blob falso em memória: simula o store privado fora da função. */
function fakeBlob() {
  const blobs = new Map();
  return {
    blobs,
    async listAll(prefix) { return [...blobs.keys()].filter((p) => p.startsWith(prefix)); },
    async read(p) { return blobs.get(p) ?? null; },
    async write(p, body) { blobs.set(p, body); },
    async remove(paths) { for (const p of paths) blobs.delete(p); },
  };
}

async function serve(handler) {
  const server = http.createServer(handler);
  await new Promise((r) => server.listen(0, r));
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

async function req(base, path, opts = {}, cookie = "") {
  const r = await fetch(base + path, {
    redirect: "manual", ...opts,
    headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}), ...(opts.headers || {}) },
  });
  const text = await r.text();
  let json = null; try { json = JSON.parse(text); } catch {}
  return { status: r.status, headers: r.headers, json, text };
}
const cookieOf = (r) => r.headers.get("set-cookie").split(";")[0];

test("serverless: conta, link e clique sobrevivem a nova instância (deploy/cold start)", async () => {
  const backend = fakeBlob();

  // "Deploy 1": cria conta (herda demo), cria link, clica.
  const one = await serve(createVercelHandler(backend));
  const reg = await req(one.base, "/api/auth/register", {
    method: "POST",
    body: JSON.stringify({ name: "Victor", email: "victor@exemplo.com", password: "senha-forte-123" }),
  });
  assert.equal(reg.status, 201);
  const cookie = cookieOf(reg);
  const created = await req(one.base, "/api/links", {
    method: "POST", body: JSON.stringify({ url: "https://exemplo.com/promo", alias: "promo-vercel" }),
  }, cookie);
  assert.equal(created.status, 201);
  assert.equal((await req(one.base, "/r/promo-vercel")).status, 302);
  await new Promise((r) => one.server.close(r));

  // Dados moram fora da função: uma entidade por blob, senha nunca em texto puro.
  const paths = [...backend.blobs.keys()];
  assert.ok(paths.some((p) => p.startsWith("correio/users/")));
  assert.ok(paths.includes("correio/links/promo-vercel.json"));
  assert.ok(paths.some((p) => p.startsWith("correio/sessions/")));
  assert.ok(![...backend.blobs.values()].join("").includes("senha-forte-123"));

  // "Deploy 2": handler novinho, mesmo Blob — sessão, login, links e stats intactos.
  const two = await serve(createVercelHandler(backend));
  const me = await req(two.base, "/api/auth/me", {}, cookie);
  assert.equal(me.status, 200);
  assert.equal(me.json.user.email, "victor@exemplo.com");
  const detail = await req(two.base, "/api/links/promo-vercel", {}, cookie);
  assert.equal(detail.status, 200);
  assert.equal(detail.json.stats.totalClicks, 1);
  const list = await req(two.base, "/api/links", {}, cookie);
  assert.equal(list.json.links.length, 4); // 3 demo herdados + promo-vercel

  // Apagar remove a entidade do Blob; outra conta não vê nada disso.
  assert.equal((await req(two.base, "/api/links/promo-vercel", { method: "DELETE" }, cookie)).status, 200);
  assert.ok(!backend.blobs.has("correio/links/promo-vercel.json"));
  const bia = cookieOf(await req(two.base, "/api/auth/register", {
    method: "POST",
    body: JSON.stringify({ name: "Bia", email: "bia@exemplo.com", password: "senha-forte-456" }),
  }));
  assert.equal((await req(two.base, "/api/links", {}, bia)).json.links.length, 0);
  await new Promise((r) => two.server.close(r));
});

test("serverless: falha ao gravar no Blob vira 500, nunca sucesso falso", async () => {
  const backend = fakeBlob();
  backend.write = async () => { throw new Error("blob fora do ar"); };
  const { server, base } = await serve(createVercelHandler(backend));
  const r = await req(base, "/api/auth/register", {
    method: "POST",
    body: JSON.stringify({ name: "Victor", email: "v@exemplo.com", password: "senha-forte-123" }),
  });
  assert.equal(r.status, 500);
  assert.match(r.json.erro, /persistir/);
  await new Promise((res) => server.close(res));
});
