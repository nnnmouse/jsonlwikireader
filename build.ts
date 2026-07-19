import { build } from "esbuild";
import { execSync } from "node:child_process";
import { mkdirSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { platform } from "node:os";
import * as path from "node:path";

const buildSea = process.argv.includes("--sea");
const isWindows = platform() === "win32";
const isMac = platform() === "darwin";

const distDir = path.resolve("dist");
const outputBinary = isWindows
  ? path.join(distDir, "jsonlwikireader.exe")
  : path.join(distDir, "jsonlwikireader");
const jsBundle = path.join(distDir, "jsonlwikireader.js");
const seaConfigFile = path.resolve("sea-config.json");

async function runBuild(): Promise<void> {
  console.log("1. Starting esbuild compilation...");

  mkdirSync(distDir, { recursive: true });

  await build({
    entryPoints: ["src/jsonlwikireader.ts"],
    bundle: true,
    platform: "node",
    target: "node26",
    format: "esm",
    minify: true,
    outfile: jsBundle,
    banner: {
      js: "import { createRequire } from 'module'; const require = createRequire(import.meta.url);",
    },
  });

  console.log("   - esbuild compilation completed successfully.");

  if (buildSea) {
    console.log(
      "\n2. Compiling Single Executable Application (SEA) Natively...",
    );

    const seaConfig = {
      main: jsBundle,
      output: outputBinary,
      mainFormat: "module",
      disableExperimentalSEAWarning: true,
      useSnapshot: false,
      useCodeCache: true,
    };
    writeFileSync(seaConfigFile, JSON.stringify(seaConfig, null, 2));

    console.log(`   - Generating native executable at: ${outputBinary}`);
    execSync("node --build-sea sea-config.json", { stdio: "inherit" });

    if (isMac) {
      console.log("   - Resigning macOS binary target...");
      try {
        execSync(`codesign --sign - "${outputBinary}"`);
      } catch (err) {
        console.warn(
          "     [Warning] Local ad-hoc signing failed (normal if Xcode command line tools are missing).",
          err instanceof Error ? err.message : String(err),
        );
      }
    }

    console.log("\n3. Cleaning up temporary SEA build artifacts...");
    if (existsSync(seaConfigFile)) rmSync(seaConfigFile);

    console.log(`\nExecutable successfully generated at: ${outputBinary}`);
  } else {
    console.log(`\nJS Bundle successfully generated at: ${jsBundle}`);
  }
}

runBuild().catch((err) => {
  console.error("Build execution failed:", err);
  process.exit(1);
});
