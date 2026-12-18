import { test } from "node:test";
import assert from "node:assert/strict";
import { LinkStore, LinkError, validateUrl, validateAlias, generateCode, parseUserAgent, referrerLabel, computeStats } from "../dist/store.js";

test("validateUrl aceita http/https e normaliza", () => {
  assert.equal(validateUrl("https://exemplo.com/a?b=1"), "https://exemplo.com/a?b=1");
  assert.equal(validateUrl("  http://site.com.br  "), "http://site.com.br/");
  assert.equal(validateUrl("http://localhost:3000/x"), "http://localhost:3000/x");
});

for (const ruim of ["", "   ", "exemplo.com", "javascript:alert(1)", "ftp://site.com", "data:text/html,oi", "https://sem-dominio", "https://user:senha@site.com", null, 42, undefined]) {
  test(`validateUrl rejeita ${JSON.stringify(ruim)}`, () => {
    assert.throws(() => validateUrl(ruim), LinkError);
  });
}

test("validateAlias aceita formatos válidos", () => {
  for (const ok of ["abc", "promo-junho", "Meu_Link2", "a".repeat(40)]) assert.equal(validateAlias(ok), ok);
});
for (const ruim of ["ab", "a".repeat(41), "com espaço", "com/barra", "com.ponto", "ação", "api", "ADMIN", "r", "", 123]) {
  test(`validateAlias rejeita ${JSON.stringify(ruim)}`, () => assert.throws(() => validateAlias(ruim), LinkError));
}

test("generateCode tem tamanho e alfabeto certos", () => {
  for (let i = 0; i < 200; i++) assert.match(generateCode(), /^[a-zA-Z0-9]{6}$/);
  assert.equal(generateCode(10).length, 10);
  assert.equal(generateCode(4, () => 0), "aaaa");
});

test("parseUserAgent classifica aparelhos, navegadores e sistemas", () => {
  assert.deepEqual(parseUserAgent("Mozilla/5.0 (Windows NT 10.0) Chrome/120 Safari/537"),
    { device: "Computador", browser: "Chrome", os: "Windows" });
  assert.equal(parseUserAgent("Mozilla/5.0 (iPhone) Safari/604").device, "Celular");
  assert.equal(parseUserAgent("Mozilla/5.0 (iPhone) Safari/604").os, "iOS");
  assert.equal(parseUserAgent("Mozilla/5.0 (Linux; Android 14) Chrome/120 Mobile").os, "Android");
  assert.equal(parseUserAgent("Mozilla/5.0 (X11; Linux) Firefox/121").browser, "Firefox");
  assert.equal(parseUserAgent("Mozilla/5.0 Edg/120 Chrome/120").browser, "Edge");
  assert.equal(parseUserAgent("Mozilla/5.0 (iPad) Safari/604").device, "Tablet");
  assert.equal(parseUserAgent("").browser, "Outro");
});

test("referrerLabel resume a origem", () => {
  assert.equal(referrerLabel(undefined), "Direto");
  assert.equal(referrerLabel("https://www.google.com/search"), "google.com");
  assert.equal(referrerLabel("https://instagram.com/p/1"), "instagram.com");
  assert.equal(referrerLabel("lixo"), "Outro");
});

test("criar com apelido, código automático e duplicado", () => {
  const s = new LinkStore();
  const a = s.create({ url: "https://exemplo.com", alias: "promo" });
  assert.equal(a.code, "promo"); assert.equal(a.active, true); assert.deepEqual(a.clicks, []);
  const b = s.create({ url: "https://outro.com" });
  assert.match(b.code, /^[a-zA-Z0-9]{6}$/);
  assert.throws(() => s.create({ url: "https://x.com", alias: "promo" }), /já está em uso/);
  assert.equal(s.size, 2);
});

test("validade e limite de cliques são validados", () => {
  const s = new LinkStore();
  assert.throws(() => s.create({ url: "https://x.com", expiresInDays: 0 }), LinkError);
  assert.throws(() => s.create({ url: "https://x.com", expiresInDays: 99999 }), LinkError);
  assert.throws(() => s.create({ url: "https://x.com", maxClicks: 1.5 }), LinkError);
  assert.throws(() => s.create({ url: "https://x.com", maxClicks: -3 }), LinkError);
  const l = s.create({ url: "https://x.com", expiresInDays: 7, maxClicks: 10 });
  assert.ok(l.expiresAt > new Date().toISOString());
  assert.equal(l.maxClicks, 10);
});

