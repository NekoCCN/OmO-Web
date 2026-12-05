type Handoff = { readonly cwd: string; readonly sessionFile: string; readonly profile?: string };

const shellQuote = (value: string): string => `'${value.replace(/'/g, `'\\''`)}'`;
const powershellQuote = (value: string): string => `'${value.replace(/['‘’‚‛]/gu, quote => quote + quote)}'`;

export function handoffCommand({ cwd, sessionFile, profile }: Handoff, platform = process.platform): string {
  if (platform === "win32") {
    const scoped = profile === undefined ? "" : ["OMO", "SENPI", "PI"].map(
      prefix => `$env:${prefix}_CODING_AGENT_DIR = ${powershellQuote(profile)}; `,
    ).join("");
    return `& { Set-Location -LiteralPath ${powershellQuote(cwd)} -ErrorAction Stop; ` +
      `${scoped}& omo --session ${powershellQuote(sessionFile)} }`;
  }
  const invoke = `omo --session ${shellQuote(sessionFile)}`;
  const scoped = profile === undefined ? invoke :
    `OMO_CODING_AGENT_DIR=${shellQuote(profile)} SENPI_CODING_AGENT_DIR=${shellQuote(profile)} ` +
    `PI_CODING_AGENT_DIR=${shellQuote(profile)} ${invoke}`;
  return `cd ${shellQuote(cwd)} && ${scoped}`;
}
