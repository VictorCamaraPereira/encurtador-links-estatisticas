import * as fs from "fs";
import * as path from "path";
import { randomBytes, randomInt } from "crypto";
import {
  hashPassword, newSessionToken, normalizeEmail, publicUser, sessionTokenHash,
  validateCredentials, verifyPassword, SESSION_DAYS, type Session, type User,
} from "./auth";

export interface Click {
  at: string; // ISO
  referrer: string;
  device: string;
  browser: string;
  os: string;
}

export interface Link {
  code: string;
  url: string;
  title: string;
  createdAt: string;
  expiresAt: string | null;
  maxClicks: number | null;
  active: boolean;
  demo?: boolean;
  ownerId?: string | null; // dono do link; null = legado pré-login
  clicks: Click[];
}

export interface CreateInput {
  url: string;
  alias?: string;
  title?: string;
  expiresInDays?: number | null;
  maxClicks?: number | null;
}

export class LinkError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

const RESERVED = new Set([
  "api", "r", "public", "style.css", "app.js", "favicon.ico", "health",
  "admin", "login", "links", "stats", "index.html",
]);
const ALPHABET = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

export function validateUrl(raw: unknown): string {
  if (typeof raw !== "string" || !raw.trim()) throw new LinkError("Informe a URL de destino.");
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new LinkError("URL inválida. Use algo como https://exemplo.com/pagina");
  }
  if (u.protocol !== "http:" && u.protocol !== "https:")
    throw new LinkError("Só aceito URLs http:// ou https://");
  if (!u.hostname.includes(".") && u.hostname !== "localhost")
    throw new LinkError("O domínio da URL parece incompleto.");
  if (u.username || u.password) throw new LinkError("URL com usuário/senha embutidos não é aceita.");
  return u.toString();
}

export function validateAlias(raw: unknown): string {
  if (typeof raw !== "string") throw new LinkError("Apelido inválido.");
  const alias = raw.trim();
  if (alias.length < 3 || alias.length > 40)
    throw new LinkError("O apelido precisa ter de 3 a 40 caracteres.");
  if (!/^[a-zA-Z0-9_-]+$/.test(alias))
    throw new LinkError("Apelido só pode ter letras, números, hífen e underline.");
  if (RESERVED.has(alias.toLowerCase())) throw new LinkError(`"${alias}" é um nome reservado do sistema.`);
  return alias;
}

export function generateCode(length = 6, rand: (max: number) => number = (m) => randomInt(m)): string {
  let out = "";
  for (let i = 0; i < length; i++) out += ALPHABET[rand(ALPHABET.length)];
  return out;
}

export function parseUserAgent(ua: string): { device: string; browser: string; os: string } {
  const s = ua || "";
  const device = /iPad|Tablet/i.test(s) ? "Tablet"
    : /Mobi|Android|iPhone/i.test(s) ? "Celular" : "Computador";
  const browser = /Edg\//i.test(s) ? "Edge"
    : /OPR\/|Opera/i.test(s) ? "Opera"
    : /Chrome\//i.test(s) ? "Chrome"
    : /Firefox\//i.test(s) ? "Firefox"
    : /Safari\//i.test(s) ? "Safari" : "Outro";
  const os = /Windows/i.test(s) ? "Windows"
    : /Android/i.test(s) ? "Android"
    : /iPhone|iPad|iOS/i.test(s) ? "iOS"
    : /Mac OS/i.test(s) ? "macOS"
    : /Linux/i.test(s) ? "Linux" : "Outro";
  return { device, browser, os };
}

export function referrerLabel(ref: string | undefined): string {
  if (!ref) return "Direto";
  try {
    return new URL(ref).hostname.replace(/^www\./, "");
  } catch {
    return "Outro";
  }
}

function dayKey(iso: string): string {
  return iso.slice(0, 10);
}

export interface LinkStats {
  totalClicks: number;
  clicksToday: number;
  lastClickAt: string | null;
  remainingClicks: number | null;
  expired: boolean;
  exhausted: boolean;
  last7Days: { day: string; clicks: number }[];
  byReferrer: { label: string; clicks: number }[];
  byDevice: { label: string; clicks: number }[];
  byBrowser: { label: string; clicks: number }[];
}

