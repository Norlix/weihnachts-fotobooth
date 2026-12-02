import { CATEGORIES, getCategory } from './categories.js';
import { isJpeg, stripMetadata } from './jpeg.js';
import { deleteObject, presignGet, putObject } from './s3.js';

const DEVICE_COOKIE_PATTERN = /(?:^|;\s*)fc_device=([A-Za-z0-9_-]{22,64})/;
const DEVICE_COOKIE_MAX_AGE_SECONDS = 30 * 86400;
// Links are signed for a full hour, so every visitor gets the same address for an image and the browser can cache it.
const PRESIGN_BUCKET_MILLISECONDS = 3600 * 1000;
const PRESIGN_VALID_SECONDS = 86400;
const IMAGE_CACHE_CONTROL = 'public, max-age=86400';
const REDIRECT_CACHE_SECONDS = 600;
const PAGE_SIZE = 48;
const RANKING_SIZE = 10;
const FORM_OVERHEAD_BYTES = 100_000;

class HttpError extends Error {
    constructor(status, code) {
        super(code);
        this.status = status;
        this.code = code;
    }
}

const json = (data, status = 200, headers = {}) =>
    new Response(JSON.stringify(data), {
        status,
        headers: {
            'content-type': 'application/json; charset=utf-8',
            'cache-control': 'no-store',
            'x-content-type-options': 'nosniff',
            ...headers
        }
    });

const base64Url = (bytes) =>
    btoa(String.fromCharCode(...bytes))
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '');
const randomId = (byteCount) => base64Url(crypto.getRandomValues(new Uint8Array(byteCount)));

function limitsFrom(env) {
    return {
        maxVotes: Number(env.MAX_VOTES_PER_CATEGORY),
        maxUploads: Number(env.MAX_UPLOADS_PER_DEVICE_AND_CATEGORY),
        maxTotalImages: Number(env.MAX_TOTAL_IMAGES),
        maxFullBytes: Number(env.MAX_FULL_BYTES),
        maxThumbBytes: Number(env.MAX_THUMB_BYTES),
        maxCaptionLength: Number(env.MAX_CAPTION_LENGTH)
    };
}

const s3From = (env) => ({
    endpoint: env.S3_ENDPOINT,
    region: env.S3_REGION,
    bucket: env.S3_BUCKET,
    accessKey: env.S3_ACCESS_KEY,
    secretKey: env.S3_SECRET_KEY
});

async function readJson(request) {
    try {
        const body = await request.json();
        if (body !== null && typeof body === 'object') {
            return body;
        }
    } catch {
        // Falls through to the error below.
    }
    throw new HttpError(400, 'invalid-request');
}

async function readState(env) {
    const rows = (await env.DB.prepare('SELECT key, value FROM settings').all()).results;
    const values = Object.fromEntries(rows.map((row) => [row.key, row.value]));

    return { uploadsOpen: values.uploads_open !== '0', votingOpen: values.voting_open !== '0' };
}

async function countPerCategory(statement) {
    const rows = (await statement.all()).results;

    return Object.fromEntries(rows.map((row) => [row.category, row.count]));
}

async function votesLeft(context, category) {
    const row = await context.env.DB.prepare('SELECT COUNT(*) AS count FROM votes WHERE device = ?1 AND category = ?2')
        .bind(context.device, category)
        .first();

    return Math.max(0, context.limits.maxVotes - row.count);
}

async function handleConfig(context) {
    const { env, device, limits } = context;
    const [state, visible, myVotes, myUploads] = await Promise.all([
        readState(env),
        countPerCategory(
            env.DB.prepare('SELECT category, COUNT(*) AS count FROM images WHERE hidden = 0 GROUP BY category')
        ),
        countPerCategory(
            env.DB.prepare('SELECT category, COUNT(*) AS count FROM votes WHERE device = ?1 GROUP BY category').bind(
                device
            )
        ),
        countPerCategory(
            env.DB.prepare('SELECT category, COUNT(*) AS count FROM images WHERE device = ?1 GROUP BY category').bind(
                device
            )
        )
    ]);

    return json({
        categories: CATEGORIES.map((category) => ({ ...category, imageCount: visible[category.id] ?? 0 })),
        limits: { maxVotes: limits.maxVotes, maxUploads: limits.maxUploads, maxCaptionLength: limits.maxCaptionLength },
        state,
        myVotes,
        myUploads
    });
}

