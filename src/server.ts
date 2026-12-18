import * as path from "path";
import { LinkStore } from "./store";
import { createApp } from "./app";

const port = Number(process.env.PORT ?? 4101);
const dataFile = process.env.DATA_FILE ?? path.join(__dirname, "..", "data", "links.json");
const store = new LinkStore(dataFile);
if (process.env.SEED_DEMO !== "0") store.seedDemo();

createApp(store).listen(port, () => {
  console.log(`Encurtador de links rodando em http://localhost:${port}`);
  console.log(`Dados em ${dataFile} (${store.size} link(s))`);
});
