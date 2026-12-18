const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

async function api(path, opts) {
  const r = await fetch(path, { headers: { "Content-Type": "application/json" }, ...opts });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(data.erro || `Erro ${r.status}`); e.status = r.status; throw e; }
  return data;
}

// --- conta + login ---
let modoAuth = "entrar";
function mostrarAuth() {
  $("#auth").hidden = false; $("#app").hidden = true;
  $("#resumo").hidden = true; $("#remetente").hidden = true;
}
function mostrarApp(user) {
  $("#auth").hidden = true; $("#app").hidden = false;
  $("#resumo").hidden = false; $("#remetente").hidden = false;
  $("#remetente-nome").textContent = `Remetente: ${user.name} (${user.email})`;
}
$("#auth-troca").addEventListener("click", () => {
  modoAuth = modoAuth === "criar" ? "entrar" : "criar";
  $("#auth-nome-wrap").hidden = modoAuth !== "criar";
  $("#auth-titulo").innerHTML = modoAuth === "criar"
    ? 'Nova carteirinha <span class="tag">CADASTRO</span>'
    : 'Carteirinha do remetente <span class="tag">TRIAGEM</span>';
  $("#auth-submit").textContent = modoAuth === "criar" ? "Criar conta e postar" : "Entrar e ver minhas remessas";
  $("#auth-troca").textContent = modoAuth === "criar" ? "Já tenho conta — entrar" : "Ainda não tenho conta — criar";
  $("#auth-senha").autocomplete = modoAuth === "criar" ? "new-password" : "current-password";
  $("#auth-erro").textContent = "";
});
$("#form-auth").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("#auth-erro").textContent = "";
  const body = { email: $("#auth-email").value, password: $("#auth-senha").value };
  if (modoAuth === "criar") body.name = $("#auth-nome").value;
  try {
    const { user } = await api(`/api/auth/${modoAuth === "criar" ? "register" : "login"}`,
      { method: "POST", body: JSON.stringify(body) });
    $("#auth-senha").value = "";
    mostrarApp(user);
    await carregar();
  } catch (err) { $("#auth-erro").textContent = err.message; }
});
$("#btn-sair").addEventListener("click", async () => {
  await api("/api/auth/logout", { method: "POST" }).catch(() => {});
  $("#lista").innerHTML = "";
  mostrarAuth();
});

function cartao(l) {
  const s = l.stats;
  const max = Math.max(1, ...s.last7Days.map((d) => d.clicks));
  const barras = s.last7Days.map((d) =>
    `<div style="height:${Math.round((d.clicks / max) * 100)}%" title="${d.day}: ${d.clicks} clique(s)"></div>`).join("");
  const origens = s.byReferrer.slice(0, 3).map((r) => `<li>${esc(r.label)} — ${r.clicks}</li>`).join("") || "<li>sem cliques ainda</li>";
  const estado = !l.active ? "DESATIVADO" : s.expired ? "EXPIRADO" : s.exhausted ? "ESGOTADO" : "ATIVO";
  return `<article class="cartao ${l.active ? "" : "inativo"}">
    ${l.demo ? '<span class="demo">DEMO</span>' : ""}
    <div class="codigo">/r/${esc(l.code)}</div>
    ${l.title ? `<p class="titulo">${esc(l.title)}</p>` : ""}
    <p class="destino">→ ${esc(l.url)}</p>
    <div class="numeros">
      <div><b>${s.totalClicks}</b><span>cliques</span></div>
      <div><b>${s.clicksToday}</b><span>hoje</span></div>
      <div><b>${estado}</b><span>estado</span></div>
      ${s.remainingClicks !== null ? `<div><b>${s.remainingClicks}</b><span>restam</span></div>` : ""}
    </div>
    <div class="barras">${barras}</div>
    <div class="legenda">cliques dos últimos 7 dias</div>
    <ul class="origens">${origens}</ul>
    <div class="acoes">
      <button data-copiar="${esc(l.shortUrl)}">Copiar link</button>
      <a href="/r/${esc(l.code)}" target="_blank" rel="noopener">Testar</a>
      <button data-toggle="${esc(l.code)}" data-active="${l.active}">${l.active ? "Desativar" : "Reativar"}</button>
      <button class="perigo" data-apagar="${esc(l.code)}">Apagar</button>
    </div>
  </article>`;
}

async function carregar() {
  const q = encodeURIComponent($("#busca").value.trim());
  const sort = $("#ordenar").value;
  const [{ links }, resumo] = await Promise.all([
    api(`/api/links?q=${q}&sort=${sort}`), api("/api/resumo"),
  ]);
  $("#lista").innerHTML = links.map(cartao).join("");
  $("#vazio").hidden = links.length > 0;
  $("#resumo").innerHTML = `${resumo.totalLinks} remessa(s)<br>${resumo.totalClicks} entrega(s) · ${resumo.clicksToday} hoje`;
}

$("#form-criar").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("#form-erro").textContent = ""; $("#form-ok").textContent = "";
  const body = { url: $("#f-url").value, alias: $("#f-alias").value, title: $("#f-title").value };
  if ($("#f-expires").value) body.expiresInDays = Number($("#f-expires").value);
  if ($("#f-max").value) body.maxClicks = Number($("#f-max").value);
  try {
    const link = await api("/api/links", { method: "POST", body: JSON.stringify(body) });
    $("#form-ok").textContent = `Postado! Seu link curto: ${link.shortUrl}`;
    e.target.reset();
    await carregar();
  } catch (err) { if (err.status === 401) mostrarAuth(); $("#form-erro").textContent = err.message; }
});

$("#busca").addEventListener("input", () => carregar().catch(() => {}));
$("#ordenar").addEventListener("change", () => carregar().catch(() => {}));
$("#lista").addEventListener("click", async (e) => {
  const b = e.target.closest("button"); if (!b) return;
  try {
    if (b.dataset.copiar) { await navigator.clipboard.writeText(b.dataset.copiar); b.textContent = "Copiado!"; }
    if (b.dataset.toggle) await api(`/api/links/${b.dataset.toggle}`, { method: "PATCH", body: JSON.stringify({ active: b.dataset.active !== "true" }) });
    if (b.dataset.apagar && confirm(`Apagar o link /r/${b.dataset.apagar} e suas estatísticas?`))
      await api(`/api/links/${b.dataset.apagar}`, { method: "DELETE" });
    await carregar();
  } catch (err) { alert(err.message); }
});

api("/api/auth/me")
  .then(async ({ user }) => { mostrarApp(user); await carregar(); })
  .catch(() => mostrarAuth());
