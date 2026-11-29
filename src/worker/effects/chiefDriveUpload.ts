/*
 * A FILE INTO HER DRIVE (chiefs PR 2, item 6). A chief puts a PDF or an image from its working folder on the Mac into a
 * Drive folder of a connected account. The Mac only reads the file; everything that decides is here, on the bytes:
 *   · the type is the one the file's first bytes carry (seatAttachments' signatures), never the name or the claim;
 *   · the size is the decoded length, never a number the caller sent; 5 MB is Drive's one-request upload ceiling;
 *   · the folder is checked by the same firm-only test as every other write (confinedToFirm): her own, seen by no one
 *     outside the firm;
 *   · it is always a NEW file: no file id is ever sent, so nobody's existing file is replaced, even one of the same name;
 *   · (uploadToDrive, in chiefGoogleWorkspace.ts) an answer from Drive without the new file's id and exact size is "could not upload", never "done".
 */
import { bytesAre } from "../ai/seatAttachments";

export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
/** The largest request the chief-tool route reads: a 5 MB file as base64 plus its lease and names. */
export const UPLOAD_REQUEST_BYTES = Math.ceil(MAX_UPLOAD_BYTES / 3) * 4 + 16_384;
export const UPLOAD_TYPES = ["application/pdf", "image/png", "image/jpeg", "image/gif", "image/webp"] as const;
export const DRIVE_ID = /^[A-Za-z0-9_-]{1,200}$/;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

export type UploadArgs = { parent: string; name: string; mime_type: string; content_base64: string };
export type Upload = { parent: string; name: string; mimeType: string; bytes: Uint8Array<ArrayBuffer> };

/** The upload a chief may make, or the refusal code. Pure: nothing is read or fetched. */
export function driveUploadRequest(args: UploadArgs): Upload | { refusal: string } {
  const name = args.name.trim();
  if (!DRIVE_ID.test(args.parent)) return { refusal: "DRIVE_FOLDER_REQUIRED" };
  if (!name || name.length > 200 || /[\x00-\x1f\x7f/\\]/.test(name)) return { refusal: "FILE_NAME_NOT_ALLOWED" };
  if (!(UPLOAD_TYPES as readonly string[]).includes(args.mime_type)) return { refusal: "FILE_TYPE_NOT_ALLOWED" };
  const text = args.content_base64;
  if (text.length > Math.ceil(MAX_UPLOAD_BYTES / 3) * 4) return { refusal: "FILE_TOO_LARGE" };
  if (text.length % 4 !== 0 || !BASE64.test(text)) return { refusal: "FILE_UNREADABLE" };
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    const bin = atob(text);
    bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  } catch { return { refusal: "FILE_UNREADABLE" }; }
  if (bytes.byteLength === 0) return { refusal: "FILE_UNREADABLE" };
  if (bytes.byteLength > MAX_UPLOAD_BYTES) return { refusal: "FILE_TOO_LARGE" };
  // The type is what the bytes are: a "pdf" that is a script, an archive or a page is refused.
  if (!bytesAre(args.mime_type, text.slice(0, 16))) return { refusal: "FILE_TYPE_NOT_ALLOWED" };
  return { parent: args.parent, name, mimeType: args.mime_type, bytes };
}
