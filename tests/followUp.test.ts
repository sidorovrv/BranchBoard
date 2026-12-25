import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { answerText, chatNumberOf } from "@branchboard/core";
import { createApp } from "../packages/server/src/app";
import { fakeRuntime } from "../packages/server/src/runtimes/fake";
import type { RuntimeSteps } from "../packages/server/src/run/types";
import { appClient } from "./support";

const PORT = 47391;
const directory = mkdtempSync(join(tmpdir(), "branchboard-follow-up-"));
const runs: { input: string; forkedFrom?: string; sessionId: string }[] = [];

const scripted: RuntimeSteps<any, any> = {
  ...fakeRuntime,
  openSession: async (plan, scope) => {
    const sessionId = `session-${runs.length + 1}`;
    runs.push({ input: "", forkedFrom: plan.spine?.runtimeRef.sessionId, sessionId });
    return { ...(await fakeRuntime.openSession(plan, scope)), sessionId };
  },
  execute: async function* (session, input, scope) {
    runs.at(-1)!.input = input;
    scope.setRuntimeRef({ sessionId: session.sessionId });
    yield { type: "chunk", text: `answer ${runs.length}` };
  },
};

let server: ReturnType<typeof createApp>;
let boardId = "";
const client = appClient(() => server, PORT);
const { command } = client;

beforeAll(async () => {
  server = createApp({
    databasePath: join(directory, "follow-up.db"),
    security: { port: PORT, extraOrigins: [] },
    webRoot: join(directory, "none"),
    runtimes: { fake: scripted, opencode: fakeRuntime, claude: fakeRuntime },
  });
});

afterAll(() => rmSync(directory, { recursive: true, force: true }));

describe("follow-ups in one node", () => {
  it("continues the node's session and keeps the prompt and answer in that node", async () => {
    boardId = (await command({ type: "createBoard", title: "Follow-ups", workspacePath: directory, mode: "fake" })).json.id;
    const nodeId = (await command({ type: "reply", boardId, parentIds: [], prompt: "first" })).json.nodeId;
    await client.waitForStatus(boardId, nodeId, "done");

    await command({ type: "followUp", boardId, nodeId, prompt: "second" });
    await client.waitForStatus(boardId, nodeId, "done");

    const view = await client.view(boardId);
    expect(Object.keys(view.graph.nodes)).toEqual([nodeId]);
    expect(answerText(view.parts[nodeId], 1)).toBe("answer 1\n\n**Follow-up:** second\n\nanswer 2");
    expect(runs[1]).toMatchObject({ forkedFrom: "session-1", input: "second" });

    const childId = (await command({ type: "reply", boardId, parentIds: [nodeId], prompt: "third" })).json.nodeId;
    await client.waitForStatus(boardId, childId, "done");
    expect(runs[2]).toMatchObject({ forkedFrom: "session-2" });
    const { graph } = await client.view(boardId);
    expect([chatNumberOf(graph, nodeId), chatNumberOf(graph, childId)]).toEqual([1, 2]);
  });

  it("renames the board when the first parent node is renamed, but not for a child", async () => {
    const created = (await command({ type: "createBoard", title: "Before", workspacePath: directory, mode: "fake" })).json.id;
    const parent = (await command({ type: "reply", boardId: created, parentIds: [], prompt: "parent" })).json.nodeId;
    await client.waitForStatus(created, parent, "done");
    const child = (await command({ type: "reply", boardId: created, parentIds: [parent], prompt: "child" })).json.nodeId;
    await client.waitForStatus(created, child, "done");
    const boardTitle = async () => (await command({ type: "updateBoard", boardId: created })).json.title;

    await command({ type: "editNode", boardId: created, nodeId: child, fields: { title: "Child name" } });
    expect(await boardTitle()).toBe("Before");

    await command({ type: "editNode", boardId: created, nodeId: parent, fields: { title: "Parent name" } });
    expect(await boardTitle()).toBe("Parent name");
  });
});
