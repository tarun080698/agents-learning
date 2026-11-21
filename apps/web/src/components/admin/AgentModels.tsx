"use client";

import { useState } from "react";
import type { AgentSettings } from "@/lib/server/agentSettings";
import { cn } from "@/lib/cn";
import { avgRunText } from "@/lib/insights";

const usd = (n: number) => (n < 0.005 ? "$0.00" : `$${n.toFixed(2)}`);

/** Admin control: which Claude model each agent runs on. Saved to the database; the worker picks it up within seconds. */
export function AgentModels({ initial }: { initial: AgentSettings }) {
  const [data, setData] = useState(initial);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);

  async function save(body: Record<string, unknown>, key: string, done: string) {
    setBusy(key);
    setMessage(null);
    try {
      const res = await fetch("/api/admin/agent-settings", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const payload = (await res.json()) as AgentSettings & { error?: string };
      if (!res.ok) throw new Error(payload.error ?? "Could not save.");
      setData(payload);
      setMessage({ tone: "ok", text: done });
    } catch (err) {
      setMessage({ tone: "error", text: err instanceof Error ? err.message : "Could not save." });
    } finally {
      setBusy(null);
    }
  }

  const labelOf = (id: string) => data.models.find((m) => m.id === id)?.label ?? id;
  const sonnetCount = data.agents.filter((a) => a.model === "claude-sonnet-5-5").length;
  const week = data.agents.reduce((sum, a) => sum + a.last7d.usd, 0);
  const selectClass = "h-11 rounded-[10px] border bg-paper px-2.5 text-[14px] desk:h-9";

  return (
    <section aria-labelledby="models-h" className="mb-5 rounded-[22px] border border-line bg-surface p-4 shadow-card desk:p-6" data-testid="agent-models">
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="eyebrow mb-1.5">Settings · applies to the next task</p>
          <h2 id="models-h" className="font-display text-[30px] leading-none">Agent models</h2>
          <p className="mt-2 max-w-[62ch] text-[14px] text-ink-2">
            Every agent runs on Haiku 5.5 unless you change it here.{" "}
            {sonnetCount === 0 ? "All agents are on Haiku now." : `${sonnetCount} of ${data.agents.length} agents are on Sonnet.`} Agent spend in the last 7 days: {usd(week)}.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {data.models.map((m) => (
            <button
              key={m.id}
              type="button"
              disabled={busy !== null}
              onClick={() => save({ all: m.id }, "all", `All agents set to ${m.label}.`)}
              className="inline-flex h-11 items-center rounded-full border border-line-strong px-4 text-[13.5px] font-semibold text-ink hover:bg-sunken disabled:opacity-50 desk:h-9"
            >
              Set all to {m.label}
            </button>
          ))}
        </div>
      </div>

      <p className="mb-3 text-[12.5px] text-ink-2">
        {data.models.map((m) => `${m.label}: $${m.input} in / $${m.output} out per million tokens`).join(" · ")}
      </p>

      {/* relative: the visually hidden labels inside the table are positioned against this box, so they scroll with it instead of widening the page */}
      <div className="relative overflow-x-auto" role="region" aria-label="Agent models, runs and spend" tabIndex={0}>
        <table className="w-full min-w-[860px] border-collapse text-left text-[14px]">
          <thead>
            <tr className="border-b border-line text-[11.5px] uppercase tracking-[0.08em] text-ink-2">
              <th className="py-2 pr-3 font-semibold">Agent</th>
              <th className="py-2 pr-3 font-semibold">Model</th>
              <th className="py-2 pr-3 font-semibold">Effort</th>
              <th className="py-2 pr-3 text-right font-semibold">Runs · 7 d</th>
              <th className="py-2 pr-3 text-right font-semibold">Spend · 7 d</th>
              <th className="whitespace-nowrap py-2 text-right font-semibold" title="Real runs in the last 7 days: seconds from task start to finish, and spend divided by runs">Avg per run · 7 d</th>
            </tr>
          </thead>
          <tbody>
            {data.agents.map((a) => (
              <tr key={a.agent} className="border-b border-line last:border-0" data-testid={`agent-row-${a.agent}`}>
                <td className="py-2.5 pr-3 align-top">
                  <div className="font-semibold">
                    {a.name}
                    {a.usesWeb ? <span className="ml-2 rounded-full bg-sunken px-2 py-0.5 text-[11px] font-medium text-ink-2">web search</span> : null}
                  </div>
                  <div className="text-[12.5px] text-ink-2">{a.persona}</div>
                </td>
                <td className="py-2.5 pr-3 align-top">
                  <label className="sr-only" htmlFor={`model-${a.agent}`}>Model for {a.name}</label>
                  <select
                    id={`model-${a.agent}`}
                    value={a.model}
                    disabled={busy !== null}
                    onChange={(e) => save({ agent: a.agent, model: e.target.value, effort: a.effort }, a.agent, `${a.name} now runs on ${labelOf(e.target.value)}.`)}
                    className={cn(selectClass, a.model !== a.defaultModel ? "border-accent font-semibold" : "border-line-strong")}
                  >
                    {data.models.map((m) => (
                      <option key={m.id} value={m.id}>{m.label}</option>
                    ))}
                  </select>
                </td>
                <td className="py-2.5 pr-3 align-top">
                  <label className="sr-only" htmlFor={`effort-${a.agent}`}>Effort for {a.name}</label>
                  <select
                    id={`effort-${a.agent}`}
                    value={a.effort}
                    disabled={busy !== null}
                    onChange={(e) => save({ agent: a.agent, model: a.model, effort: e.target.value }, a.agent, `${a.name} effort set to ${e.target.value}.`)}
                    className={cn(selectClass, a.effort !== a.defaultEffort ? "border-accent font-semibold" : "border-line-strong")}
                  >
                    {data.efforts.map((e) => (
                      <option key={e} value={e}>{e}</option>
                    ))}
                  </select>
                </td>
                <td className="py-2.5 pr-3 text-right align-top tabular-nums">{a.last7d.runs}</td>
                <td className="py-2.5 pr-3 text-right align-top tabular-nums">{usd(a.last7d.usd)}</td>
                <td className={cn("whitespace-nowrap py-2.5 text-right align-top tabular-nums", a.last7d.runs === 0 && "text-ink-3")} aria-label={a.last7d.runs === 0 ? "No runs in the last 7 days" : undefined} data-testid="agent-avg">
                  {avgRunText(a.last7d)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p aria-live="polite" className={cn("mt-3 min-h-[20px] text-[13px]", message?.tone === "error" ? "font-semibold text-ink" : "text-ink-2")}>
        {message?.text ?? ""}
      </p>
    </section>
  );
}
