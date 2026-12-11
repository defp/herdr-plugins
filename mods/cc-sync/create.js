// Creates a ticket for an agent that has none: the Create ticket dialog (cc-tasks) posts a job in shared
// "cc.create.jobs", since the tokens are here, and reads how it went from "cc.create.result". The new GitLab issue
// is assigned to you, and the agent's terminal is labelled with its key, which is what links the two.

import { hc, shared, setShared, notify } from "herdr";
import { createIssue as createGitlab } from "./gitlab.js";

const JOBS = "cc.create.jobs";

export class CreateJobs {
  constructor() { this.running = false; }

  // Call often. `host` is cc-sync: its settings, and fetch to read the source again once the ticket exists.
  check(cx, host) {
    const job = (shared(JOBS) ?? [])[0];
    if (this.running || !job) return;
    this.running = true;
    cx.spawn(async (cx) => {
      let result;
      try {
        if (job.provider !== "gitlab") throw new Error(`${job.provider} tickets are no longer supported; ask for a GitLab project.`);
        const made = await createGitlab(host.settings.gitlab, job);
        await hc(["label", job.address, `cc.task=${made.identifier}`]).catch(() => null);
        result = { id: job.id, ok: true, ...made };
        notify({ title: `${made.identifier} created`, body: job.title, level: "success", timeout: 10_000 });
        host.fetch(cx, "gitlab");
      } catch (e) {
        result = { id: job.id, ok: false, error: String(e?.message ?? e).slice(0, 300) };
        notify({ title: "The ticket wasn't created", body: result.error, level: "error", timeout: 20_000 });
      }
      setShared("cc.create.result", result);
      setShared(JOBS, (shared(JOBS) ?? []).filter((j) => j.id !== job.id));
      this.running = false;
      cx.notify();
    });
  }
}
