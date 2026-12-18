import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { LinkStore } from "../dist/store.js";
import { createApp } from "../dist/app.js";

let server, base, cookie = "";
before(async () => {
  server = createApp(new LinkStore());
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
  const r = await fetch(base + "/api/auth/register", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Victor", email: "victor@exemplo.com", password: "senha-forte-123" }),
  });
  assert.equal(r.status, 201);
  cookie = r.headers.get("set-cookie").split(";")[0];
});
after(() => server.close());

async function req(path, opts = {}) {
  const r = await fetch(base + path, { redirect: "manual", ...opts,
    headers: { "Content-Type": "application/json", Cookie: cookie, ...(opts.headers || {}) } });
  const text = await r.text();
  let json = null; try { json = JSON.parse(text); } catch {}
  return { status: r.status, headers: r.headers, json, text };
}

test("GET / serve a página e os estáticos", async () => {
  const home = await req("/");
  assert.equal(home.status, 200); assert.match(home.text, /Correio Curto/);
  assert.match((await req("/style.css")).headers.get("content-type"), /text\/css/);
  assert.match((await req("/app.js")).headers.get("content-type"), /javascript/);
});

test("health e resumo começam zerados", async () => {
  assert.deepEqual((await req("/api/health")).json.ok, true);
  const r = await req("/api/resumo");
  assert.equal(r.json.totalLinks, 0); assert.equal(r.json.topLink, null);
});

test("fluxo completo: criar, redirecionar, contar, desativar, apagar", async () => {
  const criado = await req("/api/links", { method: "POST", body: JSON.stringify({ url: "https://exemplo.com/pagina", alias: "promo", title: "Promo" }) });
  assert.equal(criado.status, 201);
  assert.equal(criado.json.shortUrl, `${base}/r/promo`);
  assert.equal(criado.json.stats.totalClicks, 0);

  const redir = await req("/r/promo", { headers: { Referer: "https://www.google.com/", "User-Agent": "Mozilla/5.0 (iPhone) Safari/604" } });
  assert.equal(redir.status, 302);
  assert.equal(redir.headers.get("location"), "https://exemplo.com/pagina");

  const detalhe = await req("/api/links/promo");
  assert.equal(detalhe.json.stats.totalClicks, 1);
  assert.equal(detalhe.json.ultimosCliques[0].referrer, "google.com");
  assert.equal(detalhe.json.ultimosCliques[0].device, "Celular");

  const off = await req("/api/links/promo", { method: "PATCH", body: JSON.stringify({ active: false }) });
  assert.equal(off.json.active, false);
  assert.equal((await req("/r/promo")).status, 410);

  assert.equal((await req("/api/links/promo", { method: "DELETE" })).status, 200);
  assert.equal((await req("/api/links/promo")).status, 404);
  assert.equal((await req("/r/promo")).status, 404);
});

test("criar sem apelido gera código e lista/busca/ordena", async () => {
  const a = await req("/api/links", { method: "POST", body: JSON.stringify({ url: "https://loja.com" }) });
  assert.match(a.json.code, /^[a-zA-Z0-9]{6}$/);
  await req("/api/links", { method: "POST", body: JSON.stringify({ url: "https://blog.com", alias: "blog" }) });
  await req("/r/blog"); await req("/r/blog");
  const lista = await req("/api/links?sort=clicks");
  assert.equal(lista.json.links[0].code, "blog");
  assert.equal((await req("/api/links?q=loja")).json.links.length, 1);
  assert.equal((await req("/api/resumo")).json.totalClicks, 2);
});

for (const [nome, body, status] of [
  ["URL inválida", { url: "nada" }, 400],
  ["URL javascript", { url: "javascript:alert(1)" }, 400],
  ["sem URL", {}, 400],
  ["apelido curto", { url: "https://x.com", alias: "ab" }, 400],
  ["apelido reservado", { url: "https://x.com", alias: "api" }, 400],
  ["apelido duplicado", { url: "https://x.com", alias: "blog" }, 409],
  ["validade zero", { url: "https://x.com", expiresInDays: 0 }, 400],
  ["limite fracionário", { url: "https://x.com", maxClicks: 2.5 }, 400],
]) {
  test(`POST /api/links rejeita ${nome} com ${status}`, async () => {
    const r = await req("/api/links", { method: "POST", body: JSON.stringify(body) });
    assert.equal(r.status, status); assert.ok(r.json.erro);
  });
}

test("JSON quebrado, rota desconhecida e PATCH inválido", async () => {
  assert.equal((await req("/api/links", { method: "POST", body: "{quebrado" })).status, 400);
  assert.equal((await req("/api/nao-existe")).status, 404);
  assert.equal((await req("/api/links/blog", { method: "PATCH", body: JSON.stringify({}) })).status, 400);
  assert.equal((await req("/api/links/inexistente", { method: "DELETE" })).status, 404);
});

test("limite de cliques via API esgota o link", async () => {
  await req("/api/links", { method: "POST", body: JSON.stringify({ url: "https://x.com", alias: "um-so", maxClicks: 1 }) });
  assert.equal((await req("/r/um-so")).status, 302);
  const segundo = await req("/r/um-so");
  assert.equal(segundo.status, 410); assert.match(segundo.json.erro, /limite/);
});
