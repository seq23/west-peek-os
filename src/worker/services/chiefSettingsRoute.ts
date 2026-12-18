import { z } from "zod";
import { chiefSessionFor } from "../../shared/work/chiefOfStaff";
import { boundedText } from "../effects/chiefGoogleWorkspace";
import { json, type RouteContext } from "../router";
import { actorFromIdentity, HOME_FIRM_SCOPE } from "./authorize";
import { CHIEF_SWITCHES, chiefSwitches, setChiefSwitch } from "./chiefReplies";

const change = z.object({ key: z.enum(CHIEF_SWITCHES), enabled: z.boolean() }).strict();
const privateHeaders = { "cache-control": "no-store" };

export async function handleChiefSettings({ env, identity, params, request }: RouteContext): Promise<Response> {
  const chiefId = params.id!;
  const chief = chiefSessionFor(chiefId);
  const fail = (status: number, detail: string) => json({ detail }, { status, headers: privateHeaders });
  if (!chief || !identity || chief.principal.firmUserId !== identity.id || !identity.roles.includes("MANAGING_PARTNER") ||
      !actorFromIdentity(identity).firmScopes.includes(HOME_FIRM_SCOPE)) {
    return fail(404, "Chief settings were not found.");
  }
  if (request.method === "POST") {
    const origin = request.headers.get("origin");
    if (origin && origin !== new URL(request.url).origin) return fail(403, "Open West Peek OS to change these settings.");
    if (request.headers.get("content-type")?.split(";")[0] !== "application/json") return fail(415, "Choose a setting.");
    let raw: unknown;
    try {
      raw = JSON.parse(await boundedText(request.body, 2048) ?? "null");
    } catch {
      return fail(400, "Choose a setting.");
    }
    const parsed = change.safeParse(raw);
    if (!parsed.success) return fail(400, "Choose a setting.");
    const { key, enabled } = parsed.data;
    await setChiefSwitch(env, chiefId, key, enabled, identity.id);
  }
  try {
    return json({ switches: await chiefSwitches(env, chiefId) }, { headers: privateHeaders });
  } catch {
    return fail(503, "Inbox settings are temporarily unavailable.");
  }
}