function tally(values: string[]): { label: string; clicks: number }[] {
  const map = new Map<string, number>();
  for (const v of values) map.set(v, (map.get(v) ?? 0) + 1);
  return [...map.entries()]
    .map(([label, clicks]) => ({ label, clicks }))
    .sort((a, b) => b.clicks - a.clicks || a.label.localeCompare(b.label));
}

export function computeStats(link: Link, now = new Date()): LinkStats {
  const today = dayKey(now.toISOString());
  const last7Days: { day: string; clicks: number }[] = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(now.getTime() - i * 86400000);
    const key = dayKey(d.toISOString());
    last7Days.push({ day: key, clicks: link.clicks.filter((c) => dayKey(c.at) === key).length });
  }
  const sorted = [...link.clicks].sort((a, b) => a.at.localeCompare(b.at));
  return {
    totalClicks: link.clicks.length,
    clicksToday: link.clicks.filter((c) => dayKey(c.at) === today).length,
    lastClickAt: sorted.length ? sorted[sorted.length - 1].at : null,
    remainingClicks: link.maxClicks === null ? null : Math.max(0, link.maxClicks - link.clicks.length),
    expired: link.expiresAt !== null && new Date(link.expiresAt).getTime() <= now.getTime(),
    exhausted: link.maxClicks !== null && link.clicks.length >= link.maxClicks,
    last7Days,
    byReferrer: tally(link.clicks.map((c) => c.referrer)),
    byDevice: tally(link.clicks.map((c) => c.device)),
    byBrowser: tally(link.clicks.map((c) => c.browser)),
  };
}

export interface PersistedV2 { users: User[]; sessions: Session[]; links: Link[] }

export class LinkStore {
  private links = new Map<string, Link>();
  private users = new Map<string, User>();
  private sessions: Session[] = [];
  constructor(private filePath: string | null = null) {
    if (filePath && fs.existsSync(filePath)) {
      try {
        this.loadData(JSON.parse(fs.readFileSync(filePath, "utf-8")) as Link[] | PersistedV2);
      } catch {
        // arquivo corrompido: começa vazio em vez de derrubar o servidor
      }
    }
  }

  /** Carrega um snapshot já parseado (arquivo local ou Vercel Blob). */
  loadData(raw: Link[] | PersistedV2): void {
    this.links.clear(); this.users.clear(); this.sessions = [];
    if (Array.isArray(raw)) {
      // formato antigo (pré-login): só links, sem dono
      for (const l of raw) this.links.set(l.code, l);
    } else {
      for (const l of raw.links ?? []) this.links.set(l.code, l);
      for (const u of raw.users ?? []) this.users.set(u.id, u);
      this.sessions = raw.sessions ?? [];
    }
  }

  static fromSnapshot(data: PersistedV2): LinkStore {
    const store = new LinkStore(null);
    store.loadData(data);
    return store;
  }

  /** Snapshot completo e serializável — é o que a camada de persistência grava. */
  snapshot(): PersistedV2 {
    return {
      users: [...this.users.values()],
      sessions: [...this.sessions],
      links: [...this.links.values()],
    };
  }

  private persist(): void {
    if (!this.filePath) return;
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const data = this.snapshot();
    fs.writeFileSync(this.filePath, JSON.stringify(data, null, 2));
  }

  // ---------- conta + login ----------
  registerUser(name: unknown, email: unknown, password: unknown, now = new Date()) {
    validateCredentials(name, email, password);
    const normalized = normalizeEmail(email);
    if ([...this.users.values()].some((u) => u.email === normalized))
      throw new LinkError("Já existe conta com esse e-mail. Tenta entrar, mano.", 409);
    const { salt, hash } = hashPassword(password as string);
    const user: User = {
      id: randomBytes(9).toString("base64url"),
      name: (name as string).trim(),
      email: normalized,
      createdAt: now.toISOString(),
      salt, hash,
    };
    const isFirstUser = this.users.size === 0;
    this.users.set(user.id, user);
    if (isFirstUser) {
      // Links legados/demo (pré-login) vão pra primeira conta; as outras nascem limpas.
      for (const link of this.links.values()) if (!link.ownerId) link.ownerId = user.id;
    }
    const token = this.startSession(user.id, now);
    this.persist();
    return { user: publicUser(user), token };
  }

