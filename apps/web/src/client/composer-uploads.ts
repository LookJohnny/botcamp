import type { MessageAttachment, PlatformUploadView } from "./types.js";

const MAX_COMPOSER_FILES = 6;
const MAX_FILE_BYTES = 2 * 1024 * 1024;

export function selectComposerFiles(
  incoming: FileList | readonly File[],
  existing: number,
  notify?: (message: string) => void,
): File[] {
  const files = Array.from(incoming);
  const space = Math.max(0, MAX_COMPOSER_FILES - existing);
  if (files.length > space) {
    const ignored = files.slice(space).map((file) => file.name).join("、");
    notify?.(`最多可添加 ${MAX_COMPOSER_FILES} 个附件，未加入：${ignored}`);
  }
  return files.slice(0, space);
}

export function validateUploadSizes(files: readonly File[]): void {
  const tooLarge = files.filter((file) => file.size > MAX_FILE_BYTES);
  if (tooLarge.length) {
    throw new Error(`单个附件不能超过 2 MiB，请移除或压缩：${tooLarge.map((f) => f.name).join("、")}`);
  }
}

export function uploadedAttachment(up: PlatformUploadView): MessageAttachment {
  return {
    kind: up.is_image ? "image" : "file",
    title: up.filename,
    filename: up.filename,
    upload_id: up.upload_id,
    mime_type: up.mime_type,
    byte_length: up.byte_length,
    sha256: up.sha256,
    url: up.url,
  };
}
