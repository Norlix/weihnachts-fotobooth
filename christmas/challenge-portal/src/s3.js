// Minimal AWS signature version 4 for path style S3 endpoints such as Backblaze B2. It mirrors
// src/Service/Cloud/S3Client.php of the Photobooth so both sides sign requests the same way.

const encoder = new TextEncoder();

const toHex = (buffer) => [...new Uint8Array(buffer)].map((byte) => byte.toString(16).padStart(2, '0')).join('');

// AWS wants everything except A-Z a-z 0-9 - _ . ~ percent encoded, which encodeURIComponent does not do for ! ' ( ) *.
const encode = (value) =>
    encodeURIComponent(value).replace(
        /[!'()*]/g,
        (character) => '%' + character.charCodeAt(0).toString(16).toUpperCase()
    );

const toBytes = (data) => (typeof data === 'string' ? encoder.encode(data) : data);

async function hmac(key, data) {
    const cryptoKey = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);

    return new Uint8Array(await crypto.subtle.sign('HMAC', cryptoKey, toBytes(data)));
}

async function sha256Hex(data) {
    return toHex(await crypto.subtle.digest('SHA-256', toBytes(data)));
}

async function deriveSigningKey(secretKey, date, region) {
    const dateKey = await hmac(encoder.encode('AWS4' + secretKey), date);
    const regionKey = await hmac(dateKey, region);
    const serviceKey = await hmac(regionKey, 's3');

    return hmac(serviceKey, 'aws4_request');
}

const formatTimestamp = (date) => date.toISOString().replace(/[:-]|\.\d{3}/g, '');

const encodePath = (bucket, key) =>
    '/' + encode(bucket) + (key === '' ? '' : '/' + key.split('/').map(encode).join('/'));

/**
 * Query string and signature of a presigned GET request, with the host and path given explicitly so the function can be
 * checked against the examples in the AWS documentation.
 */
export async function presignQuery({ host, path, region, accessKey, secretKey, expires, now }) {
    const timestamp = formatTimestamp(now);
    const date = timestamp.slice(0, 8);
    const scope = `${date}/${region}/s3/aws4_request`;
    const query = {
        'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
        'X-Amz-Credential': `${accessKey}/${scope}`,
        'X-Amz-Date': timestamp,
        'X-Amz-Expires': String(expires),
        'X-Amz-SignedHeaders': 'host'
    };
    const queryString = Object.keys(query)
        .sort()
        .map((name) => `${encode(name)}=${encode(query[name])}`)
        .join('&');
    const canonicalRequest = ['GET', path, queryString, `host:${host}\n`, 'host', 'UNSIGNED-PAYLOAD'].join('\n');
    const stringToSign = ['AWS4-HMAC-SHA256', timestamp, scope, await sha256Hex(canonicalRequest)].join('\n');
    const signature = toHex(await hmac(await deriveSigningKey(secretKey, date, region), stringToSign));

    return `${queryString}&X-Amz-Signature=${signature}`;
}

export async function presignGet(config, key, { expires, now = new Date() }) {
    const endpoint = new URL(config.endpoint);
    const path = encodePath(config.bucket, key);
    const query = await presignQuery({
        host: endpoint.host,
        path,
        region: config.region,
        accessKey: config.accessKey,
        secretKey: config.secretKey,
        expires,
        now
    });

    return `${endpoint.origin}${path}?${query}`;
}

async function signedRequest(config, method, key, body, headers) {
    const endpoint = new URL(config.endpoint);
    const path = encodePath(config.bucket, key);
    const payloadHash = await sha256Hex(body);
    const timestamp = formatTimestamp(new Date());
    const date = timestamp.slice(0, 8);
    const scope = `${date}/${config.region}/s3/aws4_request`;
    const signedHeaders = 'host;x-amz-content-sha256;x-amz-date';
    const canonicalRequest = [
        method,
        path,
        '',
        `host:${endpoint.host}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${timestamp}\n`,
        signedHeaders,
        payloadHash
    ].join('\n');
    const stringToSign = ['AWS4-HMAC-SHA256', timestamp, scope, await sha256Hex(canonicalRequest)].join('\n');
    const signature = toHex(await hmac(await deriveSigningKey(config.secretKey, date, config.region), stringToSign));

    const response = await fetch(endpoint.origin + path, {
        method,
        headers: {
            ...headers,
            'x-amz-content-sha256': payloadHash,
            'x-amz-date': timestamp,
            authorization: `AWS4-HMAC-SHA256 Credential=${config.accessKey}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`
        },
        body: body.length > 0 ? body : undefined
    });
    if (!response.ok) {
        // The response body is left out on purpose, it can repeat parts of the request.
        throw new Error(`S3 ${method} failed with HTTP ${response.status}`);
    }
}

export function putObject(config, key, body, contentType, cacheControl) {
    return signedRequest(config, 'PUT', key, body, { 'content-type': contentType, 'cache-control': cacheControl });
}

export function deleteObject(config, key) {
    return signedRequest(config, 'DELETE', key, new Uint8Array(0), {});
}
