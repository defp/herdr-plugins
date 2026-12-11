// Creates a ticket for an agent that has none: the Create ticket dialog (cc-tasks) posts a job in shared
// "cc.create.jobs", since the tokens are here, and reads how it went from "cc.create.result". The new ticket is
// assigned to you, and the agent's terminal is labelled with its key, which is what links the two.

import { hc, shared, setShared, notify } from "herdr";
import { teams, createIssue as createLinear, setParent as parentLinear } from "./linear.js";
import { createIssue as createGitlab } from "./gitlab.js";

const JOBS = "cc.create.jobs";

export class CreateJobs {
  constructor() { this.running = false; this.metaAsked = shared("cc.create.meta.request")?.at ?? 0; }

  // Call often. `host` is cc-sync: its settings, and fetch to read the source again once the ticket exists.
  check(cx, host) {
    this.meta(cx, host);
    this.parents(cx, host);
    const job = (shared(JOBS) ?? [])[0];
    if (this.running || !job) return;
    this.running = true;
    cx.spawn(async (cx) => {
      let result;
      try {
        const made = job.provider === "gitlab" ? await createGitlab(host.settings.gitlab, job) : await createLinear(host.settings.linear.apiKey, job);
        await hc(["label", job.address, `cc.task=${made.identifier}`]).catch(() => null);
        result = { id: job.id, ok: true, ...made };
        notify({ title: `${made.identifier} created`, body: job.title, level: "success", timeout: 10_000 });
        host.fetch(cx, job.provider);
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

  // A parent chosen in the sidebar for two Linear issues is set there too (shared "cc.parent.jobs":
  // { id, provider, child, parent | null }), so Linear's own hierarchy, which the sidebar goes by, says the same.
  parents(cx, host) {
    const job = (shared("cc.parent.jobs") ?? [])[0];
    if (this.parenting || !job) return;
    this.parenting = true;
    cx.spawn(async (cx) => {
      try {
        await parentLinear(host.settings.linear.apiKey, job.child, job.parent);
        notify({ title: job.parent ? `${job.child} is under ${job.parent} in Linear` : `${job.child} has no parent in Linear now`, level: "success", timeout: 6000 });
        host.fetch(cx, job.provider);
      } catch (e) {
        notify({ title: `Linear didn't change ${job.child}'s parent`, body: `${String(e?.message ?? e).slice(0, 200)} It is kept in the sidebar only.`, level: "warning", timeout: 15_000 });
      }
      setShared("cc.parent.jobs", (shared("cc.parent.jobs") ?? []).filter((j) => j.id !== job.id));
      this.parenting = false;
      cx.notify();
    });
  }

  // What the dialog offers: Linear's teams.
  meta(cx, host) {
    const asked = shared("cc.create.meta.request");
    if (!asked?.at || asked.at <= this.metaAsked) return;
    this.metaAsked = asked.at;
    cx.spawn(async () => {
      const s = host.settings, meta = { at: asked.at };
      if (s.linear.enabled !== false && s.linear.apiKey)
        meta.linear = await teams(s.linear.apiKey).then((list) => ({ teams: list }), (e) => ({ error: String(e?.message ?? e).slice(0, 160) }));
      setShared("cc.create.meta", meta);
    });
  }
}
