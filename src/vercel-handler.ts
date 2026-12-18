/**
 * Entrada serverless (Vercel) — persistência de verdade, sem fingir.
 *
 * O filesystem da função é efêmero, então o JSON local não sobreviveria a
 * deploy/cold start. Aqui os dados moram num Vercel Blob PRIVADO conectado
 * ao projeto (env BLOB_READ_WRITE_TOKEN injetada pela própria Vercel):
 *   correio/users/<id>.json        uma conta por blob
 *   correio/sessions/<hash>.json   uma sessão por blob (só o hash do token)
 *   correio/links/<codigo>.json    um link (com cliques/estatísticas) por blob
 *
 * A cada requisição: lê o estado atual do Blob, roda a MESMA lógica do
 * servidor local (handleRequest + LinkStore) e, antes de responder, grava
 * só as entidades que mudaram (diff) e apaga as removidas. Se a gravação
 * falhar, a resposta vira 500 — nunca "sucesso" sem ter persistido.
 * Requisições da mesma instância são serializadas (mutex).
 *
 * Limitação honesta: Blob não é banco relacional. Duas instâncias gravando
 * a MESMA entidade no mesmo instante = última escrita vence (ex.: dois
 * cliques simultâneos no mesmo link podem contar 1). Entidades diferentes
 * não se atropelam. Pra escala de verdade seria Postgres.
 */
import * as http from "http";
import { del, get, list, put } from "@vercel/blob";
import { LinkStore, type PersistedV2 } from "./store";
import { handleRequest } from "./app";

const PREFIX = "correio/";

export interface BlobBackend {
  listAll(prefix: string): Promise<string[]>;
  read(pathname: string): Promise<string | null>;
  write(pathname: string, body: string): Promise<void>;
  remove(pathnames: string[]): Promise<void>;
}

export const vercelBlobBackend: BlobBackend = {
  async listAll(prefix) {
    const out: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await list({ prefix, limit: 1000, cursor });
      out.push(...page.blobs.map((b) => b.pathname));
      cursor = page.hasMore ? page.cursor : undefined;
    } while (cursor);
    return out;
  },
  async read(pathname) {
    const result = await get(pathname, { access: "private" });
    if (!result || result.statusCode !== 200 || !result.stream) return null;
    return await new Response(result.stream as never).text();
  },
  async write(pathname, body) {
    await put(pathname, body, {
      access: "private",
      addRandomSuffix: false,
      allowOverwrite: true,
      contentType: "application/json",
      cacheControlMaxAge: 60,
    });
  },
  async remove(pathnames) {
    if (pathnames.length) await del(pathnames);
  },
};

/** Snapshot -> mapa pathname -> JSON (uma entidade por blob). */
export function snapshotToEntities(data: PersistedV2): Map<string, string> {
  const map = new Map<string, string>();
  for (const u of data.users) map.set(`${PREFIX}users/${u.id}.json`, JSON.stringify(u));
  for (const s of data.sessions) map.set(`${PREFIX}sessions/${s.tokenHash}.json`, JSON.stringify(s));
  for (const l of data.links) map.set(`${PREFIX}links/${l.code}.json`, JSON.stringify(l));
  return map;
}

export function entitiesToSnapshot(entities: Map<string, string>): PersistedV2 {
  const data: PersistedV2 = { users: [], sessions: [], links: [] };
  for (const [pathname, raw] of entities) {
    try {
      const parsed = JSON.parse(raw);
      if (pathname.startsWith(`${PREFIX}users/`)) data.users.push(parsed);
      else if (pathname.startsWith(`${PREFIX}sessions/`)) data.sessions.push(parsed);
      else if (pathname.startsWith(`${PREFIX}links/`)) data.links.push(parsed);
    } catch {
      // entidade corrompida é ignorada, não derruba o serviço inteiro
    }
  }
  return data;
}

async function loadEntities(backend: BlobBackend): Promise<Map<string, string>> {
  const pathnames = await backend.listAll(PREFIX);
  const entries = await Promise.all(
    pathnames.map(async (p) => [p, await backend.read(p)] as const),
  );
  const map = new Map<string, string>();
  for (const [p, raw] of entries) if (raw !== null) map.set(p, raw);
  return map;
}

async function persistDiff(
  backend: BlobBackend, before: Map<string, string>, after: Map<string, string>,
): Promise<void> {
  const writes: Promise<void>[] = [];
  for (const [pathname, raw] of after) {
    if (before.get(pathname) !== raw) writes.push(backend.write(pathname, raw));
  }
  const removed = [...before.keys()].filter((p) => !after.has(p));
  await Promise.all(writes);
  await backend.remove(removed);
}

/** Resposta tamponada: só vai pro cliente depois de persistir. */
class BufferedResponse {
  status = 200;
  headers: Record<string, string> = {};
  body: Buffer = Buffer.alloc(0);
  writeHead(status: number, headers: Record<string, string> = {}): this {
    this.status = status;
    this.headers = { ...headers };
    return this;
  }
  end(data?: string | Buffer): void {
    if (data !== undefined) this.body = Buffer.isBuffer(data) ? data : Buffer.from(data);
  }
}

export function createVercelHandler(backend: BlobBackend = vercelBlobBackend) {
  let queue: Promise<void> = Promise.resolve();
  const run = async (req: http.IncomingMessage, res: http.ServerResponse): Promise<void> => {
    try {
      const before = await loadEntities(backend);
      const store = LinkStore.fromSnapshot(entitiesToSnapshot(before));
      if (before.size === 0 && process.env.SEED_DEMO !== "0") store.seedDemo();
      const buffered = new BufferedResponse();
      await handleRequest(store, req, buffered as unknown as http.ServerResponse);
      await persistDiff(backend, before, snapshotToEntities(store.snapshot()));
      res.writeHead(buffered.status, buffered.headers);
      res.end(buffered.body);
    } catch (err) {
      console.error("Falha de persistência/leitura no Blob:", err);
      if (!res.headersSent) {
        res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
      }
      res.end(JSON.stringify({ erro: "Falha ao persistir os dados. Tenta de novo, mano." }));
    }
  };
  return (req: http.IncomingMessage, res: http.ServerResponse): Promise<void> => {
    const current = queue.then(() => run(req, res));
    queue = current.catch(() => undefined);
    return current;
  };
}

export const handler = createVercelHandler();
export default handler;
