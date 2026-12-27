/**
 * Password protection: AES-256 encryption (PDF 2.0 / ISO 32000-2, security handler revision 6),
 * the current standard, which every current viewer opens. pdf-lib cannot encrypt, so it is done
 * here on its object graph just before saving: every string and stream is encrypted with a random
 * file key, and the key is stored wrapped by the user and owner passwords.
 *
 * Uses WebCrypto (`crypto.subtle`), in every current browser and in Node 18+.
 */

import {
  PDFArray,
  PDFDict,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFStream,
  PDFString,
  type PDFDocument,
  type PDFObject,
} from "pdf-lib";

let nodeCrypto: Crypto | undefined;
const webCrypto = (): Crypto => globalThis.crypto ?? nodeCrypto!;

/** Node 18 has WebCrypto, but not as a global. */
async function loadWebCrypto(): Promise<void> {
  if (globalThis.crypto || nodeCrypto) return;
  const name = "node:crypto";
  nodeCrypto = ((await import(/* @vite-ignore */ /* webpackIgnore: true */ name).catch(() => null)) as { webcrypto?: Crypto } | null)?.webcrypto;
}

export type Permissions = {
  /** Default true. */
  print?: boolean;
  /** Copy text and images. Default true. */
  copy?: boolean;
  /** Change the document. Default false. */
  modify?: boolean;
  /** Add or change comments and fill in forms. Default false. */
  annotate?: boolean;
};

export type EncryptOptions = {
  /** Needed to open the PDF. Empty (default): anyone can open it; the permissions still apply. */
  userPassword?: string;
  /** Lifts the permissions. Default: a random one nobody knows, so they can't be lifted. */
  ownerPassword?: string;
  permissions?: Permissions;
};

type Bytes = Uint8Array<ArrayBuffer>;

const subtle = () => {
  const c = webCrypto() as Crypto | undefined;
  if (!c?.subtle) throw new Error("html-to-pdf: password protection needs WebCrypto (crypto.subtle)");
  return c.subtle;
};
const random = (n: number): Bytes => {
  const b = new Uint8Array(n);
  webCrypto().getRandomValues(b);
  return b;
};
const concat = (...parts: Uint8Array[]): Bytes => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};
const sha = async (name: "SHA-256" | "SHA-384" | "SHA-512", data: Bytes): Promise<Bytes> =>
  new Uint8Array(await subtle().digest(name, data));

/** AES-CBC without padding: WebCrypto always pads, so the padding block is cut off again. */
async function aesCbcNoPad(key: Bytes, iv: Bytes, data: Bytes): Promise<Bytes> {
  const k = await subtle().importKey("raw", key, "AES-CBC", false, ["encrypt"]);
  const out = new Uint8Array(await subtle().encrypt({ name: "AES-CBC", iv }, k, data));
  return out.slice(0, data.length);
}

/** Algorithm 2.B of ISO 32000-2: the password hash. */
async function hash2B(password: Bytes, salt: Bytes, udata: Bytes): Promise<Bytes> {
  let k = await sha("SHA-256", concat(password, salt, udata));
  for (let round = 0; ; round++) {
    const one = concat(password, k, udata);
    const k1 = new Uint8Array(one.length * 64);
    for (let i = 0; i < 64; i++) k1.set(one, i * one.length);
    const e = await aesCbcNoPad(k.slice(0, 16), k.slice(16, 32), k1);
    let mod = 0;
    for (let i = 0; i < 16; i++) mod += e[i]!;
    mod %= 3;
    k = await sha(mod === 0 ? "SHA-256" : mod === 1 ? "SHA-384" : "SHA-512", e);
    if (round >= 63 && e[e.length - 1]! <= round - 31) break;
  }
  return k.slice(0, 32);
}

/** A password as the standard wants it: UTF-8, at most 127 bytes. */
const passwordBytes = (p: string | undefined): Bytes => new TextEncoder().encode((p ?? "").normalize("NFKC")).slice(0, 127);

