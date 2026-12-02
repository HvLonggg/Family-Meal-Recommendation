/**
 * Tự tải lại trang khi không nạp được tệp JS/CSS của trang (thường do vừa deploy bản mới: Vercel
 * không còn giữ tệp có hash của bản cũ). Chỉ tự tải lại tối đa một lần mỗi CHUNK_RELOAD_GAP_MS
 * để không lặp vô hạn khi lỗi do mất mạng; lần sau người dùng thấy trang báo lỗi có nút thử lại.
 */
const KEY = 'bep-viet.chunk-reload-at';
export const CHUNK_RELOAD_GAP_MS = 60_000;

export function claimChunkReload(now = Date.now()) {
  try {
    const last = Number(sessionStorage.getItem(KEY) ?? 0);
    if (Number.isFinite(last) && last > 0 && Math.abs(now - last) < CHUNK_RELOAD_GAP_MS) {
      return false;
    }
    sessionStorage.setItem(KEY, String(now));
    return true;
  } catch {
    // Không ghi được dấu chống lặp thì không tự tải lại (tránh vòng lặp); trang lỗi có nút thử lại.
    return false;
  }
}