test("resolve registra clique com origem e aparelho", () => {
  const s = new LinkStore();
  s.create({ url: "https://exemplo.com", alias: "promo" });
  const link = s.resolve("promo", { referrer: "https://www.google.com/", userAgent: "Mozilla/5.0 (iPhone) Safari/604" });
  assert.equal(link.clicks.length, 1);
  assert.equal(link.clicks[0].referrer, "google.com");
  assert.equal(link.clicks[0].device, "Celular");
});

test("resolve bloqueia inexistente, desativado, expirado e esgotado", () => {
  const s = new LinkStore();
  assert.throws(() => s.resolve("nada", {}), (e) => e.status === 404);
  s.create({ url: "https://x.com", alias: "off" });
  s.setActive("off", false);
  assert.throws(() => s.resolve("off", {}), (e) => e.status === 410);
  const ontem = new Date(Date.now() - 2 * 86400000);
  s.create({ url: "https://x.com", alias: "velho", expiresInDays: 1 }, ontem);
  assert.throws(() => s.resolve("velho", {}), /expirou/);
  s.create({ url: "https://x.com", alias: "dois", maxClicks: 2 });
  s.resolve("dois", {}); s.resolve("dois", {});
  assert.throws(() => s.resolve("dois", {}), /limite/);
});

test("computeStats agrega 7 dias, origens e restantes", () => {
  const s = new LinkStore();
  const l = s.create({ url: "https://x.com", alias: "estatisticas", maxClicks: 10 });
  s.resolve("estatisticas", { referrer: "https://google.com/" });
  s.resolve("estatisticas", { referrer: "https://google.com/" });
  s.resolve("estatisticas", {});
  const st = computeStats(l);
  assert.equal(st.totalClicks, 3);
  assert.equal(st.clicksToday, 3);
  assert.equal(st.remainingClicks, 7);
  assert.equal(st.last7Days.length, 7);
  assert.equal(st.last7Days[6].clicks, 3);
  assert.deepEqual(st.byReferrer[0], { label: "google.com", clicks: 2 });
  assert.equal(st.expired, false); assert.equal(st.exhausted, false);
  assert.ok(st.lastClickAt);
});

test("list busca e ordena; remove e summary funcionam", () => {
  const s = new LinkStore();
  s.create({ url: "https://loja.com", alias: "loja", title: "Loja da Ana" });
  s.create({ url: "https://blog.com", alias: "blog" });
  s.resolve("blog", {}); s.resolve("blog", {});
  assert.equal(s.list("ana").length, 1);
  assert.equal(s.list("LOJA").length, 1);
  assert.equal(s.list("", "clicks")[0].code, "blog");
  assert.equal(s.list("nada-a-ver").length, 0);
  const resumo = s.summary();
  assert.equal(resumo.totalLinks, 2); assert.equal(resumo.totalClicks, 2);
  assert.equal(resumo.topLink, "blog"); assert.equal(resumo.clicksToday, 2);
  assert.equal(s.remove("loja"), true); assert.equal(s.remove("loja"), false);
  assert.equal(s.size, 1);
});

test("seedDemo cria 3 links com histórico e não duplica", () => {
  const s = new LinkStore();
  s.seedDemo(); s.seedDemo();
  assert.equal(s.size, 3);
  assert.ok(s.summary().totalClicks > 30);
  assert.ok(s.list().every((l) => l.demo));
});

test("persistência em arquivo JSON sobrevive a nova instância", async () => {
  const fs = await import("fs"); const os = await import("os"); const path = await import("path");
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "links-")), "links.json");
  const s1 = new LinkStore(file);
  s1.create({ url: "https://exemplo.com", alias: "fixo" });
  s1.resolve("fixo", {});
  const s2 = new LinkStore(file);
  assert.equal(s2.get("fixo").clicks.length, 1);
  fs.rmSync(path.dirname(file), { recursive: true, force: true });
});

test("arquivo corrompido não derruba a store", async () => {
  const fs = await import("fs"); const os = await import("os"); const path = await import("path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "links-"));
  const file = path.join(dir, "links.json");
  fs.writeFileSync(file, "{quebrado");
  assert.equal(new LinkStore(file).size, 0);
  fs.rmSync(dir, { recursive: true, force: true });
});
