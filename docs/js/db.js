// Armazenamento no próprio celular (IndexedDB). Nada sai do aparelho.
const NOME = "shotlab", VERSAO = 1;
let conexao = null;

function abrir() {
  if (conexao) return conexao;
  conexao = new Promise((ok, erro) => {
    const req = indexedDB.open(NOME, VERSAO);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const loja of ["sessoes", "videos", "deteccoes", "miniaturas"]) {
        if (!db.objectStoreNames.contains(loja)) db.createObjectStore(loja, loja === "sessoes" ? { keyPath: "id" } : undefined);
      }
    };
    req.onsuccess = () => ok(req.result);
    req.onerror = () => erro(req.error);
  });
  return conexao;
}

async function tx(loja, modo, fn) {
  const db = await abrir();
  return new Promise((ok, erro) => {
    const t = db.transaction(loja, modo), st = t.objectStore(loja);
    let res;
    Promise.resolve(fn(st)).then((r) => { res = r; });
    t.oncomplete = () => ok(res && res.result !== undefined && res instanceof IDBRequest ? res.result : res);
    t.onerror = () => erro(t.error);
    t.onabort = () => erro(t.error || new Error("Transação abortada (espaço cheio?)"));
  });
}
const pedir = (req) => new Promise((ok, erro) => { req.onsuccess = () => ok(req.result); req.onerror = () => erro(req.error); });

export async function listarSessoes() {
  const db = await abrir();
  const todas = await pedir(db.transaction("sessoes").objectStore("sessoes").getAll());
  return todas.sort((a, b) => (a.id < b.id ? 1 : -1));
}
export async function obterSessao(id) {
  const db = await abrir();
  return pedir(db.transaction("sessoes").objectStore("sessoes").get(id));
}
export const salvarSessao = (s) => tx("sessoes", "readwrite", (st) => { st.put(s); });
export async function atualizarSessao(id, mudancas) {
  const s = await obterSessao(id);
  if (!s) return null;
  Object.assign(s, mudancas);
  await salvarSessao(s);
  return s;
}

export const salvarVideo = (id, blob) => tx("videos", "readwrite", (st) => { st.put(blob, id); });
export async function obterVideo(id) { const db = await abrir(); return pedir(db.transaction("videos").objectStore("videos").get(id)); }
export const salvarDeteccoes = (id, d) => tx("deteccoes", "readwrite", (st) => { st.put(d, id); });
export async function obterDeteccoes(id) { const db = await abrir(); return pedir(db.transaction("deteccoes").objectStore("deteccoes").get(id)); }
export const salvarMiniatura = (id, n, blob) => tx("miniaturas", "readwrite", (st) => { st.put(blob, `${id}#${n}`); });
export async function obterMiniatura(id, n) { const db = await abrir(); return pedir(db.transaction("miniaturas").objectStore("miniaturas").get(`${id}#${n}`)); }

export async function apagarSessao(id) {
  const db = await abrir();
  await new Promise((ok, erro) => {
    const t = db.transaction(["sessoes", "videos", "deteccoes", "miniaturas"], "readwrite");
    t.objectStore("sessoes").delete(id);
    t.objectStore("videos").delete(id);
    t.objectStore("deteccoes").delete(id);
    t.objectStore("miniaturas").delete(IDBKeyRange.bound(`${id}#`, `${id}#￿`));
    t.oncomplete = ok; t.onerror = () => erro(t.error);
  });
}
export async function apagarMiniaturas(id) {
  await tx("miniaturas", "readwrite", (st) => { st.delete(IDBKeyRange.bound(`${id}#`, `${id}#￿`)); });
}

/** Pede ao navegador para não apagar os dados quando faltar espaço. */
export async function pedirPersistencia() {
  try { if (navigator.storage && navigator.storage.persist) return await navigator.storage.persist(); } catch (_) {}
  return false;
}
export async function espaco() {
  try { if (navigator.storage && navigator.storage.estimate) return await navigator.storage.estimate(); } catch (_) {}
  return null;
}