const IMAGE_COLUMNS = `i.id, i.category, i.caption, i.created_at AS createdAt,
    (SELECT COUNT(*) FROM votes v WHERE v.image_id = i.id) AS votes,
    EXISTS (SELECT 1 FROM votes v WHERE v.image_id = i.id AND v.device = ?1) AS mine,
    (i.device = ?1) AS own`;

const toImage = (row) => ({ ...row, mine: Boolean(row.mine), own: Boolean(row.own) });

async function handleImages(context) {
    const category = context.url.searchParams.get('category') ?? '';
    if (!getCategory(category)) {
        throw new HttpError(400, 'invalid-category');
    }
    const offset = Math.max(0, Number.parseInt(context.url.searchParams.get('offset') ?? '0', 10) || 0);
    const { env, device } = context;

    const rows = (
        await env.DB.prepare(
            `SELECT ${IMAGE_COLUMNS} FROM images i WHERE i.hidden = 0 AND i.category = ?2 ORDER BY i.created_at DESC LIMIT ?3 OFFSET ?4`
        )
            .bind(device, category, PAGE_SIZE, offset)
            .all()
    ).results;
    const total = await env.DB.prepare('SELECT COUNT(*) AS count FROM images WHERE hidden = 0 AND category = ?1')
        .bind(category)
        .first();

    return json({ images: rows.map(toImage), total: total.count, pageSize: PAGE_SIZE });
}

async function handleImage(context, [id]) {
    const row = await context.env.DB.prepare(`SELECT ${IMAGE_COLUMNS} FROM images i WHERE i.hidden = 0 AND i.id = ?2`)
        .bind(context.device, id)
        .first();
    if (!row) {
        throw new HttpError(404, 'not-found');
    }

    return json({ image: toImage(row) });
}

async function handleVote(context) {
    const { env, device, limits } = context;
    const { imageId } = await readJson(context.request);
    if (typeof imageId !== 'string') {
        throw new HttpError(400, 'invalid-request');
    }
    if (!(await readState(env)).votingOpen) {
        throw new HttpError(403, 'voting-closed');
    }
    const image = await env.DB.prepare('SELECT id, category, device FROM images WHERE id = ?1 AND hidden = 0')
        .bind(imageId)
        .first();
    if (!image) {
        throw new HttpError(404, 'not-found');
    }
    if (image.device === device) {
        throw new HttpError(403, 'own-image');
    }

    // The limit is checked inside the same statement, so two parallel requests cannot exceed it.
    const result = await env.DB.prepare(
        `INSERT INTO votes (device, image_id, category, created_at)
         SELECT ?1, ?2, ?3, ?4 WHERE (SELECT COUNT(*) FROM votes WHERE device = ?1 AND category = ?3) < ?5
         ON CONFLICT (device, image_id) DO NOTHING`
    )
        .bind(device, image.id, image.category, Date.now(), limits.maxVotes)
        .run();
    if (result.meta.changes === 0) {
        const existing = await env.DB.prepare('SELECT 1 AS found FROM votes WHERE device = ?1 AND image_id = ?2')
            .bind(device, image.id)
            .first();
        throw new HttpError(409, existing ? 'already-voted' : 'vote-limit');
    }

    return json({ ok: true, votesLeft: await votesLeft(context, image.category) });
}

async function handleUnvote(context, [id]) {
    const { env, device } = context;
    if (!(await readState(env)).votingOpen) {
        throw new HttpError(403, 'voting-closed');
    }
    const image = await env.DB.prepare('SELECT category FROM images WHERE id = ?1').bind(id).first();
    if (!image) {
        throw new HttpError(404, 'not-found');
    }
    await env.DB.prepare('DELETE FROM votes WHERE device = ?1 AND image_id = ?2').bind(device, id).run();

    return json({ ok: true, votesLeft: await votesLeft(context, image.category) });
}

