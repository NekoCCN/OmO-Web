import { RequestError } from "./api.ts";
import type { Api } from "./api.ts";
import { tr } from "./locale.ts";

export function uploadFile(api: Api, path: string, target: string, file: File, signal: AbortSignal) {
  if (!file.size) throw new RequestError(tr("文件为空。", "The file is empty."), 400, "empty_upload");
  if (file.size > 8 * 1024 * 1024) throw new RequestError(tr("文件超过 8 MiB。", "The file exceeds 8 MiB."), 413, "upload_too_large");
  return api.request(`/api/workspaces/upload?${new URLSearchParams({ path, target, name: file.name })}`, file, signal, 201).then(data => {
    if (data.path !== path || data.name !== file.name || data.bytes !== file.size) {
      throw new RequestError(tr("保存结果未确认，请刷新目录。", "Save unconfirmed. Refresh the folder."), 502, "upload_unconfirmed");
    }
    return file.name;
  });
}

export function uploadError(error: unknown): string {
  if (error instanceof RequestError) {
    switch (error.code) {
      case "upload_exists": return tr("同名文件已存在。", "A file with that name already exists.");
      case "upload_no_space": return tr("空间不足。", "Not enough space.");
      case "workspace_refused": return tr("目录已变更，请重新打开。", "The folder changed. Open it again.");
      case "invalid_upload_type": return tr("请选择普通文件。", "Choose a regular file.");
      case "invalid_upload_name": return tr("文件名无效。", "Invalid filename.");
      case "empty_upload": case "upload_too_large": case "upload_unconfirmed": return error.message;
    }
  }
  return tr("保存结果未确认，请刷新目录。", "Save unconfirmed. Refresh the folder.");
}