  loginUser(email: unknown, password: unknown, now = new Date()) {
    const user = [...this.users.values()].find((u) => u.email === normalizeEmail(email));
    // Erro genérico: não entrega se o e-mail existe.
    if (!user || typeof password !== "string" || !verifyPassword(password, user.salt, user.hash))
      throw new LinkError("E-mail ou senha incorretos.", 401);
    const token = this.startSession(user.id, now);
    this.persist();
    return { user: publicUser(user), token };
  }

  private startSession(userId: string, now: Date): string {
    const token = newSessionToken();
    this.sessions = this.sessions.filter((x) => new Date(x.expiresAt).getTime() > now.getTime());
    this.sessions.push({
      tokenHash: sessionTokenHash(token),
      userId,
      expiresAt: new Date(now.getTime() + SESSION_DAYS * 86400000).toISOString(),
    });
    return token;
  }

  userBySession(token: string | null, now = new Date()) {
    if (!token) return null;
    const session = this.sessions.find((x) => x.tokenHash === sessionTokenHash(token));
    if (!session || new Date(session.expiresAt).getTime() <= now.getTime()) return null;
    const user = this.users.get(session.userId);
    return user ? publicUser(user) : null;
  }

  logout(token: string | null): void {
    if (!token) return;
    this.sessions = this.sessions.filter((x) => x.tokenHash !== sessionTokenHash(token));
    this.persist();
  }

  get size(): number {
    return this.links.size;
  }

  create(input: CreateInput, now = new Date(), ownerId: string | null = null): Link {
    const url = validateUrl(input.url);
    let code: string;
    if (input.alias !== undefined && String(input.alias).trim() !== "") {
      code = validateAlias(input.alias);
      if (this.links.has(code)) throw new LinkError(`O apelido "${code}" já está em uso.`, 409);
    } else {
      code = generateCode();
      let tries = 0;
      while (this.links.has(code) && tries++ < 50) code = generateCode(6 + Math.floor(tries / 10));
      if (this.links.has(code)) throw new LinkError("Não consegui gerar um código livre, tenta de novo.", 500);
    }
    let expiresAt: string | null = null;
    if (input.expiresInDays !== undefined && input.expiresInDays !== null) {
      const d = Number(input.expiresInDays);
      if (!Number.isFinite(d) || d <= 0 || d > 3650)
        throw new LinkError("Validade precisa ser de 1 a 3650 dias.");
      expiresAt = new Date(now.getTime() + d * 86400000).toISOString();
    }
    let maxClicks: number | null = null;
    if (input.maxClicks !== undefined && input.maxClicks !== null) {
      const m = Number(input.maxClicks);
      if (!Number.isInteger(m) || m <= 0 || m > 1000000)
        throw new LinkError("Limite de cliques precisa ser um inteiro positivo.");
      maxClicks = m;
    }
    const title = typeof input.title === "string" ? input.title.trim().slice(0, 120) : "";
    const link: Link = {
      code, url, title, createdAt: now.toISOString(), expiresAt, maxClicks,
      active: true, ownerId, clicks: [],
    };
    this.links.set(code, link);
    this.persist();
    return link;
  }

  get(code: string): Link | undefined {
    return this.links.get(code);
  }

  /** Link só se for do dono — pros outros, é como se não existisse. */
  getOwned(code: string, ownerId: string): Link | undefined {
    const link = this.links.get(code);
    return link && link.ownerId === ownerId ? link : undefined;
  }

  list(query = "", sort: "recent" | "clicks" = "recent", ownerId?: string): Link[] {
    const q = query.trim().toLowerCase();
    let all = [...this.links.values()];
    if (ownerId !== undefined) all = all.filter((l) => l.ownerId === ownerId);
    if (q) all = all.filter((l) =>
      l.code.toLowerCase().includes(q) || l.url.toLowerCase().includes(q) ||
      l.title.toLowerCase().includes(q));
    all.sort((a, b) => sort === "clicks"
      ? b.clicks.length - a.clicks.length || b.createdAt.localeCompare(a.createdAt)
      : b.createdAt.localeCompare(a.createdAt));
    return all;
  }

