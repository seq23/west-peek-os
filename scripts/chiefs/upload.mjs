// A file from the chief's working folder into her Drive (chiefs PR 2, item 6). The Mac only reads the file: a path that
// leaves the working folder (.., an absolute path elsewhere, a link pointing out) is refused, and the bytes go to the
// Worker, which decides the type, size and folder on those bytes (src/worker/effects/chiefDriveUpload.ts).
import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import path from "node:path";

export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const refusal = (code) => ({ ok: false, code });

/** The file's bytes, or a refusal. Never reads more than the limit plus one byte. */
export async function readWorkingFile(root, file) {
  if (typeof root !== "string" || !root || typeof file !== "string" || !file || file.includes("\0")) return refusal("FILE_NOT_IN_WORKING_FOLDER");
  let home;
  let real;
  try {
    home = await realpath(root);
    real = await realpath(path.resolve(home, file));
  } catch { return refusal("FILE_NOT_FOUND"); }
  if (!real.startsWith(home + path.sep)) return refusal("FILE_NOT_IN_WORKING_FOLDER");
  let handle;
  try {
    handle = await open(real, constants.O_RDONLY | constants.O_NOFOLLOW);
    const stat = await handle.stat();
    if (!stat.isFile()) return refusal("FILE_NOT_FOUND");
    if (stat.size > MAX_UPLOAD_BYTES) return refusal("FILE_TOO_LARGE");
    const buffer = Buffer.alloc(MAX_UPLOAD_BYTES + 1);
    let size = 0;
    for (;;) {
      const { bytesRead } = await handle.read(buffer, size, buffer.length - size, size);
      if (!bytesRead) break;
      size += bytesRead;
      if (size > MAX_UPLOAD_BYTES) return refusal("FILE_TOO_LARGE");
    }
    return { ok: true, bytes: buffer.subarray(0, size) };
  } catch {
    return refusal("FILE_NOT_FOUND");
  } finally {
    await handle?.close().catch(() => {});
  }
}

/** upload_file: read on the Mac, decided and uploaded by the Worker. Whatever fails is said as not uploaded. */
export async function uploadFromWorkingFolder(root, args, worker) {
  const read = await readWorkingFile(root, args?.file);
  if (!read.ok) return read;
  const name = String(args?.name ?? path.basename(String(args.file)));
  try {
    const answer = await worker({ account: String(args?.account ?? ""), parent: String(args?.folder ?? ""), name,
      mime_type: String(args?.mime_type ?? ""), content_base64: read.bytes.toString("base64") });
    return answer && typeof answer === "object" ? answer : refusal("GOOGLE_COULD_NOT_UPLOAD");
  } catch {
    return refusal("GOOGLE_COULD_NOT_UPLOAD");
  }
}
