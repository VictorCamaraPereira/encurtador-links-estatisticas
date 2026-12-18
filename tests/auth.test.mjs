import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { LinkStore } from "../dist/store.js";
import { createApp } from "../dist/app.js";

let server, base, dataFile;
before(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "correio-auth-"));
  dataFile = path.join(dir, "links.json");
  const store = new LinkStore(dataFile);
  store.seedDemo(); // links demo legados (pré-login)
  server = createApp(store);
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

async function req(pathname, opts = {}, cookie = "") {
  const r = await fetch(base + pathname, {
    redirect: "manual", ...opts,
    headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}), ...(opts.headers || {}) },
  });
  const text = await r.text();
  let json = null; try { json = JSON.parse(text); } catch {}
  return { status: r.status, headers: r.headers, json, text };
}
const register = (name, email, password = "senha-forte-123") =>
  req("/api/auth/register", { method: "POST", body: JSON.stringify({ name, email, password }) });
const cookieOf = (r) => r.headers.get("set-cookie").split(";")[0];

test("sem login, links e resumo são 401 (mas /r público e health funcionam)", async () => {
  assert.equal((await req("/api/links")).status, 401);
  assert.equal((await req("/api/resumo")).status, 401);
  assert.equal((await req("/api/auth/me")).status, 401);
  assert.equal((await req("/api/health")).status, 200);
});

test("criar conta: cookie HttpOnly, /me reconhece, senha nunca em texto puro no arquivo", async () => {
  const r = await register("Ana", "ana@exemplo.com");
  assert.equal(r.status, 201);
  assert.match(r.headers.get("set-cookie"), /HttpOnly/);
  const me = await req("/api/auth/me", {}, cookieOf(r));
  assert.equal(me.json.user.email, "ana@exemplo.com");
  const raw = fs.readFileSync(dataFile, "utf-8");
  assert.ok(!raw.includes("senha-forte-123"), "senha vazou em texto puro!");
  assert.match(raw, /"salt": "[0-9a-f]+"/);
  // primeira conta herda os 3 links demo legados
  const lista = await req("/api/links", {}, cookieOf(r));
  assert.equal(lista.json.links.length, 3);
});

test("e-mail duplicado 409, senha curta 400, login errado 401 genérico", async () => {
  assert.equal((await register("Outra", "ANA@exemplo.com")).status, 409);
  assert.equal((await register("Bia", "bia@exemplo.com", "curta")).status, 400);
  const errado = await req("/api/auth/login", { method: "POST", body: JSON.stringify({ email: "ana@exemplo.com", password: "senha-errada-123" }) });
  assert.equal(errado.status, 401);
  assert.match(errado.json.erro, /incorretos/);
  const ok = await req("/api/auth/login", { method: "POST", body: JSON.stringify({ email: "ana@exemplo.com", password: "senha-forte-123" }) });
  assert.equal(ok.status, 200);
});

test("isolamento: Bia não lista, não vê, não edita, não apaga e o resumo é só dela", async () => {
  const ana = cookieOf(await req("/api/auth/login", { method: "POST", body: JSON.stringify({ email: "ana@exemplo.com", password: "senha-forte-123" }) }));
  const criado = await req("/api/links", { method: "POST", body: JSON.stringify({ url: "https://segredo.exemplo.com", alias: "segredo-da-ana" }) }, ana);
  assert.equal(criado.status, 201);
  assert.equal(criado.json.ownerId, undefined);

  const bia = cookieOf(await register("Bia", "bia@exemplo.com", "senha-forte-456"));
  const listaBia = await req("/api/links", {}, bia);
  assert.equal(listaBia.json.links.length, 0); // nem demo, nem da Ana
  assert.equal((await req("/api/links/segredo-da-ana", {}, bia)).status, 404);
  assert.equal((await req("/api/links/segredo-da-ana", { method: "PATCH", body: JSON.stringify({ active: false }) }, bia)).status, 404);
  assert.equal((await req("/api/links/segredo-da-ana", { method: "DELETE" }, bia)).status, 404);
  const resumoBia = await req("/api/resumo", {}, bia);
  assert.equal(resumoBia.json.totalLinks, 0);
  assert.equal(resumoBia.json.totalClicks, 0);

  // Ana continua vendo o dela, e o clique público conta nas estatísticas DELA
  assert.equal((await req("/r/segredo-da-ana")).status, 302);
  const detalheAna = await req("/api/links/segredo-da-ana", {}, ana);
  assert.equal(detalheAna.json.stats.totalClicks, 1);
});

test("logout encerra a sessão", async () => {
  const login = await req("/api/auth/login", { method: "POST", body: JSON.stringify({ email: "bia@exemplo.com", password: "senha-forte-456" }) });
  const cookie = cookieOf(login);
  assert.equal((await req("/api/auth/me", {}, cookie)).status, 200);
  assert.equal((await req("/api/auth/logout", { method: "POST" }, cookie)).status, 200);
  assert.equal((await req("/api/auth/me", {}, cookie)).status, 401);
});
