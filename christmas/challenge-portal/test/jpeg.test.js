import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isJpeg, stripMetadata } from '../src/jpeg.js';

const segment = (marker, payload) => {
    const length = payload.length + 2;

    return [0xff, marker, length >> 8, length & 0xff, ...payload];
};
const ascii = (text) => [...Buffer.from(text, 'latin1')];

const imageData = [0x12, 0x34, 0xff, 0x00, 0x56];
const build = (segments) =>
    new Uint8Array([0xff, 0xd8, ...segments.flat(), ...segment(0xda, [0x00]), ...imageData, 0xff, 0xd9]);
const containsText = (bytes, text) => Buffer.from(bytes).includes(Buffer.from(text, 'latin1'));

test('removes EXIF, XMP, IPTC and comments but keeps JFIF and the colour profile', () => {
    const source = build([
        segment(0xe0, ascii('JFIF\0')),
        segment(0xe1, ascii('Exif\0\0GPSLatitude')),
        segment(0xe1, ascii('http://ns.adobe.com/xap/1.0/\0')),
        segment(0xe2, ascii('ICC_PROFILE\0')),
        segment(0xed, ascii('Photoshop 3.0\0')),
        segment(0xfe, ascii('secret comment'))
    ]);

    const result = stripMetadata(source);

    assert.ok(isJpeg(result));
    assert.equal(containsText(result, 'GPSLatitude'), false);
    assert.equal(containsText(result, 'secret comment'), false);
    assert.equal(containsText(result, 'Photoshop'), false);
    assert.equal(containsText(result, 'JFIF'), true);
    assert.equal(containsText(result, 'ICC_PROFILE'), true);
    assert.deepEqual([...result.subarray(result.length - imageData.length - 2)], [...imageData, 0xff, 0xd9]);
});

test('rejects data that is not a well formed JPEG', () => {
    assert.equal(stripMetadata(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a])), null);
    assert.equal(stripMetadata(new TextEncoder().encode('<html><script>alert(1)</script></html>')), null);

    const truncated = build([segment(0xe0, ascii('JFIF\0'))]).subarray(0, 9);
    assert.equal(stripMetadata(truncated), null);

    const withoutEnd = new Uint8Array([...build([segment(0xe0, ascii('JFIF\0'))]).subarray(0, -2)]);
    assert.equal(stripMetadata(withoutEnd), null);

    const oversizedSegment = new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff, 0x00, 0x00]);
    assert.equal(stripMetadata(oversizedSegment), null);
});
