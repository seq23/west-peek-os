/**
 * The grader door as Cloudflare sees it: a named entrypoint that only a service binding in this account can call. It
 * has no URL. Boss OS's grader declares
 * `services = [{ binding = "WPOS", service = "west-peek-os", entrypoint = "GraderDoor" }]`.
 * https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/rpc/
 */
import { WorkerEntrypoint } from "cloudflare:workers";
import type { Env } from "./env";
import { fileGraderTest, graderEvidence, graderStats, type GraderAgent, type GraderTest } from "./services/graderDoor";

export class GraderDoor extends WorkerEntrypoint<Env> {
  fileTest(test: GraderTest) {
    return fileGraderTest(this.env, test);
  }

  evidence(test: { agent: GraderAgent; day: string; nonce: string }) {
    return graderEvidence(this.env, test);
  }

  stats(from: number, to: number) {
    return graderStats(this.env, from, to);
  }
}
