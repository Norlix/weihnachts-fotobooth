import assert from 'node:assert/strict';
import { test } from 'node:test';
import { presignGet, presignQuery } from '../src/s3.js';

// Example from the AWS documentation, "Authenticating Requests, Using Query Parameters (AWS Signature Version 4)".
test('presigned query matches the signature published by AWS', async () => {
    const query = await presignQuery({
        host: 'examplebucket.s3.amazonaws.com',
        path: '/test.txt',
        region: 'us-east-1',
        accessKey: 'AKIAIOSFODNN7EXAMPLE',
        secretKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
        expires: 86400,
        now: new Date('2013-05-24T00:00:00Z')
    });

    assert.equal(
        query,
        'X-Amz-Algorithm=AWS4-HMAC-SHA256' +
            '&X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20130524%2Fus-east-1%2Fs3%2Faws4_request' +
            '&X-Amz-Date=20130524T000000Z&X-Amz-Expires=86400&X-Amz-SignedHeaders=host' +
            '&X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404'
    );
});

test('presigned address uses the path style layout of the endpoint', async () => {
    const address = await presignGet(
        {
            endpoint: 'https://s3.eu-central-003.backblazeb2.com',
            region: 'eu-central-003',
            bucket: 'example-bucket',
            accessKey: 'key',
            secretKey: 'secret'
        },
        'i/abc.jpg',
        { expires: 3600, now: new Date('2026-12-05T18:00:00Z') }
    );

    assert.match(
        address,
        /^https:\/\/s3\.eu-central-003\.backblazeb2\.com\/example-bucket\/i\/abc\.jpg\?X-Amz-Algorithm=/
    );
    assert.match(address, /X-Amz-Date=20261205T180000Z/);
});
