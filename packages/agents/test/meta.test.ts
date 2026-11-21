import { afterEach, describe, expect, it } from "vitest";
import { AGENT_META, ALLOWED_MODELS, agentConfig, getAgentOverrides, setAgentOverrides } from "../src/meta";

afterEach(() => setAgentOverrides({}));

describe("agent model settings", () => {
  it("runs every agent on Haiku by default", () => {
    for (const [agent, meta] of Object.entries(AGENT_META)) expect(meta.model, agent).toBe("claude-haiku-5-5");
    expect(agentConfig("strategist").model).toBe("claude-haiku-5-5");
    expect(agentConfig("concierge").fast).toBe(false);
  });

  it("applies per-agent overrides and leaves the others alone", () => {
    setAgentOverrides({ strategist: { model: "claude-sonnet-5-5", effort: "high" }, critic: { effort: "low" } });
    expect(agentConfig("strategist")).toMatchObject({ model: "claude-sonnet-5-5", effort: "high", fast: false });
    expect(agentConfig("critic")).toMatchObject({ model: "claude-haiku-5-5", effort: "low" });
    expect(agentConfig("flight_scout").model).toBe("claude-haiku-5-5");
    setAgentOverrides({});
    expect(agentConfig("strategist").model).toBe("claude-haiku-5-5");
  });

  it("refuses Opus, unknown agents and bad values", () => {
    expect(ALLOWED_MODELS).toEqual(["claude-haiku-5-5", "claude-sonnet-5-5"]);
    setAgentOverrides({ critic: { model: "claude-opus-5-5" }, nobody: { model: "claude-sonnet-5-5" }, composer: { effort: "max" }, intake: null as never });
    expect(getAgentOverrides()).toEqual({});
    expect(agentConfig("critic").model).toBe("claude-haiku-5-5");
  });
});
