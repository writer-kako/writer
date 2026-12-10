/**
 * Sincronização com o Firestore: users/{uid}/docs/{docId}.
 * Escuta os eventos do editor (kako:document-saved / kako:document-removed)
 * e expõe `window.CalishNuvem.syncNow` para o restante da interface.
 *
 * Segurança:
 *  - tudo que vem da nuvem é validado e sanitizado antes de ir para o aparelho;
 *  - os dados locais carregam o dono (syncOwner): documentos de outra conta
 *    nunca são enviados para a conta que acabou de entrar.
 */
import { db, collection, doc, setDoc, getDocs, deleteDoc, query, orderBy, limit } from './firebase.js';
import { onAuthChange, getCurrentUser } from './auth.js';

const SAVE_DEBOUNCE_MS = 1000;
const MAX_DOC_BYTES = 900 * 1024; // limite do Firestore é 1 MiB por documento
const MAX_ID_LENGTH = 128;
const MAX_REMOTE_DOCS = 500;

const { STORAGE_KEYS, storage } = Kako;

const saveTimers = new Map(); // um timer por documento (antes, um timer global perdia saves)
const warnedTooLarge = new Set();
let syncPromise = null;

const docsRef = uid => collection(db, 'users', uid, 'docs');
const safeId = id => String(id || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, MAX_ID_LENGTH);
const timeOf = item => Date.parse(item?.savedAt || item?.syncedAt || 0) || 0;
const isPlainObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const cleanString = (value, max) => (typeof value === 'string' ? value.slice(0, max) : '');

/** Aceita só o formato esperado e sanitiza o HTML: a nuvem não é uma fonte confiável. */
function normalizeRemoteDoc(id, data) {
    const cleanId = safeId(id);
    if (!cleanId || !isPlainObject(data)) return null;

    const contentHtml = typeof data.contentHtml === 'string' ? Kako.sanitizeHtml(data.contentHtml) : '';
    if (!contentHtml) return null;

    return {
        id: cleanId,
        title: cleanString(data.title, 200) || 'Documento',
        savedAt: cleanString(data.savedAt, 40),
        syncedAt: cleanString(data.syncedAt, 40),
        theme: cleanString(data.theme, 30) || 'auto',
        settings: isPlainObject(data.settings) ? data.settings : {},
        vocabulary: isPlainObject(data.vocabulary) ? data.vocabulary : {},
        counters: isPlainObject(data.counters) ? data.counters : {},
        contentHtml
    };
}

function toCloudPayload(payload, uid) {
    const { contentCales, ...rest } = payload; // contentCales é derivável de contentHtml
    return { ...rest, id: safeId(payload.id), uid, syncedAt: new Date().toISOString() };
}

async function saveDoc(payload) {
    const user = getCurrentUser();
    if (!user || !payload?.contentHtml) return null;

    const data = toCloudPayload(payload, user.uid);
    if (!data.id) return null;

    const size = new Blob([JSON.stringify(data)]).size;
    if (size > MAX_DOC_BYTES) {
        if (!warnedTooLarge.has(data.id)) {
            warnedTooLarge.add(data.id);
            Kako.showToast('Documento grande demais para a nuvem (remova mídias embutidas).', { error: true, duration: 5000 });
        }
        return null;
    }

    await setDoc(doc(docsRef(user.uid), data.id), data, { merge: true });
    return data;
}

function scheduleSaveDoc(payload, delay = SAVE_DEBOUNCE_MS) {
    if (!getCurrentUser() || !payload?.id) return;

    clearTimeout(saveTimers.get(payload.id));
    saveTimers.set(
        payload.id,
        setTimeout(() => {
            saveTimers.delete(payload.id);
            saveDoc(payload).catch(err => console.warn('[Nuvem]', err.message));
        }, delay)
    );
}

async function listDocs() {
    const user = getCurrentUser();
    if (!user) return [];
    const snap = await getDocs(query(docsRef(user.uid), orderBy('savedAt', 'desc'), limit(MAX_REMOTE_DOCS)));
    return snap.docs.map(d => normalizeRemoteDoc(d.id, d.data())).filter(Boolean);
}

