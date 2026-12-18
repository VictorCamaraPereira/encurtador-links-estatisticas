/**
 * Conta + login no servidor local (sem serviço externo).
 * - Senha: scrypt (crypto nativo) com salt aleatório por conta, nunca texto puro.
 * - Sessão: token aleatório de 32 bytes no cookie HttpOnly; no arquivo fica
 *   só o SHA-256 dele, com validade de 7 dias.
 */
import { createHash, randomBytes, scryptSync, timingSafeEqual } from "crypto";
import { LinkError } from "./store";

export interface User {
  id: string;
  name: string;
  email: string;
  createdAt: string;
  salt: string; // hex
  hash: string; // hex do scrypt
}

export interface Session {
  tokenHash: string; // sha256 hex do token
  userId: string;
  expiresAt: string; // ISO
}

export const SESSION_COOKIE = "correio_sessao";
export const SESSION_DAYS = 7;

export function normalizeEmail(email: unknown): string {
  return typeof email === "string" ? email.trim().toLowerCase() : "";
}

export function validateCredentials(name: unknown, email: unknown, password: unknown): void {
  if (name !== null && (typeof name !== "string" || name.trim().length < 2))
    throw new LinkError("Informe seu nome (mínimo 2 letras).");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(normalizeEmail(email)))
    throw new LinkError("E-mail inválido. Confere aí, mano.");
  if (typeof password !== "string" || password.length < 8)
    throw new LinkError("Senha precisa ter pelo menos 8 caracteres.");
}

export function hashPassword(password: string): { salt: string; hash: string } {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return { salt: salt.toString("hex"), hash: hash.toString("hex") };
}

export function verifyPassword(password: string, saltHex: string, hashHex: string): boolean {
  const expected = Buffer.from(hashHex, "hex");
  const actual = scryptSync(password, Buffer.from(saltHex, "hex"), expected.length, {
    N: 16384, r: 8, p: 1,
  });
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function newSessionToken(): string {
  return randomBytes(32).toString("base64url");
}

export function sessionTokenHash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function sessionCookie(token: string, secure = false): string {
  return `${SESSION_COOKIE}=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${secure ? "; Secure" : ""}`;
}

export function clearSessionCookie(secure = false): string {
  return `${SESSION_COOKIE}=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0${secure ? "; Secure" : ""}`;
}

export function tokenFromRequest(headers: {
  cookie?: string;
  authorization?: string;
}): string | null {
  const auth = headers.authorization;
  if (auth && auth.startsWith("Bearer ")) return auth.slice(7).trim() || null;
  const cookie = headers.cookie;
  if (!cookie) return null;
  for (const part of cookie.split(";")) {
    const [k, ...rest] = part.trim().split("=");
    if (k === SESSION_COOKIE) return rest.join("=") || null;
  }
  return null;
}

export function publicUser(user: User) {
  return { id: user.id, name: user.name, email: user.email, createdAt: user.createdAt };
}
