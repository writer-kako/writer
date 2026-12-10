'use strict';

/**
 * Gaveta de documentos salvos (lista local + rodapé de conta).
 * Comunicação com a nuvem (nuvem.js) por eventos:
 *   - kako:document-saved   { detail: payload }
 *   - kako:document-removed { detail: { id } }
 */
(function () {
    const { STORAGE_KEYS, storage, DEFAULT_AVATAR } = Kako;

    let docsClockInterval = null;

    /* ---------- relógio ---------- */

    function formatClock(now = new Date()) {
        const { pad2 } = Kako;
        const time = `${pad2(now.getHours())}:${pad2(now.getMinutes())}:${pad2(now.getSeconds())}`;
        const date = `${pad2(now.getDate())}/${pad2(now.getMonth() + 1)}/${now.getFullYear()}`;
        return `${time} | ${date}`;
    }

    function updateDocsClock() {
        const el = document.getElementById('docs-clock');
        if (el) el.textContent = formatClock();
    }

    function startDocsClock() {
        updateDocsClock();
        stopDocsClock();
        docsClockInterval = setInterval(updateDocsClock, 1000);
    }

    function stopDocsClock() {
        if (docsClockInterval !== null) {
            clearInterval(docsClockInterval);
            docsClockInterval = null;
        }
    }

    /* ---------- armazenamento ---------- */

    function getSavedDocuments() {
        const list = storage.getJSON(STORAGE_KEYS.docs, []);
        return Array.isArray(list) ? list : [];
    }

    function setSavedDocuments(docs) {
        if (!storage.setJSON(STORAGE_KEYS.docs, docs)) {
            Kako.showToast('Armazenamento do navegador cheio: não foi possível salvar.', { error: true });
        }
    }

    const getActiveDocId = () => storage.get(STORAGE_KEYS.activeDocId) || null;

    function setActiveDocId(id) {
        if (id) {
            storage.set(STORAGE_KEYS.activeDocId, id);
        } else {
            storage.remove(STORAGE_KEYS.activeDocId);
        }
    }

    /** IDs removidos localmente que ainda precisam ser removidos da nuvem. */
    function markDeleted(id) {
        const list = storage.getJSON(STORAGE_KEYS.docsDeleted, []);
        if (Array.isArray(list) && !list.includes(id)) {
            storage.setJSON(STORAGE_KEYS.docsDeleted, [...list, id]);
        }
    }

    /* ---------- conteúdo ---------- */

    function isBlankHtml(html) {
        if (!html) return true;
        const temp = document.createElement('div');
        temp.innerHTML = Kako.sanitizeHtml(html);
        return !temp.textContent.trim() && !temp.querySelector('img, video, audio, hr, table');
    }

    function extractDocTitle(html) {
        const temp = document.createElement('div');
        temp.innerHTML = Kako.sanitizeHtml(html);

        const heading = temp.querySelector('h1, h2, h3, h4, h5, h6');
        const headingText = heading?.textContent.trim();
        if (headingText) return headingText.slice(0, 40);

        const firstLine = (temp.textContent || '')
            .split('\n')
            .map(line => line.replace(/^#+\s*/, '').trim())
            .find(Boolean);

        return firstLine ? firstLine.slice(0, 40) : 'Documento';
    }

    function buildDocPayload(html, id = getActiveDocId() || `doc_${Date.now()}`) {
        const cleanHtml = Kako.sanitizeHtml((html || '').trim());

        return {
            id,
            title: extractDocTitle(cleanHtml),
            savedAt: new Date().toISOString(),
            theme: typeof getThemePreference === 'function' ? getThemePreference() : 'auto',
            settings: {
                autocap: typeof getSetting === 'function' ? getSetting('autocap') : false,
                autolink: typeof getSetting === 'function' ? getSetting('autolink') : false
            },
            vocabulary: typeof getVocabulary === 'function' ? getVocabulary() : {},
            counters: typeof getCounters === 'function' ? getCounters() : {},
            contentCales: typeof htmlToCales === 'function' ? htmlToCales(cleanHtml).trim() : cleanHtml,
            contentHtml: cleanHtml
        };
    }

    function downloadDocJSON(payload) {
        const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const safeName =
            (payload.title || 'documento')
                .toLowerCase()
                .normalize('NFD')
                .replace(/[̀-ͯ]/g, '')
                .replace(/[^a-z0-9_-]+/g, '-')
                .replace(/^-+|-+$/g, '') || 'documento';

        const a = document.createElement('a');
        a.href = url;
        a.download = `${safeName}-${new Date().toISOString().slice(0, 10)}.json`;
        document.body.appendChild(a);
        a.click();
        a.remove();

        setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    function hasUnsavedChanges(html) {
        const cleanHtml = Kako.sanitizeHtml((html || '').trim());
        if (isBlankHtml(cleanHtml)) return false;

        const activeId = getActiveDocId();
        if (!activeId) return true;

        const current = getSavedDocuments().find(d => d.id === activeId);
        return !current || (current.contentHtml || '').trim() !== cleanHtml;
    }

    function exportCurrentDocJSON(html) {
        const payload = buildDocPayload(html);
        downloadDocJSON(payload);
        return payload;
    }

    /**
     * Salva/atualiza o documento ativo na lista local.
     * Só renova `savedAt` quando o conteúdo realmente mudou — assim um aparelho
     * com texto antigo não "ganha" da nuvem apenas por abrir o app.
     */
    function syncDocumentHtml(html, downloadJson = false) {
        const cleanHtml = Kako.sanitizeHtml((html || '').trim());
        if (isBlankHtml(cleanHtml)) return null;

        const docs = getSavedDocuments();
        const activeId = getActiveDocId();
        const existingIndex = activeId ? docs.findIndex(d => d.id === activeId) : -1;
        const existing = existingIndex >= 0 ? docs[existingIndex] : null;

        const unchanged = existing && (existing.contentHtml || '').trim() === cleanHtml;
        const payload = unchanged ? existing : buildDocPayload(cleanHtml, activeId || undefined);

        if (!unchanged) {
            if (existingIndex >= 0) {
                docs[existingIndex] = payload;
            } else {
                docs.unshift(payload);
            }
            setSavedDocuments(docs);
            document.dispatchEvent(new CustomEvent('kako:document-saved', { detail: payload }));
        }

        setActiveDocId(payload.id);
        if (downloadJson) downloadDocJSON(payload);

        renderDocumentsList(unchanged ? docs : getSavedDocuments());
        return payload;
    }

    function upsertCurrentDocument(downloadJson = false) {
        const flow = typeof getFlowElement === 'function' ? getFlowElement() : document.getElementById('doc-flow');
        return flow ? syncDocumentHtml(flow.innerHTML, downloadJson) : null;
    }

    /* ---------- ações ---------- */

    function loadIntoEditor(html) {
        if (typeof restoreDocument === 'function') {
            restoreDocument(html);
        } else {
            const flow = document.getElementById('doc-flow');
            if (flow) flow.innerHTML = Kako.sanitizeHtml(html || '');
            storage.set(STORAGE_KEYS.doc, Kako.sanitizeHtml(html || ''));
        }
    }

    function createNewDocument() {
        upsertCurrentDocument(true);

        setActiveDocId(null);
        storage.remove(STORAGE_KEYS.doc);
        loadIntoEditor('');

        renderDocumentsList();
        closeDrawer();
        document.getElementById('doc-flow')?.focus({ preventScroll: true });
    }

    function openSavedDocument(docId) {
        if (getActiveDocId() !== docId) upsertCurrentDocument(false);

        const target = getSavedDocuments().find(d => d.id === docId);
        if (!target) return;

        setActiveDocId(target.id);
        loadIntoEditor(target.contentHtml || '');
        renderDocumentsList();
        closeDrawer();
    }

    function removeDocumentById(docId) {
        const docs = getSavedDocuments().filter(d => d.id !== docId);
        setSavedDocuments(docs);
        markDeleted(docId);

        if (getActiveDocId() === docId) {
            setActiveDocId(null);
            storage.remove(STORAGE_KEYS.doc);
            loadIntoEditor('');
        }

        document.dispatchEvent(new CustomEvent('kako:document-removed', { detail: { id: docId } }));
        renderDocumentsList(docs);
    }

    function deleteSavedDocument(docId, event) {
        event.stopPropagation();

        const target = getSavedDocuments().find(d => d.id === docId);
        const title = target?.title || 'este documento';
        if (!confirm(`Tem certeza de que deseja apagar "${title}"?`)) return;

        removeDocumentById(docId);
    }

    /** Usado por `!delete`: apaga o documento em edição. */
    function deleteActiveDocument() {
        const activeId = getActiveDocId();
        if (activeId) {
            removeDocumentById(activeId);
        } else {
            storage.remove(STORAGE_KEYS.doc);
            loadIntoEditor('');
        }
    }

    /* ---------- rodapé de conta ---------- */

    function formatShortLabel(text) {
        const clean = String(text || '').trim();
        return clean.length > 14 ? `${clean.slice(0, 11)}...` : clean;
    }

    function updateAccountFooter(user) {
        const cta = document.getElementById('docs-cloud-cta');
        if (!cta) return;

        const activeUser = user !== undefined ? user : window.CalishAuth?.getUser?.() || null;
        cta.replaceChildren();

        if (!activeUser) {
            const link = document.createElement('a');
            link.href = 'login.html';
            link.textContent = 'Crie uma conta';
            cta.append(link, ' para salvar seus documentos na nuvem!');
            return;
        }

        const row = document.createElement('div');
        row.className = 'docs-account-row';

        const profile = document.createElement('a');
        profile.href = 'conta.html';
        profile.className = 'docs-account-link';
        profile.title = `Gerenciar conta${activeUser.email ? ` (${activeUser.email})` : ''}`;

        const avatar = document.createElement('img');
        avatar.className = 'docs-account-avatar';
        avatar.alt = 'Avatar';
        avatar.referrerPolicy = 'no-referrer';
        avatar.src = Kako.getAvatar(activeUser.uid);
        avatar.addEventListener('error', () => {
            avatar.src = DEFAULT_AVATAR;
        }, { once: true });

        const label = document.createElement('span');
        label.className = 'docs-account-label';
        label.textContent = formatShortLabel(activeUser.displayName || activeUser.email || activeUser.uid);

        profile.append(avatar, label);

        const logout = document.createElement('button');
        logout.type = 'button';
        logout.className = 'docs-account-logout';
        logout.textContent = 'Sair';
        logout.addEventListener('click', e => {
            e.preventDefault();
            e.stopPropagation();
            window.CalishAuth?.logout?.().catch(() => Kako.showToast('Não foi possível sair agora.', { error: true }));
        });

        row.append(profile, logout);
        cta.appendChild(row);
    }

    /* ---------- lista ---------- */

    function renderDocumentsList(customDocs) {
        const listEl = document.getElementById('saved-docs-list');
        if (!listEl) return;

        const docs = Array.isArray(customDocs) ? customDocs : getSavedDocuments();
        const activeId = getActiveDocId();
        listEl.replaceChildren();

        if (!docs.length) {
            const empty = document.createElement('p');
            empty.className = 'docs-empty-msg';
            empty.textContent = 'Sem documentos para listar :/';
            listEl.appendChild(empty);
            return;
        }

        const fragment = document.createDocumentFragment();
        docs.forEach(doc => {
            const item = document.createElement('div');
            item.className = `saved-doc-item${doc.id === activeId ? ' active' : ''}`;
            item.setAttribute('role', 'button');
            item.tabIndex = 0;

            const title = document.createElement('span');
            title.className = 'saved-doc-title';
            title.textContent = doc.title || 'Documento';

            const del = document.createElement('button');
            del.type = 'button';
            del.className = 'saved-doc-del';
            del.title = 'Remover da lista';
            del.setAttribute('aria-label', `Apagar ${doc.title || 'documento'}`);
            del.textContent = '×';
            del.addEventListener('click', e => deleteSavedDocument(doc.id, e));
            del.addEventListener('keydown', e => e.stopPropagation());

            item.addEventListener('click', () => openSavedDocument(doc.id));
            item.addEventListener('keydown', e => {
                if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    openSavedDocument(doc.id);
                }
            });

            item.append(title, del);
            fragment.appendChild(item);
        });
        listEl.appendChild(fragment);
    }

    /* ---------- gaveta ---------- */

    function isDrawerOpen() {
        return document.getElementById('docs-drawer')?.classList.contains('open') || false;
    }

    function setDrawerState(open) {
        const drawer = document.getElementById('docs-drawer');
        const backdrop = document.getElementById('docs-backdrop');
        const menuBtn = document.getElementById('docs-menu-btn');
        if (!drawer || !backdrop) return;

        drawer.classList.toggle('open', open);
        backdrop.classList.toggle('open', open);
        drawer.inert = !open;
        drawer.setAttribute('aria-hidden', String(!open));
        menuBtn?.setAttribute('aria-expanded', String(open));
    }

    function openDrawer() {
        upsertCurrentDocument(false);
        renderDocumentsList();
        updateAccountFooter();
        setDrawerState(true);
        startDocsClock();
        window.CalishNuvem?.syncNow?.().catch(() => {});
    }

    function closeDrawer() {
        stopDocsClock();
        setDrawerState(false);
    }

    function injectUI() {
        if (!document.body || document.getElementById('docs-menu-btn')) return;

        const menuBtn = document.createElement('button');
        menuBtn.id = 'docs-menu-btn';
        menuBtn.className = 'docs-menu-btn no-print';
        menuBtn.type = 'button';
        menuBtn.setAttribute('aria-label', 'Abrir documentos salvos');
        menuBtn.setAttribute('aria-controls', 'docs-drawer');
        menuBtn.setAttribute('aria-expanded', 'false');
        menuBtn.textContent = '☰';

        const backdrop = document.createElement('div');
        backdrop.id = 'docs-backdrop';
        backdrop.className = 'docs-backdrop no-print';

        const drawer = document.createElement('aside');
        drawer.id = 'docs-drawer';
        drawer.className = 'docs-drawer no-print';
        drawer.setAttribute('aria-label', 'Documentos salvos');

        const clock = document.createElement('div');
        clock.id = 'docs-clock';
        clock.className = 'docs-clock';

        const header = document.createElement('div');
        header.className = 'docs-drawer-header';

        const title = document.createElement('span');
        title.className = 'docs-drawer-title';
        title.textContent = 'Documentos salvos:';

        const newBtn = document.createElement('button');
        newBtn.type = 'button';
        newBtn.id = 'docs-new-btn';
        newBtn.className = 'docs-new-btn';
        newBtn.title = 'Salvar atual em JSON e criar novo';
        newBtn.setAttribute('aria-label', 'Novo documento');
        newBtn.textContent = '+';

        header.append(title, newBtn);

        const list = document.createElement('div');
        list.id = 'saved-docs-list';
        list.className = 'saved-docs-list';

        const cloudCta = document.createElement('div');
        cloudCta.id = 'docs-cloud-cta';
        cloudCta.className = 'docs-cloud-cta';

        drawer.append(clock, header, list, cloudCta);
        document.body.append(menuBtn, backdrop, drawer);

        setDrawerState(false);
        updateDocsClock();
        updateAccountFooter();

        menuBtn.addEventListener('click', e => {
            e.stopPropagation();
            if (isDrawerOpen()) {
                closeDrawer();
            } else {
                openDrawer();
            }
        });
        backdrop.addEventListener('click', closeDrawer);
        newBtn.addEventListener('click', createNewDocument);
        document.addEventListener('keydown', e => {
            if (e.key === 'Escape' && isDrawerOpen()) closeDrawer();
        });

        const existingHtml = storage.get(STORAGE_KEYS.doc);
        if (existingHtml && existingHtml.trim()) {
            syncDocumentHtml(existingHtml, false);
        } else {
            renderDocumentsList();
        }
    }

    /* ---------- API pública (nomes mantidos por compatibilidade) ---------- */

    window.sincronizarDocumentoAtualNaLista = syncDocumentHtml;
    window.temAlteracaoParaSalvar = hasUnsavedChanges;
    window.exportarDocumentoAtualJSON = exportCurrentDocJSON;
    window.apagarDocumentoAtual = deleteActiveDocument;
    window.renderizarListaDocumentos = renderDocumentsList;
    window.atualizarRodapeContaDocs = updateAccountFooter;
    window.obterDocumentosLocais = getSavedDocuments;
    window.salvarDocumentosLocais = setSavedDocuments;

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', injectUI);
    } else {
        injectUI();
    }
})();