async function removeDoc(docId) {
    const user = getCurrentUser();
    const id = safeId(docId);
    if (!user || !id) return;

    clearTimeout(saveTimers.get(docId));
    saveTimers.delete(docId);
    await deleteDoc(doc(docsRef(user.uid), id));
}

function readTombstones() {
    const list = storage.getJSON(STORAGE_KEYS.docsDeleted, []);
    return new Set(Array.isArray(list) ? list.filter(id => typeof id === 'string') : []);
}

function writeTombstones(set) {
    if (set.size) {
        storage.setJSON(STORAGE_KEYS.docsDeleted, [...set]);
    } else {
        storage.remove(STORAGE_KEYS.docsDeleted);
    }
}

async function runSync() {
    const user = getCurrentUser();
    if (!user) return [];

    const remoteDocs = await listDocs();

    // Os dados locais pertencem a outra conta? Então não sobem para esta: são descartados.
    const owner = storage.get(STORAGE_KEYS.syncOwner);
    const foreign = Boolean(owner) && owner !== user.uid;
    if (foreign) Kako.clearAccountLocalData();
    storage.set(STORAGE_KEYS.syncOwner, user.uid);

    const localDocs = foreign ? [] : window.obterDocumentosLocais?.() || [];
    const tombstones = foreign ? new Set() : readTombstones();

    // 1) Remoções feitas offline: apaga na nuvem e não deixa o documento "ressuscitar".
    const pendingDeletes = [...tombstones].map(async id => {
        try {
            await removeDoc(id);
            tombstones.delete(id);
        } catch (err) {
            console.warn('[Nuvem] Remoção pendente:', err.message);
        }
    });
    await Promise.all(pendingDeletes);
    writeTombstones(tombstones);

    // 2) Mescla: vence a versão mais recente; a local mais nova sobe para a nuvem.
    const merged = new Map();
    localDocs.forEach(item => item?.id && !tombstones.has(item.id) && merged.set(item.id, item));

    const uploads = [];
    remoteDocs.forEach(remote => {
        if (tombstones.has(remote.id)) return;
        const local = merged.get(remote.id);

        if (!local || timeOf(remote) >= timeOf(local)) {
            merged.set(remote.id, remote);
        } else if (local.contentHtml) {
            uploads.push(saveDoc(local).catch(err => console.warn('[Nuvem]', err.message)));
        }
    });

    // Documentos que só existem localmente (criados offline) também sobem.
    const remoteIds = new Set(remoteDocs.map(d => d.id));
    merged.forEach((item, id) => {
        if (!remoteIds.has(id) && item.contentHtml) {
            uploads.push(saveDoc(item).catch(err => console.warn('[Nuvem]', err.message)));
        }
    });
    await Promise.all(uploads);

    const list = [...merged.values()].sort((a, b) => timeOf(b) - timeOf(a));
    window.salvarDocumentosLocais?.(list);
    window.renderizarListaDocumentos?.(list);

    if (foreign) {
        // O editor ainda mostra o texto da conta anterior: recarrega vazio.
        const flow = document.getElementById('doc-flow');
        if (flow) {
            flow.innerHTML = '';
            window.location.reload();
        }
    }
    return list;
}

/** Sincroniza agora; chamadas simultâneas compartilham a mesma operação. */
function syncNow() {
    if (!getCurrentUser()) return Promise.resolve([]);
    if (!syncPromise) {
        syncPromise = runSync().finally(() => {
            syncPromise = null;
        });
    }
    return syncPromise;
}

document.addEventListener('kako:document-saved', e => scheduleSaveDoc(e.detail));
document.addEventListener('kako:document-removed', e => {
    removeDoc(e.detail?.id)
        .then(() => {
            const tombstones = readTombstones();
            tombstones.delete(e.detail?.id);
            writeTombstones(tombstones);
        })
        .catch(err => console.warn('[Nuvem] Remoção adiada:', err.message));
});

onAuthChange(user => {
    if (user) syncNow().catch(err => console.warn('[Nuvem]', err.message));
});

// Só o necessário fica no escopo global.
window.CalishNuvem = Object.freeze({ syncNow });

export { saveDoc, listDocs, removeDoc, syncNow };
