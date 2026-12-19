# Correio Curto — Encurtador de Links com Estatísticas

Encurtador de links em **Node.js + TypeScript**, sem framework web: usa só o módulo `http` nativo. O visual segue o tema de etiqueta de correio/encomenda, com papel kraft, selo e carimbos vermelho e azul.

## Como rodar

```bash
npm install
npm start        # compila e sobe em http://localhost:4101
npm test         # compila + roda os 57 testes (node:test)
```

Variáveis opcionais: `PORT` (padrão 4101), `DATA_FILE` (padrão `data/links.json`) e `SEED_DEMO=0` (não cria os 3 links de demonstração).

## O que faz

- Cria link curto com código automático de 6 caracteres ou **apelido personalizado**
- Aceita **validade em dias** e **limite de cliques**, os dois opcionais
- Redireciona com 302 em `/r/:codigo` e registra cada clique
- Mostra estatísticas por link: total, cliques de hoje, gráfico dos últimos 7 dias, origens (referrer), aparelho/navegador/sistema, cliques restantes e estado (ativo, desativado, expirado ou esgotado)
- Permite buscar, ordenar (recentes ou mais clicados), copiar, testar, desativar/reativar e apagar
- Tem **conta e login no servidor**: senha guardada com scrypt + salt, nunca em texto puro, e sessão de 7 dias em cookie HttpOnly (no arquivo fica só o hash do token). Cada conta só lista, vê, edita e apaga os **próprios links e estatísticas**; link de outro dono responde 404. O `/r/:codigo` continua público pra quem clica. Links demo/legados, de antes do login, vão pra primeira conta criada.
- Local, os dados ficam em arquivo JSON (`{users, sessions, links}`; o formato antigo, só com links, também é lido). Arquivo corrompido não derruba o servidor.
- **Na Vercel**, roda como função serverless (`api/index.js` + rewrites), com os dados num **Vercel Blob privado** conectado ao projeto (`encurtador-links-dados`, gru1; o token é injetado pela Vercel, sem credencial no código). É uma entidade por blob (`correio/users|sessions|links/...`): cada requisição lê o estado, roda a mesma lógica e grava só o que mudou antes de responder. Assim, conta, sessão, links e estatísticas sobrevivem a deploy e cold start.
- Validação: só aceita http/https, sem credenciais embutidas na URL, e o apelido precisa seguir o formato definido, com nomes reservados bloqueados.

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

As rotas de links e resumo exigem login (401 sem sessão; também aceita `Authorization: Bearer <token>`). Os erros voltam como `{ "erro": "mensagem" }`, com status 400/401/404/409/410/413 conforme o caso.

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

## Limitações

- A autenticação é de demonstração: não tem recuperação de senha nem rate-limit de login (na Vercel vai por HTTPS e o cookie ganha `Secure`). Pra produção de verdade, precisa de rate-limit.
- Blob não é banco relacional: cada requisição lista e lê as entidades, o que funciona bem na escala de portfólio, mas não pra milhões de links. Se duas instâncias gravarem a mesma entidade no mesmo instante, a última escrita vence — dois cliques simultâneos no mesmo link podem contar como 1. Entidades diferentes não se atropelam, e as requisições da mesma instância são serializadas. Pra escala maior, o caminho é Postgres. Se a gravação no Blob falhar, a API responde 500 em vez de fingir sucesso.
- A estatística de aparelho e navegador é uma estimativa feita a partir do user-agent.
