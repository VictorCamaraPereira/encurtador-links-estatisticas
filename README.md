# Correio Curto — Encurtador de Links com Estatísticas

Encurtador de links completo em **Node.js + TypeScript**, sem framework web (só o módulo `http` nativo). Identidade visual de **etiqueta de correio/encomenda**: papel kraft, selo, carimbo vermelho e azul de correio.

## Como rodar

```bash
npm install
npm start        # compila e sobe em http://localhost:4101
npm test         # compila + roda os 57 testes (node:test)
```

Variáveis opcionais: `PORT` (padrão 4101), `DATA_FILE` (padrão `data/links.json`), `SEED_DEMO=0` (não cria os 3 links de demonstração).

## Funcionalidades

- Criar link curto com código automático (6 caracteres) ou **apelido personalizado**
- **Validade em dias** e **limite de cliques** opcionais
- Redirecionamento 302 em `/r/:codigo`, registrando cada clique
- Estatísticas por link: total, cliques hoje, gráfico dos últimos 7 dias, origens (referrer), aparelho/navegador/sistema, cliques restantes, estado (ativo/desativado/expirado/esgotado)
- Buscar, ordenar (recentes/mais clicados), copiar, testar, desativar/reativar e apagar
- **Conta + login no servidor**: senha com scrypt + salt (nunca texto puro),
  sessão de 7 dias em cookie HttpOnly (no arquivo fica só o hash do token).
  Cada conta só lista/vê/edita/apaga os **próprios links e estatísticas**;
  link de outro dono responde 404. O `/r/:codigo` continua público pra quem clica.
  Links demo/legados (pré-login) vão pra primeira conta criada.
- Persistência em arquivo JSON local (`{users, sessions, links}`; lê o formato
  antigo só-links); arquivo corrompido não derruba o servidor
- **Na Vercel**: função serverless (`api/index.js` + rewrites) com os dados num
  **Vercel Blob privado** conectado ao projeto (`encurtador-links-dados`, gru1;
  token injetado pela Vercel, nada de credencial no código). Uma entidade por
  blob (`correio/users|sessions|links/...`): cada requisição lê o estado,
  roda a mesma lógica e grava só o diff antes de responder — conta, sessão,
  links e estatísticas sobrevivem a deploy e cold start
- Validação séria: só http/https, sem credenciais embutidas, apelido com formato e nomes reservados bloqueados

## API

| Método | Rota | O que faz |
|---|---|---|
| POST | `/api/auth/register` | Cria conta `{name, email, password}` + cookie de sessão |
| POST | `/api/auth/login` | Entra `{email, password}` + cookie de sessão |
| POST | `/api/auth/logout` | Encerra a sessão |
| GET | `/api/auth/me` | Usuário da sessão (401 se não logado) |
| POST | `/api/links` | Cria link do dono logado `{url, alias?, title?, expiresInDays?, maxClicks?}` |
| GET | `/api/links?q=&sort=recent\|clicks` | Lista com estatísticas |
| GET | `/api/links/:codigo` | Detalhe + últimos 20 cliques |
| PATCH | `/api/links/:codigo` | `{active: true\|false}` |
| DELETE | `/api/links/:codigo` | Apaga link e estatísticas |
| GET | `/r/:codigo` | Redireciona (302) e conta o clique |
| GET | `/api/resumo` | Totais só do dono logado |
| GET | `/api/health` | Saúde do serviço |

Rotas de links/resumo exigem login (401 sem sessão; também aceita `Authorization: Bearer <token>`). Erros voltam como `{ "erro": "mensagem" }` com status 400/401/404/409/410/413 conforme o caso.

## Estrutura

```
src/auth.ts           scrypt + salt, sessão/cookie (Secure em HTTPS)
src/store.ts          regras de negócio + contas + snapshot (testável sem HTTP)
src/app.ts            rotas HTTP (handleRequest, reusado local e serverless)
src/server.ts         ponto de entrada local (arquivo JSON)
src/vercel-handler.ts entrada serverless: lê/grava o Blob privado por requisição
api/index.js          função da Vercel (todas as rotas via rewrites)
vercel.json           build, includeFiles do public/ e rewrites
public/               front (HTML/CSS/JS puro)
tests/                57 testes (inclui auth/isolamento e sobrevivência a nova instância)
```

## Limitações honestas

- Auth é demonstração: sem recuperação de senha e sem rate-limit de login
  (na Vercel vai por HTTPS e o cookie ganha `Secure`). Produção séria pede rate-limit.
- Blob não é banco relacional: cada requisição lista/lê as entidades (ok pra
  escala de portfólio, não pra milhões de links) e duas instâncias gravando a
  MESMA entidade no mesmo instante = última escrita vence (dois cliques
  simultâneos no mesmo link podem contar 1). Entidades diferentes não se
  atropelam e requisições da mesma instância são serializadas. Escala de
  verdade = Postgres. Se gravar no Blob falhar, a API responde 500 em vez de
  fingir sucesso.
- Estatística de aparelho/navegador é estimativa por user-agent.
