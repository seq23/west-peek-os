/**
 * The founder door as Cloudflare sees it: a named entrypoint that only a service binding in this
 * account can call. It has no URL. The form server declares
 * `services = [{ binding = "WPOS", service = "west-peek-os", entrypoint = "FounderDoor" }]`.
 * https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/rpc/
 */

import { WorkerEntrypoint } from "cloudflare:workers";
import type { Env } from "./env";
import { raiseAlert, type AlertInput, type AlertResult } from "./services/alertRing";
import { fileFounderSubmission, type FounderFiling, type FounderHandoff } from "./services/founderDoor";

export class FounderDoor extends WorkerEntrypoint<Env> {
  async file(handoff: FounderHandoff): Promise<FounderFiling> {
    return fileFounderSubmission(this.env, handoff);
  }

  /** An alert from another of our Workers becomes owned work, beside whatever email it sends. */
  async alert(input: AlertInput): Promise<AlertResult> {
    return raiseAlert(this.env, input);
  }
}