/** Encrypts the document in place. Call last, just before `save({ useObjectStreams: false })`. */
export async function encryptDocument(pdfDoc: PDFDocument, options: EncryptOptions): Promise<void> {
  await loadWebCrypto();
  const ctx = pdfDoc.context;
  const fileKey = random(32);
  const user = passwordBytes(options.userPassword);
  const owner = options.ownerPassword ? passwordBytes(options.ownerPassword) : random(32);

  // U / UE: the user password's check value, and the file key wrapped by it.
  const uValidation = random(8);
  const uKeySalt = random(8);
  const U = concat(await hash2B(user, uValidation, new Uint8Array(0)), uValidation, uKeySalt);
  const UE = await aesCbcNoPad(await hash2B(user, uKeySalt, new Uint8Array(0)), new Uint8Array(16), fileKey);
  // O / OE: the same for the owner password, bound to U.
  const oValidation = random(8);
  const oKeySalt = random(8);
  const O = concat(await hash2B(owner, oValidation, U), oValidation, oKeySalt);
  const OE = await aesCbcNoPad(await hash2B(owner, oKeySalt, U), new Uint8Array(16), fileKey);

  const perm = options.permissions ?? {};
  let P = 0xfffff0c0; // reserved bits set
  if (perm.print ?? true) P |= 4 | 2048;
  if (perm.modify ?? false) P |= 8 | 1024;
  if (perm.copy ?? true) P |= 16 | 512;
  if (perm.annotate ?? false) P |= 32 | 256;
  P |= 0; // as a signed 32-bit number
  const permsPlain = new Uint8Array(16);
  new DataView(permsPlain.buffer).setInt32(0, P, true);
  permsPlain.set([0xff, 0xff, 0xff, 0xff, 0x54 /* T: metadata encrypted */, 0x61, 0x64, 0x62], 4);
  permsPlain.set(random(4), 12);
  const Perms = await aesCbcNoPad(fileKey, new Uint8Array(16), permsPlain);

  // Every string and stream of every object, except the encryption dictionary itself.
  const key = await subtle().importKey("raw", fileKey, "AES-CBC", false, ["encrypt"]);
  const encrypt = async (data: Uint8Array): Promise<Bytes> => {
    const iv = random(16);
    return concat(iv, new Uint8Array(await subtle().encrypt({ name: "AES-CBC", iv }, key, data as Bytes)));
  };
  const strings = async (obj: PDFObject): Promise<PDFObject> => {
    if (obj instanceof PDFString || obj instanceof PDFHexString) return PDFHexString.of(toHex(await encrypt(obj.asBytes())));
    if (obj instanceof PDFArray) {
      for (let i = 0; i < obj.size(); i++) obj.set(i, await strings(obj.get(i)));
      return obj;
    }
    if (obj instanceof PDFDict) {
      for (const [k, v] of obj.entries()) obj.set(k, await strings(v));
      return obj;
    }
    return obj;
  };
  for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
    if (obj instanceof PDFStream) {
      const dict = (await strings(obj.dict)) as PDFDict;
      const contents = obj.getContents();
      ctx.assign(ref, PDFRawStream.of(dict, await encrypt(contents)));
    } else ctx.assign(ref, await strings(obj));
  }

  const encryptDict = ctx.obj({
    Filter: "Standard",
    V: 5,
    R: 6,
    Length: 256,
    CF: { StdCF: { AuthEvent: "DocOpen", CFM: "AESV3", Length: 32 } },
    StmF: "StdCF",
    StrF: "StdCF",
    P: PDFNumber.of(P),
    U: PDFHexString.of(toHex(U)),
    UE: PDFHexString.of(toHex(UE)),
    O: PDFHexString.of(toHex(O)),
    OE: PDFHexString.of(toHex(OE)),
    Perms: PDFHexString.of(toHex(Perms)),
    EncryptMetadata: true,
  });
  const id = PDFHexString.of(toHex(random(16)));
  ctx.trailerInfo.Encrypt = ctx.register(encryptDict);
  ctx.trailerInfo.ID = ctx.obj([id, id]);
  void PDFName;
}

function toHex(b: Uint8Array): string {
  let s = "";
  for (let i = 0; i < b.length; i++) s += b[i]!.toString(16).padStart(2, "0");
  return s;
}
