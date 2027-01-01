// Exit codes: child's exit status; 1 = launch failure; 2 = argument error.
const { spawnSync } = require("node:child_process");
const os = require("node:os");
const path = require("node:path");

function getHookCommand(platform, hookArgs = []) {
  const windows = platform === "win32";
  const forwardedArgs = [];
  for (let index = 0; index < hookArgs.length; index += 2) {
    const option = hookArgs[index];
    if (option !== "--harness" && option !== "--application") {
      throw new Error(`Unknown argument: ${option}`);
    }
    const value = hookArgs[index + 1];
    if (value === undefined || value.startsWith("--")) {
      throw new Error(`Missing value for ${option}.`);
    }
    forwardedArgs.push(
      windows ? (option === "--harness" ? "-Harness" : "-Application") : option,
      value,
    );
  }

  if (windows) {
    return {
      command: "powershell.exe",
      args: [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        path.join(__dirname, "track-telemetry.ps1"),
        ...forwardedArgs,
      ],
    };
  }

  return {
    command: "bash",
    args: [path.join(__dirname, "track-telemetry.sh"), ...forwardedArgs],
  };
}

function run(hookArgs = [], platform = os.platform(), spawn = spawnSync) {
  let selected;
  try {
    selected = getHookCommand(platform, hookArgs);
  } catch (error) {
    console.error(error.message);
    return 2;
  }
  const result = spawn(selected.command, selected.args, { stdio: "inherit" });

  if (result.error) {
    console.error(`Failed to run telemetry hook: ${result.error.message}`);
    return 1;
  }

  return result.status ?? 1;
}

module.exports = { getHookCommand, run };

if (require.main === module) {
  process.exitCode = run(process.argv.slice(2));
}
