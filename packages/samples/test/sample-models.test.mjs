import assert from "node:assert/strict";
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { createServer } from "vite";

const sampleRoot = fileURLToPath(new URL("..", import.meta.url));

async function startServer(root) {
  const server = await createServer({
    root,
    configFile: false,
    optimizeDeps: { noDiscovery: true },
    server: { host: "127.0.0.1", port: 0 },
  });
  await server.listen();
  return server;
}

test("exports every shared STEP sample with an accessible asset URL", async () => {
  const server = await startServer(sampleRoot);
  try {
    const { defaultSample, sampleModels } = await server.ssrLoadModule("/src/index.ts");
    const files = (await readdir(join(sampleRoot, "src/models"), { withFileTypes: true }))
      .filter((entry) => entry.isFile() && /\.st(?:ep|p)$/i.test(entry.name))
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b));

    assert.equal(defaultSample?.name, "multibodyTest.step");
    assert.ok(files.includes("iconCube.step"));
    assert.deepEqual(sampleModels.map(({ name }) => name), files);

    const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
    for (const { name, url } of sampleModels) {
      const response = await fetch(new URL(url, origin));
      assert.equal(response.status, 200, name);
      assert.deepEqual(
        Buffer.from(await response.arrayBuffer()),
        await readFile(join(sampleRoot, "src/models", name)),
      );
    }
  } finally {
    await server.close();
  }
});

test("discovers new STEP files without including unrelated files", async () => {
  const root = await mkdtemp(join(tmpdir(), "browser-step-samples-"));
  try {
    await mkdir(join(root, "src/models"), { recursive: true });
    await copyFile(join(sampleRoot, "src/index.ts"), join(root, "src/index.ts"));
    for (const name of ["new.step", "other.STP", "mixed.StEp", "notes.txt"]) {
      await writeFile(join(root, "src/models", name), name);
    }
    const server = await startServer(root);
    try {
      const { sampleModels } = await server.ssrLoadModule("/src/index.ts");
      assert.deepEqual(
        sampleModels.map(({ name }) => name),
        ["mixed.StEp", "new.step", "other.STP"],
      );
    } finally {
      await server.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
