const FULL_EDGE_PIXELS = 1600;
const FULL_QUALITY = 0.85;
const THUMB_EDGE_PIXELS = 480;
const THUMB_QUALITY = 0.8;
const ADMIN_TOKEN_KEY = 'fc_admin';

const MESSAGES = {
    'voting-closed': 'Die Abstimmung ist beendet.',
    'uploads-closed': 'Der Upload ist beendet.',
    'own-image': 'Für dein eigenes Foto kannst du nicht abstimmen.',
    'vote-limit': 'Du hast alle Stimmen für diese Challenge vergeben. Nimm zuerst eine Stimme zurück.',
    'already-voted': 'Du hast für dieses Foto bereits abgestimmt.',
    'upload-limit': 'Du hast die maximale Anzahl an Fotos für diese Challenge erreicht.',
    'storage-limit': 'Der Speicher ist voll. Bitte wende dich an das Organisationsteam.',
    'too-large': 'Das Foto ist zu groß.',
    'invalid-image': 'Das Foto konnte nicht verarbeitet werden. Bitte wähle ein anderes Foto.',
    'caption-required': 'Für diese Challenge gehört eine kurze Story zum Foto.',
    'consent-required': 'Bitte bestätige die Einwilligung.',
    unauthorized: 'Der Admin-Token ist falsch.',
    'admin-disabled': 'Der Admin-Bereich ist nicht eingerichtet.'
};
const FALLBACK_MESSAGE = 'Etwas ist schiefgelaufen. Bitte versuche es erneut.';

const app = document.getElementById('app');
const state = { config: null };

function h(tag, props = {}, ...children) {
    const element = document.createElement(tag);
    for (const [name, value] of Object.entries(props)) {
        if (name === 'class') {
            element.className = value;
        } else if (name.startsWith('on')) {
            element.addEventListener(name.slice(2), value);
        } else if (value === true) {
            element.setAttribute(name, '');
        } else if (value !== false && value !== null && value !== undefined) {
            element.setAttribute(name, value);
        }
    }
    // Strings become text nodes, so captions and other user input can never be interpreted as markup.
    element.append(...children.flat().filter((child) => child !== null && child !== undefined && child !== false));

    return element;
}

async function api(path, options = {}) {
    const response = await fetch(path, { credentials: 'same-origin', ...options });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
        throw Object.assign(new Error(data.error ?? 'error'), { code: data.error ?? 'error' });
    }

    return data;
}

const messageFor = (error) => MESSAGES[error?.code] ?? FALLBACK_MESSAGE;
const banner = (text, kind = '') => h('div', { class: `banner ${kind}`.trim(), role: 'status' }, text);

async function loadConfig() {
    state.config = await api('/api/config');

    return state.config;
}

const findCategory = (id) => state.config.categories.find((category) => category.id === id);
const votesLeftIn = (categoryId) => state.config.limits.maxVotes - (state.config.myVotes[categoryId] ?? 0);

function show(...nodes) {
    app.replaceChildren(
        h(
            'div',
            { class: 'topbar' },
            h('a', { href: '#/' }, 'Foto Challenge'),
            h('a', { href: '#/ranking' }, 'Ranking')
        ),
        h('main', {}, ...nodes)
    );
    window.scrollTo(0, 0);
}

function stateBanners() {
    return [
        !state.config.state.uploadsOpen && banner('Der Upload ist beendet.'),
        !state.config.state.votingOpen && banner('Die Abstimmung ist beendet.')
    ];
}

async function renderHome() {
    await loadConfig();
    const { categories, limits } = state.config;
    show(
        h('h1', {}, 'Foto Challenge'),
        h(
            'p',
            { class: 'muted' },
            `Lade dein Foto hoch, schau dir alle Bilder an und stimme ab. Pro Challenge hast du ${limits.maxVotes} Stimmen.`
        ),
        ...stateBanners(),
        h(
            'div',
            { class: 'cards' },
            categories.map((category) =>
                h(
                    'section',
                    { class: 'card' },
                    h('h2', {}, category.title),
                    h('p', { class: 'muted' }, category.description),
                    h(
                        'p',
                        { class: 'muted' },
                        `${category.imageCount} Fotos, noch ${votesLeftIn(category.id)} von ${limits.maxVotes} Stimmen`
                    ),
                    h(
                        'div',
                        { class: 'actions' },
                        state.config.state.uploadsOpen &&
                            h('a', { class: 'button', href: `#/upload/${category.id}` }, 'Foto hochladen'),
                        h('a', { class: 'button secondary', href: `#/c/${category.id}` }, 'Fotos ansehen und abstimmen')
                    )
                )
            )
        )
    );
}

