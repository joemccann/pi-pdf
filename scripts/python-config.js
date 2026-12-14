import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const DEFAULT_PYTHON = "python3";
export const CONFIG_FILENAME = "pi-pdf.json";

export function getConfigPath(agentDir = process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent")) {
  return join(agentDir, CONFIG_FILENAME);
}

export function readPython(configPath = getConfigPath()) {
  let contents;
  try {
    contents = readFileSync(configPath, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return DEFAULT_PYTHON;
    throw error;
  }
  const config = JSON.parse(contents);
  if (typeof config?.python !== "string" || !config.python.trim()) {
    throw new Error(`Invalid Python executable in ${configPath}`);
  }
  return config.python;
}

export function savePython(python, configPath = getConfigPath()) {
  if (typeof python !== "string" || !python.trim()) {
    throw new Error("Python executable must be a non-empty string");
  }
  mkdirSync(dirname(configPath), { recursive: true });
  writeFileSync(configPath, JSON.stringify({ python }, null, 2) + "\n", { mode: 0o600 });
}
