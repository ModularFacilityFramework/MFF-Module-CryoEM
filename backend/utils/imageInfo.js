// Recognises the image formats a proposal accepts (PNG, JPEG, GIF - the ones
// Word embeds without conversion) from the file's own bytes, never from the
// client's claimed type or file name, and reads the pixel size from the
// header so the .docx export can lay the picture out without an image library.
//
// Returns { mime, ext, width, height } or null when the bytes are not a
// supported image.
function imageInfo(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 24) return null;

  // PNG: 8-byte signature, then the IHDR chunk (width/height big-endian)
  if (buf.readUInt32BE(0) === 0x89504e47 && buf.readUInt32BE(4) === 0x0d0a1a0a) {
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    return width && height ? { mime: 'image/png', ext: 'png', width, height } : null;
  }

  // GIF: "GIF87a" / "GIF89a", then width/height little-endian
  const head = buf.toString('latin1', 0, 6);
  if (head === 'GIF87a' || head === 'GIF89a') {
    const width = buf.readUInt16LE(6);
    const height = buf.readUInt16LE(8);
    return width && height ? { mime: 'image/gif', ext: 'gif', width, height } : null;
  }

  // JPEG: FFD8, then marker segments until a start-of-frame (SOFn) marker
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let pos = 2;
    while (pos + 9 < buf.length) {
      if (buf[pos] !== 0xff) { pos += 1; continue; }
      const marker = buf[pos + 1];
      if (marker === 0xff) { pos += 1; continue; } // fill byte
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { pos += 2; continue; } // no length
      const length = buf.readUInt16BE(pos + 2);
      const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
      if (isSof) {
        const height = buf.readUInt16BE(pos + 5);
        const width = buf.readUInt16BE(pos + 7);
        return width && height ? { mime: 'image/jpeg', ext: 'jpeg', width, height } : null;
      }
      if (length < 2) return null;
      pos += 2 + length;
    }
  }
  return null;
}

module.exports = { imageInfo };
