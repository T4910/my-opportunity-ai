import { describe, expect, it } from "vite-plus/test";
import { parseMemoryPayload, profilePatch } from "./memory";
import { emptyProfile } from "./profile";
import { formatChatReply, parseCommand, splitForTelegram } from "./telegram";

describe("memory payloads", () => {
  it("validates per kind", () => {
    expect(parseMemoryPayload("skill", JSON.stringify({ name: "Rust" }))).toEqual({
      kind: "skill",
      value: { name: "Rust" },
    });
    expect(parseMemoryPayload("award", JSON.stringify({ title: "Best project", year: "2024", detail: "" }))).toBeNull();
    expect(parseMemoryPayload("note", "nope")).toBeNull();
  });

  it("patches the profile without duplicates", () => {
    const profile = { ...emptyProfile(), skills: ["rust"], summary: "BSc CS." };
    expect(profilePatch(profile, { kind: "skill", value: { name: "Rust" } })).toBeNull();
    expect(profilePatch(profile, { kind: "skill", value: { name: "Go" } })).toEqual({ skills: ["rust", "Go"] });
    expect(profilePatch(profile, { kind: "note", value: { text: "Prefers Germany." } })).toEqual({
      summary: "BSc CS.\n\nPrefers Germany.",
    });
    const test = { name: "IELTS", status: "taken" as const, score: "7.5", date: "", expiry: "" };
    const withOld = { ...profile, tests: [{ ...test, score: "6.5" }] };
    expect(profilePatch(withOld, { kind: "test", value: test })).toEqual({ tests: [test] });
  });
});

describe("telegram chat formatting", () => {
  it("splits long replies on line boundaries", () => {
    const text = `${"a".repeat(30)}\n${"b".repeat(30)}\n${"c".repeat(30)}`;
    expect(splitForTelegram(text, 70)).toEqual([`${"a".repeat(30)}\n${"b".repeat(30)}`, "c".repeat(30)]);
  });

  it("escapes replies and adds memory buttons", () => {
    const messages = formatChatReply({
      content: "<b>hi</b>",
      flags: [],
      suggestions: [{ id: "s1", summary: "Skill: Go" }],
    });
    expect(messages[0]!.text).toBe("&lt;b&gt;hi&lt;/b&gt;");
    expect(messages[1]!.buttons[0]!.map((b) => b.callback_data)).toEqual(["mem:s1:y", "mem:s1:n"]);
  });

  it("parses /chat with text", () => {
    expect(parseCommand("/chat hello there")).toEqual({ name: "chat", text: "hello there" });
    expect(parseCommand("/chat")).toEqual({ name: "chat", text: "" });
  });
});
