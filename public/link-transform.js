import { parse } from "acorn";
import { analyze } from "periscopic";

// Only change references to browser globals, never parameters, declarations,
// object keys or arbitrary properties named `location` (e.g. router state).
export function transform(source, url, module, dependency) {
  const ast = parse(source, { ecmaVersion: "latest", sourceType: module ? "module" : "script" });
  const { scope, map } = analyze(ast);
  const edits = [];
  const runtime = "globalThis.__omoLink";
  function visit(node, parent, outer) {
    const local = map.get(node) ?? outer;
    const replace = (target, value) => edits.push([target.start, target.end, value]);
    switch (node.type) {
      case "ImportDeclaration": case "ExportAllDeclaration": case "ExportNamedDeclaration":
        if (node.source) replace(node.source, JSON.stringify(dependency(node.source.value, url)));
        break;
      case "ImportExpression":
        // Preserve the original argument list (including comments and options).
        edits.push([node.start, node.start + 6, `${runtime}.load.bind(null,${JSON.stringify(url)})`]);
        break;
      case "MemberExpression": {
        const object = node.object;
        const field = node.computed ? node.property.value : node.property.name;
        if (object.type !== "Identifier" || local.has(object.name)) break;
        if (["window", "document", "self", "globalThis"].includes(object.name) && field === "location") {
          replace(node, `${runtime}.location`);
          return;
        }
        if (object.name === "document" && field === "defaultView") {
          replace(node, `${runtime}.view`);
          return;
        }
        break;
      }
      case "Identifier": {
        if (node.name !== "location" || local.has(node.name)) return;
        if (parent.type === "MemberExpression" && parent.property === node && !parent.computed) return;
        if (["Property", "PropertyDefinition", "MethodDefinition"].includes(parent.type) && parent.key === node && !parent.computed) return;
        if (["ImportSpecifier", "ExportSpecifier", "LabeledStatement", "BreakStatement", "ContinueStatement"].includes(parent.type)) return;
        const shorthand = parent.type === "Property" && parent.shorthand;
        replace(node, (shorthand ? "location:" : "") + runtime + ".location");
        return;
      }
    }
    for (const child of Object.values(node)) {
      if (Array.isArray(child)) {
        for (const item of child) if (item?.type) visit(item, node, local);
      } else if (child?.type) visit(child, node, local);
    }
  }
  visit(ast, null, scope);
  let cursor = 0;
  let output = module ? `import.meta.url=${JSON.stringify(url)};import.meta.resolve=s=>new URL(s,import.meta.url).href;\n` : "";
  for (const [start, end, replacement] of edits.sort((a, b) => a[0] - b[0])) {
    output += source.slice(cursor, start) + replacement;
    cursor = end;
  }
  return output + source.slice(cursor);
}
