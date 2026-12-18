// Função serverless da Vercel: toda rota (página, API e /r/:codigo) cai aqui.
// A lógica é a mesma do servidor local; a persistência é o Vercel Blob privado.
module.exports = require("../dist/vercel-handler.js").handler;
