/**
 * Minimal big-endian Java NBT reader (gzip or uncompressed).
 * Enough for chunk-logger .dat files: compounds, lists, ints, doubles.
 */

const TAG = {
  END: 0,
  BYTE: 1,
  SHORT: 2,
  INT: 3,
  LONG: 4,
  FLOAT: 5,
  DOUBLE: 6,
  BYTE_ARRAY: 7,
  STRING: 8,
  LIST: 9,
  COMPOUND: 10,
  INT_ARRAY: 11,
  LONG_ARRAY: 12,
};

export async function gunzipIfNeeded(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const isGzip = bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
  if (!isGzip) return bytes;

  if (typeof DecompressionStream === "function") {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  throw new Error("Gzip .dat requires a browser with DecompressionStream (Chrome, Edge, Firefox, Safari).");
}

class NbtReader {
  constructor(bytes) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.offset = 0;
  }

  remaining() {
    return this.bytes.length - this.offset;
  }

  readUint8() {
    return this.view.getUint8(this.offset++);
  }

  readInt8() {
    return this.view.getInt8(this.offset++);
  }

  readInt16() {
    const v = this.view.getInt16(this.offset, false);
    this.offset += 2;
    return v;
  }

  readInt32() {
    const v = this.view.getInt32(this.offset, false);
    this.offset += 4;
    return v;
  }

  readInt64() {
    const v = this.view.getBigInt64(this.offset, false);
    this.offset += 8;
    return v;
  }

  readFloat32() {
    const v = this.view.getFloat32(this.offset, false);
    this.offset += 4;
    return v;
  }

  readFloat64() {
    const v = this.view.getFloat64(this.offset, false);
    this.offset += 8;
    return v;
  }

  readString() {
    const len = this.view.getUint16(this.offset, false);
    this.offset += 2;
    const slice = this.bytes.subarray(this.offset, this.offset + len);
    this.offset += len;
    return new TextDecoder("utf-8").decode(slice);
  }

  readPayload(type) {
    switch (type) {
      case TAG.BYTE:
        return this.readInt8();
      case TAG.SHORT:
        return this.readInt16();
      case TAG.INT:
        return this.readInt32();
      case TAG.LONG:
        return this.readInt64();
      case TAG.FLOAT:
        return this.readFloat32();
      case TAG.DOUBLE:
        return this.readFloat64();
      case TAG.BYTE_ARRAY: {
        const n = this.readInt32();
        const arr = Array.from(this.bytes.subarray(this.offset, this.offset + n));
        this.offset += n;
        return arr;
      }
      case TAG.STRING:
        return this.readString();
      case TAG.LIST: {
        const itemType = this.readUint8();
        const n = this.readInt32();
        const list = new Array(n);
        for (let i = 0; i < n; i++) list[i] = this.readPayload(itemType);
        return list;
      }
      case TAG.COMPOUND: {
        const obj = {};
        while (true) {
          const t = this.readUint8();
          if (t === TAG.END) break;
          const name = this.readString();
          obj[name] = this.readPayload(t);
        }
        return obj;
      }
      case TAG.INT_ARRAY: {
        const n = this.readInt32();
        const arr = new Array(n);
        for (let i = 0; i < n; i++) arr[i] = this.readInt32();
        return arr;
      }
      case TAG.LONG_ARRAY: {
        const n = this.readInt32();
        const arr = new Array(n);
        for (let i = 0; i < n; i++) arr[i] = this.readInt64();
        return arr;
      }
      default:
        throw new Error(`Unsupported NBT tag type ${type} at offset ${this.offset}`);
    }
  }

  readRoot() {
    const type = this.readUint8();
    if (type !== TAG.COMPOUND) {
      throw new Error(`Expected root TAG_Compound, got ${type}`);
    }
    const name = this.readString();
    const value = this.readPayload(TAG.COMPOUND);
    return { name, value };
  }
}

export async function parseNbtFile(arrayBuffer) {
  const raw = await gunzipIfNeeded(arrayBuffer);
  const reader = new NbtReader(raw);
  return reader.readRoot();
}

const METRIC_KEYS = ["multAdd", "multSub", "multMul", "multDiv", "multRem"];

/**
 * Normalize either a parsed NBT root or a JSON {chunks:[...]} document
 * into a plain chunk array for the UI.
 */
export function extractChunks(doc) {
  if (!doc) throw new Error("Empty document");

  // Already-exported JSON
  if (Array.isArray(doc.chunks)) return doc.chunks.map(normalizeChunk);
  if (Array.isArray(doc)) return doc.map(normalizeChunk);

  // NBT root shapes: {name, value} or bare compound
  const root = doc.value && typeof doc.value === "object" ? doc.value : doc;
  const data = root.data ?? root.Data ?? root;
  const list = data.chunks ?? data.Chunks;
  if (!Array.isArray(list)) {
    throw new Error("Could not find data.chunks in NBT/.dat file");
  }
  return list.map(normalizeChunk);
}

function unwrap(v) {
  // Some parsers wrap as {type, value}; ours returns plain JS values.
  if (v && typeof v === "object" && "value" in v && Object.keys(v).length <= 2) {
    return unwrap(v.value);
  }
  return v;
}

function normalizeChunk(c) {
  const src = unwrap(c);
  const out = {
    chunk_x: Number(unwrap(src.chunk_x ?? src.chunkX)),
    chunk_z: Number(unwrap(src.chunk_z ?? src.chunkZ)),
  };
  for (const key of METRIC_KEYS) {
    if (!(key in src)) throw new Error(`Chunk missing ${key}`);
    out[key] = Number(unwrap(src[key]));
  }
  if (!Number.isFinite(out.chunk_x) || !Number.isFinite(out.chunk_z)) {
    throw new Error("Chunk missing chunk_x / chunk_z");
  }
  return out;
}

export { METRIC_KEYS };
