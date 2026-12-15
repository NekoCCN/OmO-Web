export default function (pi) {
  const sendFileBridge = process.env.OMO_WEB_SEND_FILE_BRIDGE;
  const sendFileSecret = process.env.OMO_WEB_SEND_FILE_SECRET;
  const linkBridge = process.env.OMO_WEB_LINK_BRIDGE;
  const linkSecret = process.env.OMO_WEB_LINK_SECRET;
  const linkConfigured = Boolean(linkBridge && linkSecret);
  if (Boolean(sendFileBridge && sendFileSecret) || !linkConfigured) {
    pi.registerTool({
      name: "send_file",
      label: "Send file",
      description: "Send a workspace file as a downloadable attachment. PNG, JPEG, GIF and WebP files also preview directly in the Web conversation.",
      promptGuidelines: ["For a local illustration inside Web prose use ![description](./relative/path.png) on its own line between paragraphs. Only reference actual accessible image files. Use send_file for a downloadable snapshot; do not duplicate the same image."],
      promptSnippet: "Send a workspace file to the Web conversation as a downloadable attachment",
      parameters: {
        type: "object",
        properties: { path: { type: "string", description: "Path to a file in this conversation's workspace" } },
        required: ["path"],
        additionalProperties: false,
      },
      async execute(_id, params, signal, _update, ctx) {
        const response = await fetch(process.env.OMO_WEB_SEND_FILE_BRIDGE, {
          method: "POST",
          redirect: "error",
          signal,
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.OMO_WEB_SEND_FILE_SECRET}` },
          body: JSON.stringify({ sessionId: ctx.sessionManager.getSessionId(), sessionFile: ctx.sessionManager.getSessionFile(),
            cwd: ctx.cwd, path: params.path }),
        });
        if (response.status === 507) throw new Error("The configured OmO Web attachment storage quota would be exceeded.");
        if (!response.ok) throw new Error("The file could not be sent from this workspace.");
        const receipt = await response.json();
        return { content: [{ type: "text", text: JSON.stringify(receipt) }], details: {} };
      },
    });
  }
  if (linkConfigured) {
    pi.registerTool({
      name: "send_link",
      label: "Send link",
      description: "Share an interactive local web app link from an allowed trusted origin with the Web conversation, rather than returning a host path.",
      promptSnippet: "Share a trusted local web app link as an interactive preview in the Web conversation",
      parameters: {
        type: "object",
        properties: {
          url: { type: "string", description: "Absolute HTTP URL on a configured trusted local origin" },
          title: { type: "string", description: "Optional short display title" },
        },
        required: ["url"],
        additionalProperties: false,
      },
      async execute(_id, params, signal, _update, ctx) {
        const response = await fetch(linkBridge, {
          method: "POST",
          redirect: "error",
          signal,
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${linkSecret}` },
          body: JSON.stringify({ sessionId: ctx.sessionManager.getSessionId(), sessionFile: ctx.sessionManager.getSessionFile(),
            cwd: ctx.cwd, url: params.url, ...(params.title === undefined ? {} : { title: params.title }) }),
        });
        if (response.status === 429) throw new Error("The limit for active links was reached.");
        if (!response.ok) throw new Error("The link could not be shared from this session.");
        const raw = await response.json();
        if (!raw || typeof raw.id !== "string" || typeof raw.title !== "string") throw new Error("The link receipt was invalid.");
        return { content: [{ type: "text", text: JSON.stringify({ id: raw.id, title: raw.title }) }], details: {} };
      },
    });
  }
}