function voteControls(image, onChange) {
    const category = findCategory(image.category);
    const message = h('p', { class: 'muted', role: 'status' });
    const button = h('button', { class: 'button', type: 'button' });
    let notice = '';

    const refresh = () => {
        const left = votesLeftIn(image.category);
        button.disabled = image.own || !state.config.state.votingOpen;
        button.className = image.mine ? 'button secondary' : 'button';
        button.textContent = image.own ? 'Dein Foto' : image.mine ? 'Stimme zurücknehmen' : 'Für dieses Foto abstimmen';
        message.textContent =
            notice ||
            (image.own
                ? 'Für dein eigenes Foto kannst du nicht abstimmen.'
                : `Noch ${left} von ${state.config.limits.maxVotes} Stimmen in der Challenge "${category.title}".`);
        notice = '';
    };

    button.addEventListener('click', async () => {
        button.disabled = true;
        try {
            const result = image.mine
                ? await api(`/api/vote/${image.id}`, { method: 'DELETE' })
                : await api('/api/vote', {
                      method: 'POST',
                      headers: { 'content-type': 'application/json' },
                      body: JSON.stringify({ imageId: image.id })
                  });
            image.mine = !image.mine;
            state.config.myVotes[image.category] = state.config.limits.maxVotes - result.votesLeft;
            onChange?.();
        } catch (error) {
            notice = messageFor(error);
        }
        refresh();
    });

    refresh();

    return h('div', { class: 'vote-controls' }, button, message);
}

function openOverlay(image, onChange) {
    const close = () => overlay.remove();
    const overlay = h(
        'div',
        {
            class: 'overlay',
            role: 'dialog',
            'aria-modal': 'true',
            onclick: (event) => event.target === overlay && close()
        },
        h(
            'div',
            { class: 'sheet' },
            h('img', { class: 'photo', src: `/img/f/${image.id}`, alt: image.caption || 'Foto' }),
            image.caption && h('p', {}, image.caption),
            voteControls(image, onChange),
            h('p', {}, h('button', { class: 'button secondary', type: 'button', onclick: close }, 'Schließen'))
        )
    );
    document.body.append(overlay);
}

async function renderGallery([id]) {
    await loadConfig();
    const category = findCategory(id);
    if (!category) {
        return show(banner('Diese Challenge gibt es nicht.', 'error'));
    }

    const grid = h('div', { class: 'grid' });
    const more = h('button', { class: 'button secondary', type: 'button' }, 'Mehr laden');
    const info = h('p', { class: 'muted' });
    const loaded = [];

    const renderTiles = () => {
        info.textContent = `Noch ${votesLeftIn(id)} von ${state.config.limits.maxVotes} Stimmen. Tippe auf ein Foto, um es groß zu sehen.`;
        grid.replaceChildren(
            ...loaded.map((image) =>
                h(
                    'button',
                    {
                        class: `tile${image.mine ? ' voted' : ''}`,
                        type: 'button',
                        onclick: () => openOverlay(image, renderTiles)
                    },
                    h('img', { src: `/img/t/${image.id}`, alt: image.caption || 'Foto', loading: 'lazy' }),
                    (image.own || image.mine) && h('span', { class: 'badge' }, image.own ? 'Dein Foto' : 'Deine Stimme')
                )
            )
        );
    };

    let total = 0;
    const loadPage = async () => {
        const page = await api(`/api/images?category=${encodeURIComponent(id)}&offset=${loaded.length}`);
        loaded.push(...page.images);
        total = page.total;
        more.hidden = loaded.length >= total;
        renderTiles();
    };
    more.addEventListener('click', () => loadPage().catch((error) => info.replaceChildren(messageFor(error))));

    show(
        h('p', {}, h('a', { href: '#/' }, 'Zur Übersicht')),
        h('h1', {}, category.title),
        h('p', { class: 'muted' }, category.description),
        ...stateBanners(),
        state.config.state.uploadsOpen &&
            h('p', {}, h('a', { class: 'button', href: `#/upload/${id}` }, 'Foto hochladen')),
        info,
        grid,
        h('p', {}, more)
    );
    await loadPage();
    if (total === 0) {
        info.textContent = 'In dieser Challenge gibt es noch kein Foto. Lade das erste hoch.';
    }
}

