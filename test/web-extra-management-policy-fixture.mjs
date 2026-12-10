// Loaded only by the isolated Native test. Observe host state, not the RPC's receipt.
export default function policyFixture(pi) {
  pi.rpc.handle("fixture.extra.policy", () => ({
    active: pi.getActiveTools().sort(),
    registered: pi.getAllTools().map(tool => tool.name).sort(),
    modeCommands: pi.getCommands().filter(command => command.source === "extension" && /^mode(?::\d+)?$/u.test(command.name))
      .map(command => command.name),
  }));
}
