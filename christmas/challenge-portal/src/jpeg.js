const MARKER_SOS = 0xda;
const MARKER_EOI = 0xd9;

export function isJpeg(bytes) {
    return bytes.length > 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}

// APP1 holds EXIF (with GPS) and XMP, APP3 to APP13 hold vendor data and IPTC, and COM holds free comments. JFIF (APP0),
// the colour profile (APP2) and the Adobe colour transform (APP14) are needed to show the picture correctly.
function isMetadataSegment(marker) {
    return marker === 0xe1 || (marker >= 0xe3 && marker <= 0xed) || marker === 0xef || marker === 0xfe;
}

/**
 * Copy of the picture without EXIF, XMP, IPTC and comments, or null if the data is not a well formed JPEG. The
 * compressed image data is passed on untouched, so nothing is decoded or re-encoded.
 */
export function stripMetadata(bytes) {
    if (!isJpeg(bytes)) {
        return null;
    }

    const parts = [bytes.subarray(0, 2)];
    let offset = 2;
    while (offset + 4 <= bytes.length) {
        if (bytes[offset] !== 0xff) {
            return null;
        }
        const marker = bytes[offset + 1];
        if (marker === 0xff) {
            offset += 1;
            continue;
        }
        if (marker === MARKER_EOI) {
            return null;
        }

        const length = (bytes[offset + 2] << 8) | bytes[offset + 3];
        if (length < 2 || offset + 2 + length > bytes.length) {
            return null;
        }

        if (marker === MARKER_SOS) {
            if (bytes[bytes.length - 2] !== 0xff || bytes[bytes.length - 1] !== MARKER_EOI) {
                return null;
            }
            parts.push(bytes.subarray(offset));

            return concatenate(parts);
        }

        if (!isMetadataSegment(marker)) {
            parts.push(bytes.subarray(offset, offset + 2 + length));
        }
        offset += 2 + length;
    }

    return null;
}

function concatenate(parts) {
    const result = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
    let position = 0;
    for (const part of parts) {
        result.set(part, position);
        position += part.length;
    }

    return result;
}
