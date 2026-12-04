"use strict";
exports.buildStoredZipBytes = buildStoredZipBytes;
const encoder = new TextEncoder();
function makeCrcTable() {
    const table = new Uint32Array(256);
    for (let index = 0; index < 256; index += 1) {
        let value = index;
        for (let bit = 0; bit < 8; bit += 1) {
            value = (value & 1) !== 0
                ? (value >>> 1) ^ 0xedb88320
                : value >>> 1;
        }
        table[index] = value >>> 0;
    }
    return table;
}
const CRC_TABLE = makeCrcTable();
function crc32(bytes) {
    let crc = 0xffffffff;
    for (const byte of bytes) {
        crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ byte) & 0xff];
    }
    return (crc ^ 0xffffffff) >>> 0;
}
function writeUint16(view, offset, value) {
    view.setUint16(offset, value, true);
}
function writeUint32(view, offset, value) {
    view.setUint32(offset, value >>> 0, true);
}
function getDosTimestamp(date) {
    const year = Math.max(1980, date.getFullYear());
    const time = (date.getHours() << 11) |
        (date.getMinutes() << 5) |
        Math.floor(date.getSeconds() / 2);
    const day = ((year - 1980) << 9) |
        ((date.getMonth() + 1) << 5) |
        date.getDate();
    return { time, day };
}
function concatBytes(chunks) {
    const length = chunks.reduce((total, chunk) => total + chunk.length, 0);
    const output = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) {
        output.set(chunk, offset);
        offset += chunk.length;
    }
    return output;
}
function localFileHeader(input) {
    const bytes = new Uint8Array(30 + input.name.length);
    const view = new DataView(bytes.buffer);
    writeUint32(view, 0, 0x04034b50);
    writeUint16(view, 4, 20);
    writeUint16(view, 6, 0x0800);
    writeUint16(view, 8, 0);
    writeUint16(view, 10, input.time);
    writeUint16(view, 12, input.day);
    writeUint32(view, 14, input.checksum);
    writeUint32(view, 18, input.content.length);
    writeUint32(view, 22, input.content.length);
    writeUint16(view, 26, input.name.length);
    writeUint16(view, 28, 0);
    bytes.set(input.name, 30);
    return bytes;
}
function centralDirectoryHeader(input) {
    const bytes = new Uint8Array(46 + input.name.length);
    const view = new DataView(bytes.buffer);
    writeUint32(view, 0, 0x02014b50);
    writeUint16(view, 4, 20);
    writeUint16(view, 6, 20);
    writeUint16(view, 8, 0x0800);
    writeUint16(view, 10, 0);
    writeUint16(view, 12, input.time);
    writeUint16(view, 14, input.day);
    writeUint32(view, 16, input.checksum);
    writeUint32(view, 20, input.content.length);
    writeUint32(view, 24, input.content.length);
    writeUint16(view, 28, input.name.length);
    writeUint16(view, 30, 0);
    writeUint16(view, 32, 0);
    writeUint16(view, 34, 0);
    writeUint16(view, 36, 0);
    writeUint32(view, 38, 0);
    writeUint32(view, 42, input.localOffset);
    bytes.set(input.name, 46);
    return bytes;
}
function endOfCentralDirectory(input) {
    const bytes = new Uint8Array(22);
    const view = new DataView(bytes.buffer);
    writeUint32(view, 0, 0x06054b50);
    writeUint16(view, 4, 0);
    writeUint16(view, 6, 0);
    writeUint16(view, 8, input.entryCount);
    writeUint16(view, 10, input.entryCount);
    writeUint32(view, 12, input.centralSize);
    writeUint32(view, 16, input.centralOffset);
    writeUint16(view, 20, 0);
    return bytes;
}
function buildStoredZipBytes(entries, date = new Date()) {
    if (entries.length === 0 || entries.length > 65_535) {
        throw new Error("ZIP export requires between 1 and 65,535 files.");
    }
    const localChunks = [];
    const centralChunks = [];
    const timestamp = getDosTimestamp(date);
    let localOffset = 0;
    for (const entry of entries) {
        const name = encoder.encode(entry.name.replace(/\\/g, "/"));
        const content = encoder.encode(entry.content);
        const checksum = crc32(content);
        const local = localFileHeader({
            name,
            content,
            checksum,
            ...timestamp,
        });
        const central = centralDirectoryHeader({
            name,
            content,
            checksum,
            ...timestamp,
            localOffset,
        });
        localChunks.push(local, content);
        centralChunks.push(central);
        localOffset += local.length + content.length;
    }
    const centralDirectory = concatBytes(centralChunks);
    const end = endOfCentralDirectory({
        entryCount: entries.length,
        centralSize: centralDirectory.length,
        centralOffset: localOffset,
    });
    return concatBytes([...localChunks, centralDirectory, end]);
}