async function renderImagePage([id]) {
    await loadConfig();
    let image;
    try {
        image = (await api(`/api/images/${id}`)).image;
    } catch {
        return show(
            banner('Dieses Foto gibt es nicht mehr.', 'error'),
            h('p', {}, h('a', { href: '#/' }, 'Zur Übersicht'))
        );
    }
    const category = findCategory(image.category);
    show(
        h('h1', {}, category.title),
        ...stateBanners(),
        h('img', { class: 'photo', src: `/img/f/${image.id}`, alt: image.caption || 'Foto' }),
        image.caption && h('p', {}, image.caption),
        voteControls(image),
        h('p', {}, h('a', { href: `#/c/${image.category}` }, 'Alle Fotos dieser Challenge ansehen'))
    );
}

async function decodeImage(file) {
    const address = URL.createObjectURL(file);
    try {
        const image = new Image();
        image.src = address;
        await image.decode();

        return image;
    } catch {
        return createImageBitmap(file);
    } finally {
        URL.revokeObjectURL(address);
    }
}

// Re-encoding in the browser applies the camera rotation, drops all metadata and keeps the upload small on mobile data.
async function renderJpeg(source, maxEdge, quality) {
    const width = source.naturalWidth ?? source.width;
    const height = source.naturalHeight ?? source.height;
    const scale = Math.min(1, maxEdge / Math.max(width, height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    canvas.getContext('2d').drawImage(source, 0, 0, canvas.width, canvas.height);

    return new Promise((resolve, reject) => {
        canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('encode'))), 'image/jpeg', quality);
    });
}

