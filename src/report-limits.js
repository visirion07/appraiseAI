export const MAX_DOCUMENT_BYTES = 1024 * 1024;
export const MAX_PACKED_BYTES = MAX_DOCUMENT_BYTES + 8192;
export const INLINE_BYTES = 430000;
export const PART_CHARS = 160000;
export const MAX_PARTS = Math.ceil((4 * Math.ceil(MAX_PACKED_BYTES / 3)) / PART_CHARS);
export const isReportEdit = (command) =>
  ['saveReport', 'sendForReview', 'submitReport'].includes(command);