/**
 * Ranking per category. Pictures with the same number of votes share a rank, the older upload is listed first.
 */
async function loadRanking(env) {
    const rows = (
        await env.DB.prepare(
            `SELECT i.id, i.category, i.caption, i.created_at AS createdAt, COUNT(v.image_id) AS votes
             FROM images i LEFT JOIN votes v ON v.image_id = i.id
             WHERE i.hidden = 0 GROUP BY i.id ORDER BY votes DESC, i.created_at ASC`
        ).all()
    ).results;

    return CATEGORIES.map((category) => {
        let rank = 0;
        let previousVotes = null;
        const entries = rows
            .filter((row) => row.category === category.id)
            .map((row, index) => {
                if (row.votes !== previousVotes) {
                    rank = index + 1;
                    previousVotes = row.votes;
                }

                return { ...row, rank };
            });

        return { id: category.id, title: category.title, entries };
    });
}

async function handleRanking(context) {
    const ranking = (await loadRanking(context.env)).map((category) => ({
        ...category,
        entries: category.entries.slice(0, RANKING_SIZE)
    }));

    return json({ ranking, state: await readState(context.env) });
}

async function handleManifest(context) {
    const rows = (
        await context.env.DB.prepare(
            'SELECT id, category, caption, created_at AS createdAt FROM images WHERE hidden = 0 ORDER BY created_at ASC'
        ).all()
    ).results;
    const origin = context.url.origin;
    const images = rows.map((row) => ({
        ...row,
        categoryTitle: getCategory(row.category)?.title ?? '',
        imageUrl: `${origin}/img/f/${row.id}`,
        voteUrl: `${origin}/#/i/${row.id}`
    }));

    return json({ images }, 200, { 'cache-control': 'public, max-age=15', 'access-control-allow-origin': '*' });
}

async function handleUpload(context) {
    const { env, request, device, limits } = context;
    const lengthHeader = request.headers.get('content-length');
    const declaredSize = lengthHeader === null ? Number.NaN : Number(lengthHeader);
    if (
        !Number.isFinite(declaredSize) ||
        declaredSize > limits.maxFullBytes + limits.maxThumbBytes + FORM_OVERHEAD_BYTES
    ) {
        throw new HttpError(413, 'too-large');
    }
    const state = await readState(env);
    if (!state.uploadsOpen) {
        throw new HttpError(403, 'uploads-closed');
    }

    let form;
    try {
        form = await request.formData();
    } catch {
        throw new HttpError(400, 'invalid-request');
    }

    const category = getCategory(String(form.get('category') ?? ''));
    if (!category) {
        throw new HttpError(400, 'invalid-category');
    }
    if (form.get('consent') !== '1') {
        throw new HttpError(400, 'consent-required');
    }
    // eslint-disable-next-line no-control-regex
    const caption = String(form.get('caption') ?? '')
        .replace(/[\u0000-\u001f\u007f]/g, ' ')
        .trim();
    if (caption.length > limits.maxCaptionLength) {
        throw new HttpError(400, 'caption-too-long');
    }
    if (category.captionRequired && caption === '') {
        throw new HttpError(400, 'caption-required');
    }

    const readFile = async (name, maxBytes) => {
        const file = form.get(name);
        if (!file || typeof file.arrayBuffer !== 'function') {
            throw new HttpError(400, 'invalid-image');
        }
        if (file.size > maxBytes) {
            throw new HttpError(413, 'too-large');
        }
        const bytes = new Uint8Array(await file.arrayBuffer());
        const clean = isJpeg(bytes) ? stripMetadata(bytes) : null;
        if (!clean) {
            throw new HttpError(400, 'invalid-image');
        }

        return clean;
    };
    const full = await readFile('full', limits.maxFullBytes);
    const thumb = await readFile('thumb', limits.maxThumbBytes);

    const ownUploads = await env.DB.prepare('SELECT COUNT(*) AS count FROM images WHERE device = ?1 AND category = ?2')
        .bind(device, category.id)
        .first();
    if (ownUploads.count >= limits.maxUploads) {
        throw new HttpError(429, 'upload-limit');
    }
    const totalUploads = await env.DB.prepare('SELECT COUNT(*) AS count FROM images').first();
    if (totalUploads.count >= limits.maxTotalImages) {
        throw new HttpError(429, 'storage-limit');
    }

    const id = randomId(12);
    const s3 = s3From(env);
    await putObject(s3, `i/${id}.jpg`, full, 'image/jpeg', IMAGE_CACHE_CONTROL);
    try {
        await putObject(s3, `t/${id}.jpg`, thumb, 'image/jpeg', IMAGE_CACHE_CONTROL);
        await env.DB.prepare(
            'INSERT INTO images (id, category, device, caption, created_at, hidden) VALUES (?1, ?2, ?3, ?4, ?5, 0)'
        )
            .bind(id, category.id, device, caption, Date.now())
            .run();
    } catch (error) {
        await Promise.allSettled([deleteObject(s3, `i/${id}.jpg`), deleteObject(s3, `t/${id}.jpg`)]);
        throw error;
    }

    return json({ id }, 201);
}

