/**
 * One pull request as GitHub has it now: a read-only GET to api.github.com, nothing else.
 *
 * Her repos are public, so a refused token is retried without it. Anything that cannot be read is UNREAD,
 * never a guess: the caller decides what an unreadable pull request means.
 */
export async function pullState(token: string | undefined, url: string): Promise<"OPEN" | "MERGED" | "CLOSED" | "UNREAD"> {
  return (await pullRead(token, url)).state;
}

/** The same read, with the commit a MERGED pull request left on main (null for every other state). */
export async function pullRead(token: string | undefined, url: string): Promise<{ state: "OPEN" | "MERGED" | "CLOSED" | "UNREAD"; mergeSha: string | null }> {
  const unread = { state: "UNREAD" as const, mergeSha: null };
  const m = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)$/.exec(url);
  if (!m) return unread;
  for (const bearer of token ? [token, null] : [null]) {
    try {
      const res = await fetch(`https://api.github.com/repos/${m[1]}/${m[2]}/pulls/${m[3]}`, {
        headers: { accept: "application/vnd.github+json", "user-agent": "west-peek-os-worker", ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) },
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) continue;
      const pr = (await res.json()) as { state?: string; merged?: boolean; merged_at?: string | null; merge_commit_sha?: string | null };
      if (pr.state === "open") return { state: "OPEN", mergeSha: null };
      if (pr.state !== "closed") return unread;
      // `merge_commit_sha` is set on open pull requests too (a trial merge), so it counts only with `merged`.
      return pr.merged || pr.merged_at ? { state: "MERGED", mergeSha: pr.merge_commit_sha || null } : { state: "CLOSED", mergeSha: null };
    } catch {
      continue;
    }
  }
  return unread;
}
