/** Host-owned commands, including OmO's registered extensions that Web does not drive. */
export const terminalCommandGroups = {
  account: ["login", "logout", "account", "gpt-account", "claude-account", "cursor-account"],
  settings: ["scoped-models", "favorite-models", "trust", "reload", "keybindings", "fallback", "lookat", "nested-agents", "reload-rules"],
  terminal: ["tui", "hooks", "websearch", "ttsr", "changelog", "files", "diff", "quit", "exit", "debug", "answer"],
  history: ["history", "search"],
  transfer: ["export", "import", "share", "ir", "remote"],
  task: ["task-kill"],
  memory: ["palace", "memory", "memfs", "remember", "init", "doctor", "recompile", "memory-repository", "sleeptime",
    "reflect", "dream", "people", "facts", "agreements"],
  runtime: ["mcp", "computer", "goal", "loop", "handoff", "btw"],
  support: ["bug", "feedback"],
} as const;

export const terminalOnlyCommands = Object.values(terminalCommandGroups).flat();

/** These names use Web views or a dedicated API action instead of native prompt dispatch. */
export const dedicatedCommands = [
  "dag", "tasks", "todo", "reasoning", "efforts", "compact", "settings", "setting", "rules", "help", "fast",
] as const;
