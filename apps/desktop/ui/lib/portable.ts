import { esc } from "@shared/util";
import { portable, type RestorePeek } from "./api";

export function portableRestore(p: RestorePeek): string {
  if (!portable || !p.restricted.length) return "";
  const rows = p.restricted.map(([uid, title]) =>
    `<label style="display:block;overflow-wrap:anywhere"><input type="checkbox" data-portable-remap value="${esc(uid)}"> ${esc(title)}</label>`,
  );
  return `<div class="hint">以下提醒只在指定电脑上响。勾选要改到这份便携版的提醒，其余保留原限制。
    <div style="max-height:88px;overflow:auto;margin-top:6px">${rows.join("")}</div></div>`;
}

export function selectedReminders(): string[] {
  return Array.from(document.querySelectorAll<HTMLInputElement>("[data-portable-remap]:checked"), el => el.value);
}