async function renderUpload([id]) {
    await loadConfig();
    const category = findCategory(id);
    if (!category) {
        return show(banner('Diese Challenge gibt es nicht.', 'error'));
    }
    const { limits } = state.config;
    const uploadsLeft = limits.maxUploads - (state.config.myUploads[id] ?? 0);
    if (!state.config.state.uploadsOpen || uploadsLeft <= 0) {
        return show(
            h('h1', {}, category.title),
            banner(state.config.state.uploadsOpen ? MESSAGES['upload-limit'] : MESSAGES['uploads-closed']),
            h('p', {}, h('a', { class: 'button', href: `#/c/${id}` }, 'Fotos ansehen und abstimmen'))
        );
    }

    const file = h('input', { id: 'file', type: 'file', accept: 'image/*', required: true });
    const caption = h('textarea', {
        id: 'caption',
        rows: '3',
        maxlength: String(limits.maxCaptionLength),
        required: category.captionRequired
    });
    const consent = h('input', { id: 'consent', type: 'checkbox', required: true });
    const status = h('p', { class: 'muted', role: 'status' });
    const submit = h('button', { class: 'button', type: 'submit' }, 'Foto hochladen');
    const preview = h('img', { class: 'preview', alt: 'Vorschau', hidden: true });

    file.addEventListener('change', () => {
        const chosen = file.files[0];
        if (preview.getAttribute('src')) {
            URL.revokeObjectURL(preview.src);
        }
        preview.hidden = !chosen;
        if (chosen) {
            preview.src = URL.createObjectURL(chosen);
        } else {
            preview.removeAttribute('src');
        }
    });

    const onSubmit = async (event) => {
        event.preventDefault();
        submit.disabled = true;
        status.textContent = 'Foto wird vorbereitet ...';
        try {
            const source = await decodeImage(file.files[0]);
            const [full, thumb] = [
                await renderJpeg(source, FULL_EDGE_PIXELS, FULL_QUALITY),
                await renderJpeg(source, THUMB_EDGE_PIXELS, THUMB_QUALITY)
            ];
            const body = new FormData();
            body.set('category', id);
            body.set('caption', caption.value);
            body.set('consent', consent.checked ? '1' : '0');
            body.set('full', full, 'full.jpg');
            body.set('thumb', thumb, 'thumb.jpg');
            status.textContent = 'Foto wird hochgeladen ...';
            await api('/api/upload', { method: 'POST', body });
            show(
                banner('Dein Foto ist hochgeladen und erscheint in der Galerie und in der Diashow.', 'success'),
                h('p', {}, h('a', { class: 'button', href: `#/c/${id}` }, 'Fotos ansehen und abstimmen')),
                h('p', {}, h('a', { href: `#/upload/${id}` }, 'Noch ein Foto hochladen'))
            );
        } catch (error) {
            status.textContent = error.code
                ? messageFor(error)
                : 'Das Foto konnte nicht gelesen werden. Bitte wähle ein anderes Foto.';
            submit.disabled = false;
        }
    };

    show(
        h('p', {}, h('a', { href: '#/' }, 'Zur Übersicht')),
        h('h1', {}, category.title),
        h('p', { class: 'muted' }, category.description),
        h(
            'form',
            { onsubmit: onSubmit },
            h('label', { for: 'file' }, 'Foto', file),
            preview,
            h(
                'label',
                { for: 'caption' },
                category.captionRequired ? 'Kurze Story zum Bild' : 'Bildunterschrift (optional)',
                caption
            ),
            h(
                'label',
                { class: 'check', for: 'consent' },
                consent,
                'Alle erkennbaren Personen auf dem Foto sind damit einverstanden, dass es in der Galerie und in der Diashow der Weihnachtsfeier gezeigt wird.'
            ),
            h('p', { class: 'muted' }, `Du kannst bis zu ${uploadsLeft} weitere Fotos in dieser Challenge hochladen.`),
            submit,
            status
        )
    );
}

async function renderRanking() {
    const [{ ranking, state: ranked }] = await Promise.all([api('/api/ranking'), loadConfig()]);
    show(
        h('h1', {}, 'Ranking'),
        !ranked.votingOpen && banner('Die Abstimmung ist beendet. Das ist das Endergebnis.', 'success'),
        ranking.map((category) =>
            h(
                'section',
                {},
                h('h2', {}, category.title),
                category.entries.length === 0
                    ? h('p', { class: 'muted' }, 'Noch keine Fotos.')
                    : h(
                          'ol',
                          { class: 'ranking-list' },
                          category.entries.map((entry) =>
                              h(
                                  'li',
                                  { class: entry.rank === 1 ? 'leader' : '' },
                                  h('span', { class: 'rank' }, String(entry.rank)),
                                  h(
                                      'a',
                                      { href: `#/i/${entry.id}` },
                                      h('img', {
                                          src: `/img/t/${entry.id}`,
                                          alt: entry.caption || 'Foto',
                                          loading: 'lazy'
                                      })
                                  ),
                                  h('span', { class: 'text' }, entry.caption || 'Ohne Bildunterschrift'),
                                  h('strong', {}, `${entry.votes} ${entry.votes === 1 ? 'Stimme' : 'Stimmen'}`)
                              )
                          )
                      )
            )
        )
    );
}

async function adminApi(path, options = {}) {
    const token = sessionStorage.getItem(ADMIN_TOKEN_KEY) ?? '';

    return api(path, {
        ...options,
        headers: { ...options.headers, authorization: `Bearer ${token}`, 'content-type': 'application/json' }
    });
}

