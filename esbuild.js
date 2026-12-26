import * as fs from "fs";
import * as path from "path";

import * as esbuild from "esbuild";

const production = process.argv.includes("--production");
const watch = process.argv.includes("--watch");
const bench = process.argv.includes("--bench");

const esbuildProblemMatcherPlugin = {
  name: "esbuild-problem-matcher",

  setup(build) {
    build.onStart(() => {
      console.log("[watch] build started");
    });

    build.onEnd((result) => {
      for (const { text, location } of result.errors) {
        console.error(`✘ [ERROR] ${text}`);
        if (location) {
          console.error(`    ${location.file}:${location.line}:${location.column}:`);
        }
      }
      console.log("[watch] build finished");
    });
  },
};

// Workspace opened by the `bench` test label and fully scanned by the markers-tree bench:
// PACKAGES copies of the fixtures under src/, plus files the scan must skip (README.md via
// inline-markers.comments.exclude, node_modules via the default search.exclude).
const BENCH_PACKAGES = 50;

function generateBenchWorkspace(fixtureDir, outDir) {
  fs.rmSync(outDir, { recursive: true, force: true });
  const fixtures = fs.readdirSync(fixtureDir).filter((f) => f.endsWith(".ts"));
  const copyFixtures = (dir) => {
    fs.mkdirSync(dir, { recursive: true });
    for (const f of fixtures) fs.copyFileSync(path.join(fixtureDir, f), path.join(dir, f));
  };
  for (let i = 0; i < BENCH_PACKAGES; i++) {
    const dir = path.join(outDir, "src", `pkg-${String(i).padStart(2, "0")}`);
    copyFixtures(dir);
    fs.writeFileSync(path.join(dir, "README.md"), "# Package\n\n<!-- TODO: excluded -->\n");
  }
  copyFixtures(path.join(outDir, "node_modules", "dep"));
}

async function main() {
  const ctx = await esbuild.context({
    entryPoints: ["src/extension.ts"],
    bundle: true,
    format: "cjs",
    minify: production,
    sourcemap: !production,
    sourcesContent: false,
    platform: "node",
    target: "node24",
    outfile: "dist/extension.js",
    external: ["vscode"],
    logLevel: "info",
    plugins: [esbuildProblemMatcherPlugin],
    treeShaking: true,
  });

  if (watch) {
    await ctx.watch();
  } else {
    await ctx.rebuild();
    await ctx.dispose();
  }

  const testFiles = [];
  const testDir = "src/test";
  if (fs.existsSync(testDir)) {
    const files = fs.readdirSync(testDir, { recursive: true });
    for (const file of files) {
      if (file.endsWith(".test.ts")) {
        testFiles.push(path.join(testDir, file));
      }
    }
  }

  if (!production && testFiles.length > 0) {
    const testCtx = await esbuild.context({
      entryPoints: testFiles,
      bundle: true,
      format: "cjs",
      platform: "node",
      target: "node24",
      outbase: testDir,
      outdir: "dist/test",
      external: ["vscode"],
      sourcemap: !production,
      logLevel: "info",
      plugins: [esbuildProblemMatcherPlugin],
    });

    if (watch) {
      await testCtx.watch();
    } else {
      await testCtx.rebuild();
      await testCtx.dispose();
    }
  }

  if (bench) {
    const benchCtx = await esbuild.context({
      entryPoints: [
        "src/test/bench/runner.ts",
        "src/test/bench/runner-activation.ts",
        "src/test/bench/scanner-runner.ts",
      ],
      bundle: true,
      format: "cjs",
      platform: "node",
      target: "node24",
      outdir: "dist/test/bench",
      external: ["vscode"],
      sourcemap: true,
      logLevel: "info",
      plugins: [esbuildProblemMatcherPlugin],
    });
    await benchCtx.rebuild();
    await benchCtx.dispose();

    const srcFixtures = path.join("src", "test", "bench", "fixtures");
    const distFixtures = path.join("dist", "test", "bench", "fixtures");
    fs.cpSync(srcFixtures, distFixtures, { recursive: true });
    generateBenchWorkspace(srcFixtures, path.join("dist", "test", "bench", "workspace"));
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
