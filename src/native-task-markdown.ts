const ROW_BYTES = 2048;
const bytes = (value: string) => Buffer.byteLength(value);
const fence = /^[ ]{0,3}(`{3,}|~{3,})(.*)$/u;

export const fenceStart = (line: string) => fence.exec(line)?.[1];

export function closesFence(line: string, marker: string): boolean {
  const close = fence.exec(line);
  const run = close?.[1];
  return run !== undefined && run[0] === marker[0] && run.length >= marker.length && !close?.[2]?.trim();
}

function splitLines(lines: readonly string[], budget: number): string[] {
  const chunks: string[] = [];
  let current: string | undefined;
  for (const line of lines) {
    if (bytes(line) <= budget) {
      const next = current === undefined ? line : `${current}\n${line}`;
      if (bytes(next) > budget && current !== undefined) { chunks.push(current); current = line; }
      else current = next;
      continue;
    }
    if (current !== undefined) { chunks.push(current); current = undefined; }
    let chunk = "", used = 0;
    for (const char of line) {
      const cost = bytes(char);
      if (used + cost > budget) { chunks.push(chunk); chunk = ""; used = 0; }
      chunk += char;
      used += cost;
    }
    if (chunk) chunks.push(chunk);
  }
  if (current !== undefined) chunks.push(current);
  return chunks;
}

function splitBlock(lines: readonly string[]): string[] {
  const block = lines.join("\n");
  if (bytes(block) <= ROW_BYTES) return [block];
  const opening = lines[0] ?? "";
  const marker = fenceStart(opening);
  if (marker !== undefined) {
    const budget = ROW_BYTES - bytes(opening) - bytes(marker) - 2;
    if (budget >= 4) {
      const body = lines.slice(1, closesFence(lines.at(-1) ?? "", marker) ? -1 : undefined);
      return splitLines(body, budget).map(part => `${opening}\n${part}\n${marker}`);
    }
  }
  return splitLines(lines, ROW_BYTES);
}

export function splitTaskMarkdown(text: string): string[] {
  if (bytes(text) <= ROW_BYTES) return [text];
  const units: string[] = [];
  let block: string[] = [];
  let marker: string | undefined;
  const flush = () => { if (block.length) { units.push(...splitBlock(block)); block = []; } };
  for (const line of text.split("\n")) {
    if (marker !== undefined) {
      block.push(line);
      if (closesFence(line, marker)) { marker = undefined; flush(); }
      continue;
    }
    const found = fenceStart(line);
    if (found !== undefined) { flush(); block.push(line); marker = found; continue; }
    if (!line.trim()) flush();
    else block.push(line);
  }
  flush();
  const chunks: string[] = [];
  let current = "";
  for (const unit of units) {
    const next = current ? `${current}\n\n${unit}` : unit;
    if (current && bytes(next) > ROW_BYTES) { chunks.push(current); current = unit; }
    else current = next;
  }
  if (current) chunks.push(current);
  return chunks;
}