  remove(code: string, ownerId?: string): boolean {
    if (ownerId !== undefined && !this.getOwned(code, ownerId)) return false;
    const ok = this.links.delete(code);
    if (ok) this.persist();
    return ok;
  }

  setActive(code: string, active: boolean, ownerId?: string): Link {
    const link = ownerId === undefined ? this.links.get(code) : this.getOwned(code, ownerId);
    if (!link) throw new LinkError("Link não encontrado.", 404);
    link.active = active;
    this.persist();
    return link;
  }

  /** Registra o clique e devolve o destino, ou lança LinkError com o motivo. */
  resolve(code: string, meta: { referrer?: string; userAgent?: string }, now = new Date()): Link {
    const link = this.links.get(code);
    if (!link) throw new LinkError("Esse link curto não existe.", 404);
    if (!link.active) throw new LinkError("Esse link foi desativado pelo dono.", 410);
    const stats = computeStats(link, now);
    if (stats.expired) throw new LinkError("Esse link expirou.", 410);
    if (stats.exhausted) throw new LinkError("Esse link atingiu o limite de cliques.", 410);
    const ua = parseUserAgent(meta.userAgent ?? "");
    link.clicks.push({
      at: now.toISOString(),
      referrer: referrerLabel(meta.referrer),
      ...ua,
    });
    this.persist();
    return link;
  }

  summary(now = new Date(), ownerId?: string) {
    const all = [...this.links.values()].filter(
      (l) => ownerId === undefined || l.ownerId === ownerId,
    );
    const today = dayKey(now.toISOString());
    const allClicks = all.flatMap((l) => l.clicks);
    return {
      totalLinks: all.length,
      activeLinks: all.filter((l) => l.active).length,
      totalClicks: allClicks.length,
      clicksToday: allClicks.filter((c) => dayKey(c.at) === today).length,
      topLink: all.length
        ? [...all].sort((a, b) => b.clicks.length - a.clicks.length)[0].code
        : null,
    };
  }

  /** Links de demonstração com cliques históricos, só pra tela não nascer vazia. */
  seedDemo(now = new Date()): void {
    if (this.links.size > 0) return;
    const demos: { alias: string; url: string; title: string; pattern: number[] }[] = [
      { alias: "portfolio", url: "https://victor-camara-portfolio.vercel.app", title: "Portfólio do Victor", pattern: [2, 4, 3, 6, 5, 8, 7] },
      { alias: "github", url: "https://github.com/VictorCamaraPereira", title: "GitHub", pattern: [1, 2, 2, 3, 4, 3, 5] },
      { alias: "curriculo", url: "https://www.linkedin.com", title: "LinkedIn (exemplo)", pattern: [0, 1, 3, 2, 4, 2, 3] },
    ];
    const refs = ["Direto", "google.com", "instagram.com", "linkedin.com", "whatsapp.com"];
    const uas = [
      "Mozilla/5.0 (Windows NT 10.0) Chrome/120.0 Safari/537.36",
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) Safari/604.1",
      "Mozilla/5.0 (Linux; Android 14) Chrome/120.0 Mobile Safari/537.36",
      "Mozilla/5.0 (X11; Linux x86_64) Firefox/121.0",
    ];
    let n = 0;
    for (const d of demos) {
      const link = this.create({ url: d.url, alias: d.alias, title: d.title }, now);
      link.demo = true;
      d.pattern.forEach((count, idx) => {
        const day = new Date(now.getTime() - (6 - idx) * 86400000);
        for (let i = 0; i < count; i++) {
          const at = new Date(day.getTime() - i * 3600000);
          link.clicks.push({
            at: at.toISOString(),
            referrer: refs[n % refs.length],
            ...parseUserAgent(uas[n % uas.length]),
          });
          n++;
        }
      });
    }
    this.persist();
  }
}