async function renderAdmin() {
    const message = h('p', { class: 'muted', role: 'status' });
    const login = () => {
        const token = h('input', { type: 'password', autocomplete: 'off', 'aria-label': 'Admin-Token' });
        show(
            h('h1', {}, 'Admin'),
            h(
                'form',
                {
                    onsubmit: (event) => {
                        event.preventDefault();
                        sessionStorage.setItem(ADMIN_TOKEN_KEY, token.value);
                        renderAdmin();
                    }
                },
                token,
                h('p', {}, h('button', { class: 'button', type: 'submit' }, 'Anmelden'))
            ),
            message
        );
    };

    if (!sessionStorage.getItem(ADMIN_TOKEN_KEY)) {
        return login();
    }

    let overview;
    let results;
    try {
        [overview, results] = await Promise.all([adminApi('/api/admin/images'), adminApi('/api/admin/results')]);
        await loadConfig();
    } catch (error) {
        sessionStorage.removeItem(ADMIN_TOKEN_KEY);
        login();
        message.textContent = messageFor(error);

        return;
    }

    const act = async (request) => {
        try {
            await request();
        } catch (error) {
            message.textContent = messageFor(error);

            return;
        }
        renderAdmin();
    };
    const toggle = (label, field, open) =>
        h(
            'button',
            {
                class: 'button secondary',
                type: 'button',
                onclick: () =>
                    act(() =>
                        adminApi('/api/admin/settings', { method: 'POST', body: JSON.stringify({ [field]: !open }) })
                    )
            },
            `${label} ${open ? 'schließen' : 'öffnen'}`
        );

    show(
        h('h1', {}, 'Admin'),
        h(
            'p',
            {},
            toggle('Upload', 'uploadsOpen', overview.state.uploadsOpen),
            ' ',
            toggle('Abstimmung', 'votingOpen', overview.state.votingOpen)
        ),
        message,
        h('p', {}, h('a', { href: '/print.html' }, 'QR-Blätter zum Ausdrucken')),
        h('h2', {}, 'Gewinner'),
        results.results.map((category) =>
            h(
                'p',
                {},
                h('strong', {}, `${category.title}  `),
                category.winners.length === 0
                    ? 'noch keine Stimmen'
                    : [
                          category.tie ? 'Gleichstand, bitte entscheiden. ' : '',
                          ...category.winners.map((winner) =>
                              h('a', { href: `#/i/${winner.id}` }, `Foto mit ${winner.votes} Stimmen `)
                          )
                      ]
            )
        ),
        h('h2', {}, 'Alle Fotos'),
        overview.images.map((image) =>
            h(
                'div',
                { class: `admin-row${image.hidden ? ' is-hidden' : ''}` },
                h('img', { src: `/img/t/${image.id}`, alt: '' }),
                h(
                    'span',
                    { class: 'text' },
                    `${findCategory(image.category)?.title ?? image.category}. ${image.votes} Stimmen. ${image.caption}`
                ),
                h(
                    'button',
                    {
                        class: 'button secondary',
                        type: 'button',
                        onclick: () =>
                            act(() =>
                                adminApi('/api/admin/hide', {
                                    method: 'POST',
                                    body: JSON.stringify({ id: image.id, hidden: !image.hidden })
                                })
                            )
                    },
                    image.hidden ? 'Einblenden' : 'Ausblenden'
                ),
                h(
                    'button',
                    {
                        class: 'button danger',
                        type: 'button',
                        onclick: () =>
                            window.confirm('Foto endgültig löschen?') &&
                            act(() => adminApi(`/api/admin/images/${image.id}`, { method: 'DELETE' }))
                    },
                    'Löschen'
                )
            )
        )
    );
}

const routes = [
    [/^#\/?$/, renderHome],
    [/^#\/c\/([a-z0-9-]+)$/, renderGallery],
    [/^#\/upload\/([a-z0-9-]+)$/, renderUpload],
    [/^#\/i\/([A-Za-z0-9_-]{16})$/, renderImagePage],
    [/^#\/ranking$/, renderRanking],
    [/^#\/admin$/, renderAdmin]
];

async function route() {
    document.querySelectorAll('.overlay').forEach((overlay) => overlay.remove());
    for (const [pattern, render] of routes) {
        const match = pattern.exec(window.location.hash || '#/');
        if (match) {
            try {
                await render(match.slice(1));
            } catch (error) {
                show(banner(messageFor(error), 'error'), h('p', {}, h('a', { href: '#/' }, 'Zur Übersicht')));
            }

            return;
        }
    }
    window.location.hash = '#/';
}

window.addEventListener('hashchange', route);
route();