const presignCache = new Map();

async function signedAddress(s3, key) {
    const bucket = Math.floor(Date.now() / PRESIGN_BUCKET_MILLISECONDS);
    const cacheKey = `${bucket}:${key}`;
    let address = presignCache.get(cacheKey);
    if (!address) {
        if (presignCache.size > 2000) {
            presignCache.clear();
        }
        address = await presignGet(s3, key, {
            expires: PRESIGN_VALID_SECONDS,
            now: new Date(bucket * PRESIGN_BUCKET_MILLISECONDS)
        });
        presignCache.set(cacheKey, address);
    }

    return address;
}

async function handleImageRedirect(context, [kind, id]) {
    const visible = await context.env.DB.prepare('SELECT 1 AS found FROM images WHERE id = ?1 AND hidden = 0')
        .bind(id)
        .first();
    if (!visible) {
        return new Response('Not found', { status: 404, headers: { 'cache-control': 'no-store' } });
    }
    const address = await signedAddress(s3From(context.env), `${kind === 't' ? 't' : 'i'}/${id}.jpg`);

    return new Response(null, {
        status: 302,
        headers: {
            location: address,
            'cache-control': `public, max-age=${REDIRECT_CACHE_SECONDS}`,
            'referrer-policy': 'no-referrer'
        }
    });
}

