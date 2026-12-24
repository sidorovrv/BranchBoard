import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { createOpencode2Runtime } from "../packages/server/src/runtimes/opencode2";
import { createServerPool } from "../packages/server/src/runtimes/opencodeServer";
import type { RunScope } from "../packages/server/src/run/types";

describe("OpenCode 2 follow-up session", () => {
  it("sets permissions on the fork when the engine answers 204 with no body", async () => {
    const requests: string[] = [];
    const engine = createServer((request, response) => {
      const route = `${request.method} ${new URL(request.url!, "http://engine").pathname}`;
      requests.push(route);
      if (request.method === "PATCH") return void response.writeHead(204).end();
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ data: route.endsWith("/fork") ? { id: "ses_fork" } : [] }));
    });
    await new Promise<void>((resolve) => engine.listen(0, "127.0.0.1", resolve));
    try {
      const baseUrl = `http://127.0.0.1:${(engine.address() as AddressInfo).port}`;
      const pool = createServerPool({ logName: "test", label: "The engine", healthPath: "/api/health", missingMessage: "missing", remote: () => ({ baseUrl }) });
      const runtime = createOpencode2Runtime({ id: "opencode2", pool });
      const plan = { spine: { runtimeRef: { sessionId: "ses_parent" } }, missingTurns: [] } as unknown as Parameters<typeof runtime.openSession>[0];
      const scope = { workspacePath: "/workspace", permissionMode: "acceptEdits" } as RunScope;

      await expect(runtime.openSession(plan, scope)).resolves.toMatchObject({ sessionId: "ses_fork", isFork: true });
      expect(requests).toContain("POST /api/session/ses_parent/fork");
      expect(requests).toContain("PATCH /api/session/ses_fork");
    } finally {
      engine.closeAllConnections();
      engine.close();
    }
  });
});