async function requireAdmin(context) {
    const expected = context.env.ADMIN_TOKEN;
    if (!expected) {
        throw new HttpError(503, 'admin-disabled');
    }
    const supplied = (context.request.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
    const digest = (value) => crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
    const [a, b] = await Promise.all([digest(supplied), digest(expected)]);
    if (!crypto.subtle.timingSafeEqual(a, b)) {
        throw new HttpError(401, 'unauthorized');
    }
}

async function handleAdminImages(context) {
    await requireAdmin(context);
    const rows = (
        await context.env.DB.prepare(
            `SELECT i.id, i.category, i.caption, i.created_at AS createdAt, i.hidden,
                    (SELECT COUNT(*) FROM votes v WHERE v.image_id = i.id) AS votes
             FROM images i ORDER BY i.created_at DESC`
        ).all()
    ).results;

    return json({
        images: rows.map((row) => ({ ...row, hidden: Boolean(row.hidden) })),
        state: await readState(context.env)
    });
}

async function handleAdminHide(context) {
    await requireAdmin(context);
    const { id, hidden } = await readJson(context.request);
    if (typeof id !== 'string' || typeof hidden !== 'boolean') {
        throw new HttpError(400, 'invalid-request');
    }
    const result = await context.env.DB.prepare('UPDATE images SET hidden = ?1 WHERE id = ?2')
        .bind(hidden ? 1 : 0, id)
        .run();
    if (result.meta.changes === 0) {
        throw new HttpError(404, 'not-found');
    }

    return json({ ok: true });
}

async function handleAdminDelete(context, [id]) {
    await requireAdmin(context);
    const { env } = context;
    const existing = await env.DB.prepare('SELECT id FROM images WHERE id = ?1').bind(id).first();
    if (!existing) {
        throw new HttpError(404, 'not-found');
    }
    const s3 = s3From(env);
    await Promise.all([deleteObject(s3, `i/${id}.jpg`), deleteObject(s3, `t/${id}.jpg`)]);
    await env.DB.batch([
        env.DB.prepare('DELETE FROM votes WHERE image_id = ?1').bind(id),
        env.DB.prepare('DELETE FROM images WHERE id = ?1').bind(id)
    ]);

    return json({ ok: true });
}

async function handleAdminSettings(context) {
    await requireAdmin(context);
    const body = await readJson(context.request);
    const statements = [];
    for (const [field, key] of [
        ['uploadsOpen', 'uploads_open'],
        ['votingOpen', 'voting_open']
    ]) {
        if (typeof body[field] === 'boolean') {
            statements.push(
                context.env.DB.prepare(
                    'INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO UPDATE SET value = excluded.value'
                ).bind(key, body[field] ? '1' : '0')
            );
        }
    }
    if (statements.length > 0) {
        await context.env.DB.batch(statements);
    }

    return json({ state: await readState(context.env) });
}

async function handleAdminResults(context) {
    await requireAdmin(context);
    const results = (await loadRanking(context.env)).map((category) => {
        const leaders = category.entries.filter((entry) => entry.rank === 1 && entry.votes > 0);

        return { id: category.id, title: category.title, tie: leaders.length > 1, winners: leaders };
    });

    return json({ results });
}

const routes = [
    ['GET', /^\/api\/config$/, handleConfig],
    ['GET', /^\/api\/images$/, handleImages],
    ['GET', /^\/api\/images\/([A-Za-z0-9_-]{16})$/, handleImage],
    ['POST', /^\/api\/upload$/, handleUpload],
    ['POST', /^\/api\/vote$/, handleVote],
    ['DELETE', /^\/api\/vote\/([A-Za-z0-9_-]{16})$/, handleUnvote],
    ['GET', /^\/api\/ranking$/, handleRanking],
    ['GET', /^\/api\/manifest$/, handleManifest],
    ['GET', /^\/img\/([tf])\/([A-Za-z0-9_-]{16})$/, handleImageRedirect],
    ['GET', /^\/api\/admin\/images$/, handleAdminImages],
    ['POST', /^\/api\/admin\/hide$/, handleAdminHide],
    ['DELETE', /^\/api\/admin\/images\/([A-Za-z0-9_-]{16})$/, handleAdminDelete],
    ['POST', /^\/api\/admin\/settings$/, handleAdminSettings],
    ['GET', /^\/api\/admin\/results$/, handleAdminResults]
];

async function route(context) {
    const { request, url } = context;
    for (const [method, pattern, handler] of routes) {
        const match = pattern.exec(url.pathname);
        if (match && method === request.method) {
            return handler(context, match.slice(1));
        }
    }

    throw new HttpError(404, 'not-found');
}

export default {
    async fetch(request, env) {
        const url = new URL(request.url);
        const existing = DEVICE_COOKIE_PATTERN.exec(request.headers.get('cookie') ?? '')?.[1];
        const context = { request, url, env, device: existing ?? randomId(16), limits: limitsFrom(env) };

        let response;
        try {
            // Browsers send the Origin header on every cross site write, so a foreign page cannot vote or upload for a visitor.
            const origin = request.headers.get('origin');
            if (!['GET', 'HEAD'].includes(request.method) && origin !== null && origin !== url.origin) {
                throw new HttpError(403, 'forbidden-origin');
            }
            response = await route(context);
        } catch (error) {
            if (error instanceof HttpError) {
                response = json({ error: error.code }, error.status);
            } else {
                console.error('Unhandled error', error instanceof Error ? error.message : 'unknown');
                response = json({ error: 'server-error' }, 500);
            }
        }

        if (!existing && url.pathname.startsWith('/api/')) {
            const secure = url.protocol === 'https:' ? '; Secure' : '';
            response.headers.append(
                'set-cookie',
                `fc_device=${context.device}; Path=/; Max-Age=${DEVICE_COOKIE_MAX_AGE_SECONDS}; HttpOnly; SameSite=Lax${secure}`
            );
        }

        return response;
    }
};
